import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	Get,
	Headers,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	Req,
	Res,
	UseGuards,
	UsePipes
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ID, IPagination } from '@gauzy/contracts';
import {
	AbstractValidationPipe,
	AsyncAccepted,
	BaseQueryDTO,
	CrudController,
	FeatureFlagGuard,
	Idempotent,
	locateOperation,
	operationRefOf,
	PermissionGuard,
	Permissions,
	TenantOrganizationBaseDTO,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe,
	Versioned,
	versionExpectationOf
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { SubscriptionFeatures } from '../subscription.features';
import { SubscriptionPermissions } from '../subscription.permissions';
import {
	BillSubscriptionDTO,
	CancelSubscriptionDTO,
	ChangeSubscriptionPlanDTO,
	CreateSubscriptionDTO,
	ExpireSubscriptionDTO,
	PauseSubscriptionDTO,
	RunSubscriptionBillingDTO,
	SubscriptionItemInputDTO,
	UpdateSubscriptionDTO
} from './dto';
import { SubscriptionBilling } from '../subscription-billing/subscription-billing.entity';
import {
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunOutcome,
	ISubscriptionBillingRunPreview,
	ISubscriptionPlanChangeOutcome,
	ISubscriptionUpcomingBilling,
	SubscriptionBillingRunMode
} from '../subscription.types';
import { assertBillingRunPreviewOnly, billingRunModeOf } from '../billing-run/subscription-billing-run.rules';
import { SubscriptionBillingRunService } from '../billing-run/subscription-billing-run.service';
import { Subscription } from './subscription.entity';
import { SubscriptionService } from './subscription.service';

/**
 * Subscriptions.
 *
 * The CRUD surface is inherited and the lifecycle is declared, because a subscription is not edited
 * into its next state — it is activated, paused, resumed, cancelled or expired, and each of those is
 * an action with a consequence outside this table. `SUBSCRIPTIONS_EDIT` covers the lifecycle and
 * `SUBSCRIPTIONS_BILL` covers billing, so a support role can stop a subscription without being able
 * to charge one.
 *
 * The prorated changes live here rather than on the item controller because a proration is a fact
 * about the subscription's period: adding a line has a price consequence the subscription's calendar
 * decides, and a caller that had to reconstruct that would one day reconstruct it differently.
 *
 * Two conventions are adopted on the mutating routes and are deliberately identical on the GraphQL
 * mutations that mirror them:
 *
 * - `@Idempotent(...)` makes a route safe to retry under a client-supplied key. Billing a cycle
 *   requires one, because a lost response to it is a customer who cannot tell whether the period was
 *   charged; every other mutating route declares its own scope and honours a key when one is presented,
 *   so a client that retries is answered from the record of its first attempt rather than by performing
 *   the change twice. None of those routes demands one — a route that started demanding a key would
 *   refuse every caller it already has.
 * - `@Versioned({ resource: SubscriptionService })` refuses a write based on a subscription that has
 *   moved on and publishes the subscription's version as an `ETag`, which is the value the next write
 *   states back in `If-Match`. The write that follows is predicated on that version inside the
 *   statement that performs it, so the check the guard makes before the handler runs is not the only
 *   one.
 */
@ApiTags('Subscription')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(SubscriptionFeatures.SUBSCRIPTION)
@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_VIEW)
@Controller('/subscriptions')
export class SubscriptionController extends CrudController<Subscription> {
	constructor(
		private readonly subscriptionService: SubscriptionService,
		private readonly billingRunService: SubscriptionBillingRunService
	) {
		super(subscriptionService);
	}

