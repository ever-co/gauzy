import { Optional, UseGuards } from '@nestjs/common';
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { ID, IPaymentAccountHolder, IPaymentMethodToken, PermissionsEnum } from '@gauzy/contracts';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	FieldVisibility,
	Idempotent,
	PaymentAccountHolderService,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	VisibleWith,
	IConnectionPageSelection,
	resolveConnectionWindow
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { PaymentPermission } from '../../payment.permissions';
import { assertNoCardData } from '../../payment.card-data.pipe';
import { PaymentAccountHolderLifecycleService } from '../../payment-account-holder/payment-account-holder-lifecycle.service';
import { PaymentMethodTokenLifecycleService } from '../../payment-method-token/payment-method-token-lifecycle.service';
import { rejection, toConnection, toOrder } from '../types/connection';
import {
	ICreatePaymentAccountHolderGraphInput,
	ICreatePaymentAccountHolderPayload,
	IDeletePaymentAccountHolderPayload,
	IPaymentAccountHolderConnection,
	IPaymentAccountHolderFilter,
	IPaymentSort,
	IRecoverPaymentAccountHolderPayload,
	ISoftDeletePaymentAccountHolderPayload,
	IUpdatePaymentAccountHolderGraphInput,
	IUpdatePaymentAccountHolderPayload,
	IVerifyPaymentAccountHolderGraphInput,
	IVerifyPaymentAccountHolderPayload,
	PAYMENT_ACCOUNT_HOLDER_SORT_FIELDS,
	withoutRange
} from '../types/payment.types';

/**
 * A party's account at a provider, over GraphQL.
 *
 * The resolver is a transport adapter and nothing else: it resolves the same permissions, calls the
 * same service methods and returns the same rows as the REST controller, so a GraphQL caller and a
 * REST caller cannot drift apart. The one thing it owns is the shape of the answer — a connection for
 * a list, a payload for a mutation — and the conversion of a refusal the service threw into a
 * `userError` the caller can act on.
 *
 * One field of the type is resolved here rather than returned with the row. `methodTokens` is the
 * account's instruments, and it is fetched only when a caller selects it: an account list that always
 * loaded its instruments would be one query per row for a field nobody asked for. The rows are the
 * masked summary — brand, last four, expiry — because no list carries a stored instrument reference,
 * for any caller (17-graphql-api-specification.md §6.4).
 *
 * **No mutation stores card data.** The three writes whose routes refuse a card-shaped body with
 * `@UseCardDataRefusal()` — record, change and verify — run the same refusal on their input before the
 * service is reached: the schema declares no card member, so what it catches is card data nested in the
 * free-form `metadata`, answered with `PAYMENT_METHOD_CARD_DATA_NOT_ACCEPTED` and `details.field` as an
 * error entry rather than as a payload `userError`, exactly as `createPaymentMethodToken` answers it.
 * Before it, `createPaymentAccountHolder(input: { metadata: { card: { number } } })` stored the number.
 *
 * **The gate is the catalogue's.** `FeatureFlagGuard` is appended to the guard chain this resolver
 * already carried, and the code it reads is `FEATURE_GRAPHQL` — the commerce catalogue's entry for "the
 * GraphQL endpoint and its resolvers, under the same guards and permissions as REST". The code is
 * imported rather than restated because the value has to agree with the catalogue's `code` and nothing
 * checks one string against another: a literal that drifted names a code no catalogue row carries, which
 * the guard resolves as disabled, so every field here would answer `Cannot query field <name>` for every
 * caller with nothing red anywhere. One statement on the class puts every field behind it, and a tenant
 * that switched the capability off is answered the refusal a disabled capability's routes answer with a
 * 404.
 */
@Resolver('PaymentAccountHolder')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
export class PaymentAccountHolderResolver {
	constructor(
		private readonly paymentAccountHolderService: PaymentAccountHolderService,
		private readonly accountHolders: PaymentAccountHolderLifecycleService,
		private readonly paymentMethodTokens: PaymentMethodTokenLifecycleService,
		/**
		 * The platform's field-level visibility decision, which gates `methodTokens` below. Optional and
		 * defaulted rather than required, exactly as `PaymentMethodTokenResolver` takes it: it is a pure
		 * decision over the caller's grants and owns no state.
		 */
		@Optional() private readonly visibility: FieldVisibility = new FieldVisibility()
	) {}

