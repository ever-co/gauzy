import { BadRequestException, Injectable } from '@nestjs/common';
import { DeepPartial, DeleteResult, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { CurrencyCode, ID } from '@gauzy/contracts';
import {
	assertPlainReferencesNotForeign,
	LegacyFindOneOptions,
	RequestContext,
	TenantAwareCrudService
} from '@gauzy/core';
import { IPriceContext, IResolvedPrice, PriceListStatus } from '../pricing.types';
import { ProductPriceService } from '../product-price/product-price.service';
import { confiningOrganizationId } from '../organization-boundary';
import { assertOrganizationUnchanged, inCallerOrganization, statedOrganizations } from '../organization-scope';
import { PricingAuthoringGate } from '../pricing-authoring-gate';
import { PRICE_LIST_REFERENCES } from '../pricing.references';
import { PriceList } from './price-list.entity';
import { TypeOrmPriceListRepository } from './repository/type-orm-price-list.repository';
import { MikroOrmPriceListRepository } from './repository/mikro-orm-price-list.repository';

/**
 * Price lists: the lifecycle of a set of prices.
 *
 * A list is the unit an operator works with, and the three transitions this service owns are the
 * ones that change what the storefront charges:
 *
 * - **create / update** validate the window and the scope, because a list whose window ends before
 *   it starts is never eligible — silently, since nothing errors at read time.
 * - **activate** is the moment a built list goes live, which is why the operation has its own
 *   permission: drafting prices and publishing them are different jobs.
 * - **expire** withdraws a list without deleting it. `INACTIVE` keeps every price the list carried
 *   queryable, so a season that has ended can still be reported on and reinstated.
 *
 * `simulate` answers "what would this list do?" through exactly the resolution the storefront runs,
 * restricted to the list being asked about and with nothing written. A draft list is simulated as if
 * it were active, which is the whole point of previewing one.
 */
@Injectable()
export class PriceListService extends TenantAwareCrudService<PriceList> {
	/**
	 * @param authoringGate Reads the currency code on a write. Always injected by the module; optional in the
	 * signature only so suites that build the service by hand keep compiling, and then nothing is checked.
	 */
	constructor(
		readonly typeOrmPriceListRepository: TypeOrmPriceListRepository,
		readonly mikroOrmPriceListRepository: MikroOrmPriceListRepository,
		private readonly productPriceService: ProductPriceService,
		private readonly authoringGate?: PricingAuthoringGate
	) {
		super(typeOrmPriceListRepository, mikroOrmPriceListRepository);
	}

	/**
	 * The tenant and organization every read and write of this service is scoped to.
	 */
	protected get scope(): { tenantId: ID; organizationId: ID } {
		return {
			tenantId: RequestContext.currentTenantId(),
			organizationId: RequestContext.currentOrganizationId()
		};
	}

	/**
	 * Reads a price list of the caller's organization by its id.
	 *
	 * Every route that reads or writes one row by id resolves it here first; see {@link inCallerOrganization}.
	 *
	 * @param id The row's id.
	 * @param options The find options the caller stated, if any.
	 * @returns The price list.
	 * @throws NotFoundException when no row of the caller's organization carries the id.
	 */
	public async findOneByIdString(id: ID, options?: LegacyFindOneOptions<PriceList>): Promise<PriceList> {
		return inCallerOrganization(await super.findOneByIdString(id, options), confiningOrganizationId());
	}

	/**
	 * Creates a list after checking its window and its scope.
	 *
	 * @param entity The list to create.
	 * @returns The stored list.
	 * @throws BadRequestException when the list is unnamed, uncoded, scoped outside the caller's
	 * organization, or carries an empty window.
	 * @throws ForbiddenException when the channel, the region or the contact group belongs to another tenant.
	 */
	public async createOne(entity: DeepPartial<PriceList>): Promise<PriceList> {
		const prepared = this.prepare(entity);
		await this.assertCurrencyAllowed(entity, prepared.organizationId as ID);
		await this.assertReferencesNotForeign(entity);

		return await super.create(prepared);
	}

	/**
	 * Updates a list after the same checks.
	 *
	 * The payload is the row the caller states rather than the query payload the driver is handed:
	 * every value below is validated and normalised, and a member that names a column default instead
	 * of a value is not something this service can check.
	 *
	 * @param id The list to update.
	 * @param entity The fields to change.
	 * @returns The update result.
	 * @throws BadRequestException when the change would leave the list with an empty window.
	 * @throws ForbiddenException when the channel, the region or the contact group belongs to another tenant.
	 */
	public async updateOne(id: ID, entity: DeepPartial<PriceList>): Promise<UpdateResult | PriceList> {
		const existing = await this.findOneByIdString(id);
		const prepared = this.prepare({
			...entity,
			id,
			// The update is partial (its DTO is the `PartialType` of the list), so a name or a code the
			// caller does not restate is the stored one. `prepare` requires both, and a `PUT` that only
			// moved a priority used to be refused with PRICE_LIST_NAME_REQUIRED (R2-30).
			name: entity.name !== undefined ? entity.name : existing.name,
			code: entity.code !== undefined ? entity.code : existing.code,
			// The window is validated as a whole, so a change to one bound is checked against the stored
			// value of the other rather than against nothing. A bound the caller states — `null`
			// included, which opens it — is the one written: reading `null` as "keep" made a bound
			// impossible to clear and validated a value the caller was replacing.
			startsAt: entity.startsAt !== undefined ? (entity.startsAt as Date) : existing.startsAt,
			endsAt: entity.endsAt !== undefined ? (entity.endsAt as Date) : existing.endsAt
		});

		// A list stays in the organization it was created in. `prepare` stamps the caller's organization,
		// which on an update would move a list of another organization of the tenant into the caller's.
		assertOrganizationUnchanged(entity, existing.organizationId, this.scope.organizationId, 'A price list');
		await this.assertCurrencyAllowed(entity, existing.organizationId ?? this.scope.organizationId);
		await this.assertReferencesNotForeign(entity);

		// Publishing through an update is the same decision as `activate`, and is refused for the same
		// reason when the window it would publish has already closed.
		if (entity.status === PriceListStatus.ACTIVE && existing.status !== PriceListStatus.ACTIVE) {
			this.assertWindowIsOpen(existing.code, prepared.endsAt as Date | null | undefined);
		}

		return await super.update(id, {
			...prepared,
			organizationId: existing.organizationId ?? prepared.organizationId
		} as unknown as QueryDeepPartialEntity<PriceList>);
	}

	/**
	 * Moves a list to `ACTIVE`, which is the moment its prices begin to resolve.
	 *
	 * @param id The list to activate.
	 * @returns The list, as it now stands.
	 * @throws BadRequestException when the list's own window has already closed, because activating it
	 * would publish prices that can never be charged.
	 */
	public async activate(id: ID): Promise<PriceList> {
		const list = await this.findOneByIdString(id);

		this.assertWindowIsOpen(list.code, list.endsAt);

		return await this.setStatus(list, PriceListStatus.ACTIVE);
	}

	/**
	 * @param code The list's code, named in the error.
	 * @param endsAt The end of the window the list would be published with.
	 * @throws BadRequestException when that window has already closed, because publishing the list would
	 * publish prices that can never be charged.
	 */
	private assertWindowIsOpen(code: string, endsAt: Date | null | undefined): void {
		if (endsAt && new Date(endsAt).getTime() <= Date.now()) {
			throw new BadRequestException(
				`PRICE_LIST_WINDOW_CLOSED: the list "${code}" ended at ${new Date(endsAt).toISOString()} ` +
					'and would resolve to nothing if it were activated.'
			);
		}
	}

	/**
	 * Withdraws a list without deleting it.
	 *
	 * @param id The list to withdraw.
	 * @returns The list, as it now stands.
	 */
	public async expire(id: ID): Promise<PriceList> {
		const list = await this.findOneByIdString(id);

		return await this.setStatus(list, PriceListStatus.INACTIVE);
	}

	/**
	 * Dry-runs the resolution of one list against a context.
	 *
	 * @param id The list to simulate.
	 * @param context The context to price against.
	 * @returns One resolution per variant that the list prices.
	 */
	public async simulate(id: ID, context: IPriceContext): Promise<IResolvedPrice[]> {
		// Reading the list first is what scopes the dry run to the caller's tenant and organization: the
		// resolution that follows filters by the same scope, but the list itself is what the caller named.
		await this.findOneByIdString(id);

		return await this.productPriceService.resolvePrices(context, { priceListId: id });
	}

	/**
	 * Removes a list.
	 *
	 * A list with prices is never hard-deleted by accident: without `force` the row is soft-deleted and
	 * everything it carried stays queryable, and `force` is the caller stating that the list and its
	 * prices should go — which the foreign key then cascades.
	 *
	 * @param id The list to remove.
	 * @param options.force Whether the removal is a hard delete.
	 * @returns The delete result, or the soft-deleted list.
	 */
	public async deletePriceList(
		id: ID,
		options: { force?: boolean } = {}
	): Promise<DeleteResult | UpdateResult | PriceList> {
		await this.findOneByIdString(id);

		return options.force === true ? await this.delete(id) : await this.softDelete(id);
	}

	/**
	 * @param written The list as the caller stated it.
	 * @throws ForbiddenException when it names a channel, a region or a contact group of another tenant.
	 */
	private async assertReferencesNotForeign(written: DeepPartial<PriceList>): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmPriceListRepository.manager,
			written,
			PRICE_LIST_REFERENCES,
			this.scope.tenantId
		);
	}

	/**
	 * @param written The list as the caller stated it.
	 * @param organizationId The organization that owns the list, whose currency and code are read.
	 * @throws BadRequestException naming `FEATURE_MULTI_CURRENCY` when the list states another currency than the
	 * organization's and that code is off.
	 */
	private async assertCurrencyAllowed(written: DeepPartial<PriceList>, organizationId: ID): Promise<void> {
		if (!this.authoringGate) {
			return;
		}
		await this.authoringGate.assertCurrencyAllowed(
			written,
			organizationId,
			this.typeOrmPriceListRepository.manager
		);
	}

	/**
	 * Normalises an incoming list and refuses an empty window.
	 *
	 * @param entity The list as it arrived.
	 * @returns The list with canonical currency and scoping.
	 */
	private prepare(entity: DeepPartial<PriceList>): DeepPartial<PriceList> {
		const { organizationId } = this.scope;

		if (!organizationId) {
			throw new BadRequestException('PRICE_ORGANIZATION_REQUIRED: a price list belongs to an organization.');
		}

		// The column and the relation alike: the ORM writes either (R2-G34).
		if (statedOrganizations(entity).some((stated) => stated && String(stated) !== String(organizationId))) {
			throw new BadRequestException('PRICE_ORGANIZATION_MISMATCH: a price list belongs to the caller\'s organization.');
		}

		if (typeof entity.name !== 'string' || entity.name.trim() === '') {
			throw new BadRequestException('PRICE_LIST_NAME_REQUIRED: a price list needs a name.');
		}

		if (typeof entity.code !== 'string' || entity.code.trim() === '') {
			throw new BadRequestException('PRICE_LIST_CODE_REQUIRED: a price list needs a code.');
		}

		// The REST DTO states `@IsInt() @Min(0)`; the GraphQL input is an `Int` with no floor, so the rule
		// is stated here, where both protocols reach it (R2-G34).
		if (
			entity.priority !== undefined &&
			entity.priority !== null &&
			(!Number.isInteger(Number(entity.priority)) || Number(entity.priority) < 0)
		) {
			throw new BadRequestException(
				`PRICE_LIST_PRIORITY_INVALID: a priority is a whole number of zero or more; ${entity.priority} is not.`
			);
		}

		if (entity.currency && String(entity.currency).trim().length !== 3) {
			throw new BadRequestException(
				`PRICE_INVALID_CURRENCY: "${entity.currency}" is not a three-letter currency code.`
			);
		}

		// A partial write types its dates as partial dates, so a bound is read as the instant it names
		// before the two are compared: the window is validated as one, and neither bound is trusted to
		// already be a `Date`.
		const startsAt = entity.startsAt ? new Date(String(entity.startsAt)) : undefined;
		const endsAt = entity.endsAt ? new Date(String(entity.endsAt)) : undefined;

		if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
			throw new BadRequestException(
				'PRICE_LIST_WINDOW_INVALID: endsAt must be later than startsAt, otherwise the list is never eligible.'
			);
		}

		return {
			...entity,
			organizationId,
			name: entity.name.trim(),
			code: entity.code.trim(),
			currency: entity.currency ? (String(entity.currency).trim().toUpperCase() as CurrencyCode) : undefined
		};
	}

	/**
	 * @param list The list to move.
	 * @param status The status to move it to.
	 * @returns The list, as it now stands.
	 */
	private async setStatus(list: PriceList, status: PriceListStatus): Promise<PriceList> {
		if (list.status === status) {
			return list;
		}

		await super.update(list.id, { status } as QueryDeepPartialEntity<PriceList>);

		// Read back rather than mutating the loaded instance: the write went through the repository, and a
		// caller that received a hand-patched object would be reading a state the database never confirmed.
		return await this.findOneByIdString(list.id);
	}
}