	/**
	 * Starts a subscription on a plan.
	 *
	 * No version is required of the caller — there is no subscription to have read yet — and the created
	 * subscription's version is published in the response for the writes that follow it.
	 *
	 * @param entity The subscription request.
	 * @returns The created subscription.
	 */
	@ApiOperation({ summary: 'Create a subscription on a plan' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The subscription was created.' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The plan is not sellable or a line cannot be priced.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_CREATE)
	@Idempotent({ scope: 'subscription.create', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService, required: false })
	@HttpCode(HttpStatus.CREATED)
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreateSubscriptionDTO): Promise<Subscription> {
		return await this.subscriptionService.createSubscription(entity as any);
	}

	/**
	 * Updates a subscription's payer, quantity or metadata.
	 *
	 * The fields a caller may move are a closed set, so the route hands the change to the service under
	 * the version the caller read rather than patching the row itself: the statement that writes it is
	 * predicated on that version, which is what refuses a change based on a subscription another writer
	 * has already moved on.
	 *
	 * @param id The subscription to update.
	 * @param entity The fields to change.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The updated subscription.
	 */
	@ApiOperation({ summary: 'Update a subscription' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The subscription was updated.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.update', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@HttpCode(HttpStatus.ACCEPTED)
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: UpdateSubscriptionDTO,
		@Req() request: Request
	): Promise<Subscription> {
		const { planId, ...changes } = entity;

		if (planId) {
			throw new BadRequestException(
				'A subscription moves to another plan through POST /subscriptions/:id/plan, which settles the remainder of the current period.'
			);
		}

		return await this.subscriptionService.applyChanges(id, changes as any, versionExpectationOf(request));
	}

	/**
	 * Retires a subscription. This route no longer erases one — or, through it, the money it billed.
	 *
	 * The route belongs to `CrudController`, whose handler hard-deletes the row, and the database cascades that
	 * delete: `FK_subscription_billing_subscription` and `FK_subscription_item_subscription` are
	 * `ON DELETE CASCADE`, so erasing a subscription erased every billing cycle it ever ran — the table `13` §11.4
	 * names in its "**Soft delete only (`deletedAt`); no hard delete through the API**" row. The route now retires
	 * the subscription exactly as `DELETE ':id/soft'` does — through the service's `softRemove`, which keeps the
	 * row (and so its cycles and items) with `deletedAt` set and lets `PUT ':id/recover'` bring it back. There is
	 * no hard-delete path through the API. The route's path, status and permission are unchanged: ending a
	 * customer's subscription is the same class of act as cancelling it, and the plugin declares no
	 * `SUBSCRIPTIONS_DELETE`, so it states `SUBSCRIPTIONS_EDIT`.
	 *
	 * @param id The subscription to retire.
	 * @param options The inherited rest parameter.
	 * @returns The retired subscription.
	 */
	@ApiOperation({ summary: 'Retire a subscription (soft delete; a subscription is never hard-deleted)' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The subscription was retired.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Subscription not found' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@HttpCode(HttpStatus.ACCEPTED)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await this.subscriptionService.softRemove(id);
	}

	/**
	 * Soft deletes a subscription.
	 *
	 * `DELETE :id/soft` is the second of the routes `CrudController` declares bare, and
	 * `PermissionGuard` (`shared/guards/permission.guard.ts`) answers `true` from its `isEmpty` branch
	 * whenever neither the handler nor the class declares a permission — the gap this override closes. A
	 * soft delete takes the subscription out of every read while its rows stay as history, which is the
	 * destructive half of that pair, so it states the same `SUBSCRIPTIONS_EDIT` its `delete` sibling does.
	 *
	 * @param id The subscription to soft delete.
	 * @returns The soft-deleted subscription.
	 */
	@ApiOperation({ summary: 'Soft delete a subscription' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The subscription was soft deleted.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@HttpCode(HttpStatus.ACCEPTED)
	@Delete(':id/soft')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a soft-deleted subscription.
	 *
	 * `PUT :id/recover` is the third inherited route `CrudController` declares with no permission metadata,
	 * so `PermissionGuard` (`shared/guards/permission.guard.ts`) returned `true` from its `isEmpty` branch
	 * and nothing but the class-level `SUBSCRIPTIONS_VIEW` stood in front of it. This override exists only
	 * to state the permission a restore has to carry: it undoes the delete above, so it takes the same
	 * `SUBSCRIPTIONS_EDIT` grant that delete and soft delete take.
	 *
	 * @param id The subscription to restore.
	 * @returns The restored subscription.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted subscription' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The subscription was restored.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@HttpCode(HttpStatus.ACCEPTED)
	@Put(':id/recover')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await super.softRecover(id, ...options);
	}

	/**
	 * Activates a pending subscription.
	 *
	 * @param id The subscription to activate.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The activated subscription.
	 */
	@ApiOperation({ summary: 'Activate a pending subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription is active.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.activate', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/activate')
	async activate(@Param('id', UUIDValidationPipe) id: ID, @Req() request: Request): Promise<Subscription> {
		return await this.subscriptionService.activate(id, versionExpectationOf(request));
	}

	/**
	 * Pauses a subscription.
	 *
	 * @param id The subscription to pause.
	 * @param entity Until when, and why.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The paused subscription.
	 */
	@ApiOperation({ summary: 'Pause a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription is paused.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.pause', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/pause')
	@UseValidationPipe({ transform: true, whitelist: true })
	async pause(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: PauseSubscriptionDTO,
		@Req() request: Request
	): Promise<Subscription> {
		return await this.subscriptionService.pause(
			id,
			{ until: entity.until, reason: entity.reason },
			versionExpectationOf(request)
		);
	}

	/**
	 * Resumes a paused subscription.
	 *
	 * @param id The subscription to resume.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The resumed subscription.
	 */
	@ApiOperation({ summary: 'Resume a paused subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription is billing again.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.resume', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/resume')
	async resume(@Param('id', UUIDValidationPipe) id: ID, @Req() request: Request): Promise<Subscription> {
		return await this.subscriptionService.resume(id, undefined, versionExpectationOf(request));
	}

	/**
	 * Cancels a subscription.
	 *
	 * @param id The subscription to cancel.
	 * @param entity Why, and whether it ends now.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The cancelled subscription.
	 */
	@ApiOperation({ summary: 'Cancel a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription is cancelled.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.cancel', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/cancel')
	@UseValidationPipe({ transform: true, whitelist: true })
	async cancel(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: CancelSubscriptionDTO,
		@Req() request: Request
	): Promise<Subscription> {
		return await this.subscriptionService.cancel(
			id,
			{ reason: entity.reason, immediate: entity.immediate },
			versionExpectationOf(request)
		);
	}

	/**
	 * Withdraws a cancellation at the end of the period, so the subscription keeps billing.
	 *
	 * @param id The subscription.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The subscription, billing on.
	 */
	@ApiOperation({ summary: 'Undo a cancellation at the end of the period' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription keeps billing.' })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'The cancellation already took effect; reactivate the subscription as a new one.'
	})
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.undo-cancellation', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/undo-cancellation')
	async undoCancellation(@Param('id', UUIDValidationPipe) id: ID, @Req() request: Request): Promise<Subscription> {
		return await this.subscriptionService.undoCancellation(id, versionExpectationOf(request));
	}

	/**
	 * Expires a subscription.
	 *
	 * @param id The subscription to expire.
	 * @param entity Why.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns The expired subscription.
	 */
	@ApiOperation({ summary: 'Expire a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription is expired.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.expire', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/expire')
	@UseValidationPipe({ transform: true, whitelist: true })
	async expire(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: ExpireSubscriptionDTO,
		@Req() request: Request
	): Promise<Subscription> {
		return await this.subscriptionService.expire(id, entity.reason, versionExpectationOf(request));
	}

	/**
	 * Moves a subscription to another plan, settling the remainder of the current period.
	 *
	 * A plan change charges the prorated difference through the ordinary order path, which is the
	 * strongest case in this plugin for a retry key: a client that loses the response cannot tell whether
	 * the difference was collected, and a second attempt under the same key is answered from the record
	 * of the first rather than charging the customer twice for the same remainder of the period.
	 *
	 * @param id The subscription to change.
	 * @param entity The plan, the quantity and when the change takes effect.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 */
	@ApiOperation({ summary: 'Change the plan of a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The plan change was applied.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.plan.change', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/plan')
	@UseValidationPipe({ transform: true, whitelist: true })
	async changePlan(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: ChangeSubscriptionPlanDTO,
		@Req() request: Request
	): Promise<ISubscriptionPlanChangeOutcome> {
		return await this.subscriptionService.changePlan(id, entity as any, versionExpectationOf(request));
	}

	/**
	 * Adds a recurring line mid-cycle.
	 *
	 * Adding a line charges the prorated difference for the remainder of the period through the ordinary
	 * order path, so this route is the other strong case for a retry key: a lost response to it is a
	 * client that cannot tell whether the line it asked for was added and charged, and a retry under the
	 * same key is answered from the record of the first attempt.
	 *
	 * @param id The subscription.
	 * @param entity The line to add.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 */
	@ApiOperation({ summary: 'Add a recurring line to a subscription' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The line was added.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.item.add', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@HttpCode(HttpStatus.CREATED)
	@Post(':id/items')
	@UseValidationPipe({ transform: true, whitelist: true })
	async addItem(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: SubscriptionItemInputDTO,
		@Req() request: Request
	): Promise<ISubscriptionPlanChangeOutcome> {
		return await this.subscriptionService.addItem(id, entity as any, versionExpectationOf(request));
	}

	/**
	 * Changes a recurring line's quantity mid-cycle.
	 *
	 * @param id The subscription.
	 * @param variantId The variant whose line is changing.
	 * @param entity The new quantity.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 */
	@ApiOperation({ summary: 'Change the quantity of a recurring line' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The quantity was changed.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Idempotent({ scope: 'subscription.item.change_quantity', required: false, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Put(':id/items/:variantId')
	@UseValidationPipe({ transform: true, whitelist: true })
	async changeItemQuantity(
		@Param('id', UUIDValidationPipe) id: ID,
		@Param('variantId', UUIDValidationPipe) variantId: ID,
		@Body() entity: SubscriptionItemInputDTO,
		@Req() request: Request
	): Promise<ISubscriptionPlanChangeOutcome> {
		return await this.subscriptionService.changeItemQuantity(
			id,
			variantId,
			entity.quantity ?? '1',
			versionExpectationOf(request)
		);
	}

	/**
	 * Removes a recurring line mid-cycle.
	 *
	 * The route names the subscription whose line is going, but it removes a child row rather than
	 * writing the subscription, so it states no version and the write it does make to the subscription —
	 * the proration it records in the metadata — is predicated on the version the row holds.
	 *
	 * @param id The subscription.
	 * @param variantId The variant whose line is being removed.
	 * @returns What the change decided and what it settled.
	 */
	@ApiOperation({ summary: 'Remove a recurring line from a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The line was removed.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_EDIT)
	@Delete(':id/items/:variantId')
	async removeItem(
		@Param('id', UUIDValidationPipe) id: ID,
		@Param('variantId', UUIDValidationPipe) variantId: ID
	): Promise<ISubscriptionPlanChangeOutcome> {
		return await this.subscriptionService.removeItem(id, variantId);
	}

	/**
	 * Bills one cycle of one subscription.
	 *
	 * A retry presents the same key and is answered from the record of the first attempt, so a lost
	 * response never bills a period twice, and the caller states the version it read so a cycle is not
	 * run against a subscription that has moved on since.
	 *
	 * @param id The subscription to bill.
	 * @param entity The instant to bill against.
	 * @param request The request, which carries the version the caller read the subscription at.
	 * @returns What the cycle did.
	 */
	@ApiOperation({ summary: 'Bill one cycle of a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The cycle was billed or is already settled.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_BILL)
	@Idempotent({ scope: 'subscription.bill', required: true, resourceType: 'subscription' })
	@Versioned({ resource: SubscriptionService })
	@Post(':id/bill')
	@UseValidationPipe({ transform: true, whitelist: true })
	async bill(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: BillSubscriptionDTO,
		@Req() request: Request
	): Promise<ISubscriptionBillingOutcome> {
		return await this.subscriptionService.billCycle(
			id,
			{ asOf: entity.asOf, manual: true },
			versionExpectationOf(request)
		);
	}

	/**
	 * Runs a billing pass.
	 *
	 * The body the route has always taken runs the pass it has always run and answers as it always has. A list of
	 * subscriptions, a plan or a customer records the run as a core `SUBSCRIPTION_BILLING_RUN` operation, one live
	 * run per organization, and answers what it did with the run's operation, its held and its refused
	 * subscriptions. `preview` answers `200` with what the run would do, writing nothing; `async` answers `202` with
	 * the run's handle and lets it go on. A recorded run retried under the same `Idempotency-Key` answers with the
	 * run its first attempt started. A caller that must never start a run by accident previews through
	 * `POST /subscriptions/billing-run/preview` instead, which an API without the preview answers `404`.
	 *
	 * @param entity The instant to run against, how many subscriptions one pass may take, which subscriptions, and
	 * how the run answers.
	 * @param idempotencyKey The caller's retry key, read by a recorded run.
	 * @param response The response, whose status a preview and a started run set.
	 * @returns What the pass or the run did, the preview, or the started run's handle.
	 */
	@ApiOperation({ summary: 'Run the subscription billing pass' })
	@ApiHeader({
		name: 'Idempotency-Key',
		required: false,
		description: 'A recorded run retried under the same key answers with the run its first attempt started.'
	})
	@ApiResponse({ status: HttpStatus.OK, description: 'The pass ran.' })
	@ApiResponse({
		status: HttpStatus.ACCEPTED,
		description: 'The run started; its progress and its result are read from /operations/:id.'
	})
	@ApiResponse({
		status: HttpStatus.CONFLICT,
		description: 'Another run of the organization has not finished.'
	})
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_BILL)
	@Post('billing-run')
	@UseValidationPipe({ transform: true, whitelist: true })
	async billingRun(
		@Body() entity: RunSubscriptionBillingDTO,
		@Headers('idempotency-key') idempotencyKey?: string,
		@Res({ passthrough: true }) response?: Response
	): Promise<ISubscriptionBillingRunOutcome | ISubscriptionBillingRunPreview | AsyncAccepted> {
		const mode = billingRunModeOf(entity);

		if (mode === SubscriptionBillingRunMode.PREVIEW) {
			response?.status(HttpStatus.OK);
			return await this.billingRunService.preview(entity);
		}

		if (mode === SubscriptionBillingRunMode.START) {
			return await this.startBillingRun(entity, idempotencyKey, response);
		}

		if (mode === SubscriptionBillingRunMode.RUN) {
			return await this.billingRunService.run(entity, { idempotencyKey });
		}

		return await this.subscriptionService.runBilling({
			asOf: entity.asOf,
			limit: entity.limit,
			subscriptionId: entity.subscriptionId
		});
	}

	/**
	 * Starts a billing run and answers `202` with its handle, as a route declaring `@AcceptedOperation` answers.
	 *
	 * The route cannot declare it: the outcome of a run it runs to its end names its operation too, and the
	 * decorator's interceptor would answer that outcome as an accepted operation.
	 *
	 * @param entity The run's filters and instant.
	 * @param idempotencyKey The caller's retry key.
	 * @param response The response the status and the headers are set on.
	 * @returns The run's handle.
	 */
	private async startBillingRun(
		entity: RunSubscriptionBillingDTO,
		idempotencyKey: string | undefined,
		response: Response | undefined
	): Promise<AsyncAccepted> {
		const operation = await this.billingRunService.start(entity, { idempotencyKey });
		const located = locateOperation(operationRefOf(operation));

		response?.setHeader('Location', located.location);
		response?.setHeader('Retry-After', String(located.retryAfterSeconds));
		response?.status(HttpStatus.ACCEPTED);

		return located.accepted;
	}

	/**
	 * Previews a billing run, writing nothing: the route that can only preview.
	 *
	 * `POST /subscriptions/billing-run` previews when its body says `preview: true`, and an API from before that member
	 * drops it and runs the pass instead. A caller that cannot know which API answers (a rolling deploy, a rollback)
	 * therefore asks here: an API without this route answers `404`, and this handler reaches the preview and nothing
	 * else, whatever the body says. It answers what the run route's preview answers for the same selection, under the
	 * same grant, guards and feature code, in the caller's tenant and organization. A body that asks for a run
	 * (`preview: false`) or for an operation (`async`) is refused rather than previewed.
	 *
	 * @param entity The run's selection and instant: the body of the run route.
	 * @returns What the run would do: its lines, held and refused subscriptions and totals per currency.
	 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_PREVIEW_ONLY` or `SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC`
	 * when the body asks for a run or an operation, `SUBSCRIPTION_BILLING_RUN_FUTURE_DATE` when the instant is later
	 * than now.
	 */
	@ApiOperation({ summary: 'Preview the subscription billing run, billing and writing nothing' })
	@ApiResponse({ status: HttpStatus.OK, description: 'What the run would do. Nothing was billed or written.' })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'The body asks for a run (preview: false) or an operation (async), or the instant is later than now.'
	})
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_BILL)
	@HttpCode(HttpStatus.OK)
	@Post('billing-run/preview')
	@UseValidationPipe({ transform: true, whitelist: true })
	async billingRunPreview(@Body() entity: RunSubscriptionBillingDTO): Promise<ISubscriptionBillingRunPreview> {
		assertBillingRunPreviewOnly(entity);

		return await this.billingRunService.preview(entity);
	}

	/**
	 * Previews the next billing of a subscription, writing nothing.
	 *
	 * The amount is computed by the function `POST /subscriptions/:id/bill` bills with, over the same
	 * lines, currency and discount, for the period the bill would cover — so what this answers is what
	 * that route would charge. Nothing is claimed, created or emitted, so the route is a read and runs
	 * under the read grant, the class-level `SUBSCRIPTIONS_VIEW`, stated on the handler as its siblings
	 * state theirs. The `upcomingSubscriptionBilling` field answers the same preview.
	 *
	 * @param id The subscription.
	 * @returns The next billing, or nothing when the subscription will not bill again as it stands —
	 * cancelled, expired, failed, pending and never activated, paused indefinitely, at its plan's cycle
	 * ceiling, cancelled at the end of the period it would next bill, or that period already settled.
	 */
	@ApiOperation({ summary: 'Preview the next billing of a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The next billing, or an empty body when there is none.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The subscription is not the caller’s.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_VIEW)
	@Get(':id/upcoming-billing')
	async upcomingBilling(@Param('id', UUIDValidationPipe) id: ID): Promise<ISubscriptionUpcomingBilling | null> {
		return await this.subscriptionService.previewNextBilling(id);
	}

	/**
	 * Reads a subscription's billing history.
	 *
	 * @param id The subscription.
	 * @returns Its cycles, newest period first.
	 */
	@ApiOperation({ summary: 'List the billing history of a subscription' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The history was listed.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_VIEW)
	@Get(':id/billings')
	async billings(@Param('id', UUIDValidationPipe) id: ID): Promise<SubscriptionBilling[]> {
		return await this.subscriptionService.findBillings(id);
	}

	/**
	 * Reads a subscription with its lines and its billing history.
	 *
	 * @param id The subscription to read.
	 * @returns The subscription.
	 */
	@ApiOperation({ summary: 'Find a subscription with its lines and its history' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscription was found.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_VIEW)
	@Get(':id')
	async findById(@Param('id', UUIDValidationPipe) id: ID): Promise<Subscription> {
		return await this.subscriptionService.findOneDetailed(id);
	}

	/**
	 * Lists subscriptions.
	 *
	 * @param options The filter, including `filter[status]`, `filter[planId]` and `filter[customerId]`.
	 * @returns The subscriptions, paginated.
	 */
	@ApiOperation({ summary: 'List subscriptions' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The subscriptions were listed.' })
	@Permissions(SubscriptionPermissions.SUBSCRIPTIONS_VIEW)
	@Get()
	async findAll(@Query() options: BaseQueryDTO<Subscription>): Promise<IPagination<Subscription>> {
		return await this.subscriptionService.findAll(options);
	}
}