	/**
	 * Lists the accounts of the caller's organization.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_VIEW as PermissionsEnum)
	@Query('paymentAccountHolders')
	async paymentAccountHolders(
		@Args('filter') filter?: IPaymentAccountHolderFilter,
		@Args('sort') sort?: IPaymentSort,
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page', { type: () => Object, nullable: true }) page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean,
	): Promise<IPaymentAccountHolderConnection> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.paymentAccountHolderService.findAll({
			where: withoutRange(filter as Record<string, unknown>),
			// Newest first when the caller states no order, which is the order the REST list answers in:
			// a default that differs between the two surfaces is the same resource answering two ways.
			order: sort?.field ? toOrder(sort, PAYMENT_ACCOUNT_HOLDER_SORT_FIELDS) : { createdAt: 'DESC' },
			skip,
			take,
			...(withDeleted ? { withDeleted: true } : {})
		} as never);

		return toConnection(listing, skip);
	}

	/**
	 * Reads one account.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_VIEW as PermissionsEnum)
	@Query('paymentAccountHolder')
	async paymentAccountHolder(@Args('id') id: ID): Promise<IPaymentAccountHolder> {
		return this.accountHolders.read(id);
	}

	/**
	 * Records a party's account at a provider, in the state onboarding starts from.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_EDIT as PermissionsEnum)
	// Recording an account starts an onboarding at the provider, so this mutation requires the retry key
	// the REST route requires, under the same scope.
	@Idempotent({ scope: 'payment.account.create', required: true, resourceType: 'payment_account_holder' })
	@Mutation('createPaymentAccountHolder')
	async createPaymentAccountHolder(
		@Args('input') input: ICreatePaymentAccountHolderGraphInput
	): Promise<ICreatePaymentAccountHolderPayload> {
		// The route's card refusal, on the input: see `assertNoCardData` and the class comment.
		assertNoCardData(input);

		try {
			return { paymentAccountHolder: await this.paymentAccountHolderService.createHolder(input as never), userErrors: [] };
		} catch (error) {
			return { paymentAccountHolder: null, ...rejection<IPaymentAccountHolder>(error) };
		}
	}

	/**
	 * Changes the non-secret attributes of an account, and its mandate with them.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_EDIT as PermissionsEnum)
	@Mutation('updatePaymentAccountHolder')
	async updatePaymentAccountHolder(
		@Args('input') input: IUpdatePaymentAccountHolderGraphInput
	): Promise<IUpdatePaymentAccountHolderPayload> {
		assertNoCardData(input);

		try {
			return { paymentAccountHolder: await this.accountHolders.update(input.id, input as never), userErrors: [] };
		} catch (error) {
			return { paymentAccountHolder: null, ...rejection<IPaymentAccountHolder>(error) };
		}
	}

	/**
	 * Records a verification verdict and moves the account where the verdict says it belongs.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_EDIT as PermissionsEnum)
	// A verification is recorded once and carries evidence with it, so this mutation requires the retry
	// key the REST route requires, under the same scope.
	@Idempotent({ scope: 'payment.account.verify', required: true, resourceType: 'payment_account_holder' })
	@Mutation('verifyPaymentAccountHolder')
	async verifyPaymentAccountHolder(
		@Args('input') input: IVerifyPaymentAccountHolderGraphInput
	): Promise<IVerifyPaymentAccountHolderPayload> {
		assertNoCardData(input);

		try {
			return { paymentAccountHolder: await this.accountHolders.verify(input.id, input as never), userErrors: [] };
		} catch (error) {
			return { paymentAccountHolder: null, ...rejection<IPaymentAccountHolder>(error) };
		}
	}

	/**
	 * Disables the account and revokes its instruments in the same transaction.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_EDIT as PermissionsEnum)
	@Mutation('deletePaymentAccountHolder')
	async deletePaymentAccountHolder(@Args('id') id: ID): Promise<IDeletePaymentAccountHolderPayload> {
		try {
			const account = await this.accountHolders.disable(id);

			return {
				paymentAccountHolder: account,
				deleted: true,
				revokedTokenCount: account.revokedTokenCount,
				userErrors: []
			};
		} catch (error) {
			return { paymentAccountHolder: null, deleted: false, revokedTokenCount: 0, ...rejection<IPaymentAccountHolder>(error) };
		}
	}

	/**
	 * Retires a party's account at a provider recoverably, keeping the charges that point at it.
	 *
	 * The route it mirrors is `DELETE /payment-account-holders/:id/soft`, inherited from `CrudController`
	 * and overridden by the controller only to state the permission the base declares no metadata for.
	 * It is a different act from `deletePaymentAccountHolder` beside it: that one closes the account —
	 * disabling it and revoking every instrument beneath it in one transaction — whereas this one takes
	 * the row out of the reads recoverably, which is what a charge history that still has to resolve
	 * needs.
	 *
	 * **Only a closed account can be retired.** The field reaches the lifecycle service's `softRemove`,
	 * the same method the route reaches, and that runs the kernel's guarded `softRemoveHolder`: an account
	 * that is not `DISABLED` is refused with `PAYMENT_ACCOUNT_HOLDER_IN_USE`, reported in `userErrors`,
	 * because disabling is what revokes the instruments beneath it. The field used to call the CRUD base's
	 * generic `softRemove`, which hid a live account from every read while its saved instruments — and
	 * the subscriptions charging them — still pointed at it.
	 *
	 * The permission is the route's own, `PAYMENT_ACCOUNT_HOLDERS_EDIT`, and not the class's view grant.
	 * This class states no `@Permissions` of its own, so a field that stated none would carry no
	 * metadata at all, and `PermissionGuard` answers `true` to empty metadata.
	 *
	 * @param id The account to retire.
	 * @returns The payload, carrying the account as the soft delete left it.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_EDIT as PermissionsEnum)
	@Mutation('softDeletePaymentAccountHolder')
	async softDeletePaymentAccountHolder(@Args('id') id: ID): Promise<ISoftDeletePaymentAccountHolderPayload> {
		try {
			return { paymentAccountHolder: await this.accountHolders.softRemove(id), userErrors: [] };
		} catch (error) {
			return { paymentAccountHolder: null, ...rejection<IPaymentAccountHolder>(error) };
		}
	}

	/**
	 * Restores an account at a provider that was retired recoverably.
	 *
	 * The route it mirrors is `PUT /payment-account-holders/:id/recover`, inherited from `CrudController`
	 * and overridden by the controller only to state the permission the base declares no metadata for.
	 * Restoring is the edit grant exercised backwards, so the field states
	 * `PAYMENT_ACCOUNT_HOLDERS_EDIT` too, and the instruments saved under the account resolve again.
	 *
	 * @param id The account to restore.
	 * @returns The payload, carrying the restored account.
	 */
	@Permissions(PaymentPermission.PAYMENT_ACCOUNT_HOLDERS_EDIT as PermissionsEnum)
	@Mutation('recoverPaymentAccountHolder')
	async recoverPaymentAccountHolder(@Args('id') id: ID): Promise<IRecoverPaymentAccountHolderPayload> {
		try {
			return { paymentAccountHolder: await this.paymentAccountHolderService.softRecover(id), userErrors: [] };
		} catch (error) {
			return { paymentAccountHolder: null, ...rejection<IPaymentAccountHolder>(error) };
		}
	}

	/**
	 * The instruments saved under one account, as the masked summary.
	 *
	 * Reached only through an account the caller has already been allowed to read, and it carries no
	 * stored reference whatever the caller's permissions are: a list — and this is one — never carries
	 * the value.
	 *
	 * **The field states the permission its own rows are read under, and it states it here rather than
	 * nowhere.** The class carries no `@Permissions` of its own — every root field above states its own —
	 * so before this line the field carried no permission metadata at all, and `PermissionGuard` answers
	 * `true` when the metadata is empty (`permission.guard.ts`, the `isEmpty(permissions)` return): the
	 * field was therefore reachable by any authenticated caller that could obtain a `PaymentAccountHolder`
	 * parent, and would have been reachable by any caller at all had a second root field ever returned
	 * that type. A saved instrument is its own resource with its own grant — `PAYMENT_METHOD_TOKENS_VIEW`
	 * reads "a party's saved instruments: the masked display facts and the status, never the token value"
	 * (`appendix-b-permissions-and-features.md` §2.13) — and the route that serves these rows directly is
	 * `GET /payment-method-tokens`, which carries exactly that permission. Stating the parent's own
	 * `PAYMENT_ACCOUNT_HOLDERS_VIEW` here instead would have copied the REST account-holder read, which
	 * returns the same instrument summaries under the account grant; that route is the looser of the two
	 * and is reported as such rather than mirrored into the resolver.
	 *
	 * **The permission is checked here, in the body, because nothing else checks it (R2-G10).** The
	 * `@Permissions` line above is metadata only: the GraphQL module sets no `fieldResolverEnhancers`, so
	 * Nest runs the guard chain for root fields and never for a `@ResolveField` — a caller holding
	 * `PAYMENT_ACCOUNT_HOLDERS_VIEW` alone was answered the instruments. The read now goes through
	 * `FieldVisibility.guard`, the platform's gate for a withheld GraphQL field (`@VisibleWith`, "resolves
	 * to `null` with a typed error"): a caller without `PAYMENT_METHOD_TOKENS_VIEW` gets `null` — the field
	 * is nullable, so the account itself still resolves — plus `403 PERMISSION_DENIED` naming
	 * `PaymentAccountHolder.methodTokens`, and no instrument is read for it. That is the REST rule (the
	 * routes leave the member out without the grant) in the GraphQL contract's shape. Turning on
	 * `fieldResolverEnhancers` globally would also fix it, but it puts every guard and interceptor on every
	 * field of every type — the idempotency and organization interceptors included — so it is not done here.
	 */
	@Permissions(PaymentPermission.PAYMENT_METHOD_TOKENS_VIEW as PermissionsEnum)
	@VisibleWith(PaymentPermission.PAYMENT_METHOD_TOKENS_VIEW as PermissionsEnum)
	@ResolveField('methodTokens')
	async methodTokens(@Parent() holder: IPaymentAccountHolder): Promise<IPaymentMethodToken[] | null> {
		return this.visibility.guard(
			PaymentPermission.PAYMENT_METHOD_TOKENS_VIEW as PermissionsEnum,
			async () => {
				const instruments = await this.paymentMethodTokens.list({ accountHolderId: holder.id });

				return instruments.items;
			},
			{ resource: 'PaymentAccountHolder', field: 'methodTokens', record: holder }
		);
	}
}
