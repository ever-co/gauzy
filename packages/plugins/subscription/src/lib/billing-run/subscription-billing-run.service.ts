import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	InternalServerErrorException,
	Logger,
	NotFoundException,
	OnModuleInit
} from '@nestjs/common';
import { ID, OperationStatus } from '@gauzy/contracts';
import {
	EventOutboxService,
	IOperationStepContext,
	Operation,
	OperationRegistry,
	OperationService,
	RequestContext
} from '@gauzy/core';
import {
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunLine,
	ISubscriptionBillingRunOutcome,
	ISubscriptionBillingRunPreview,
	ISubscriptionBillingRunRequest,
	ISubscriptionBillingRunResult,
	SUBSCRIPTION_BILLING_RUN_AGGREGATE,
	SUBSCRIPTION_BILLING_RUN_OPERATION,
	SubscriptionBillingRunDecision
} from '../subscription.types';
import { Subscription } from '../subscription/subscription.entity';
import { SubscriptionService } from '../subscription/subscription.service';
import { SubscriptionBillingService } from '../subscription-billing/subscription-billing.service';
import { TypeOrmSubscriptionBillingRepository } from '../subscription-billing/repository/type-orm-subscription-billing.repository';
import {
	ISubscriptionBillingRunBilled,
	ISubscriptionBillingRunInput,
	ISubscriptionBillingRunSelection,
	ISubscriptionBillingRunStepInput,
	SUBSCRIPTION_BILLING_RUN_LEASE_MS,
	SubscriptionBillingRunStep,
	subscriptionBillingRunDefinition
} from './subscription-billing-run.operation';
import {
	INVOICE_OPEN_HOLD,
	billingRunInstantOf,
	billingRunKeyOf,
	billingRunLimitOf,
	billingRunRefusalOf,
	billingRunResultOf,
	billingRunTotalsOf,
	cycleBillingDate,
	failedBillingOutcomeOf,
	matchesRunFilters,
	namedSubscriptionsOf,
	subscriptionDueAt
} from './subscription-billing-run.rules';

/** The event a run appends once it has billed what it took: its counts and its failures. */
export const SUBSCRIPTION_BILLING_RUN_COMPLETED = 'subscription.billing-run-completed';

/**
 * A step refused to a caller outside its run's scope. It is not retryable: no attempt in that caller's scope may run
 * the step, so the runtime fails it at once.
 */
export class SubscriptionBillingRunScopeError extends ForbiddenException {
	readonly retryable = false;

	constructor(readonly code: string, message: string) {
		super(`${code}: ${message}`);
		this.name = 'SubscriptionBillingRunScopeError';
	}
}

/** The subscriptions a run takes, and the ones it reports without billing. */
interface ISubscriptionBillingRunChoice {
	taken: Subscription[];
	held: ISubscriptionBillingRunLine[];
	refusals: ISubscriptionBillingRunLine[];
}

/** How a caller starts a run. */
export interface ISubscriptionBillingRunStartOptions {
	/** The caller's `Idempotency-Key`: the same key answers with the run it started, instead of starting another. */
	idempotencyKey?: string;
	/** The moment the run is asked for; the run's instant may not be later. */
	now?: Date;
}

/**
 * A billing run recorded as a core `SUBSCRIPTION_BILLING_RUN` operation: one live run per organization, its steps and
 * its result listed by the platform's `/operations`.
 *
 * It takes what the pass `SubscriptionService.runBilling` takes, narrowed by the run's filters, and bills each
 * subscription through `billCycle`, so a run, a pass and a bill by hand are the same code with the same idempotency
 * and the same dunning. Before it bills, it refuses a subscription that starts, or whose cycle is due, after the
 * run's instant (FR-59), and it reports the subscriptions whose calendar waits on an open invoice as held. A preview
 * reads the same choice and prices each cycle as `billCycle` would (`SubscriptionService.explainCycleAt`), writing
 * nothing. Each step runs only in the tenant and organization the run was opened in (`scopeOf`).
 */
@Injectable()
export class SubscriptionBillingRunService implements OnModuleInit {
	private readonly logger = new Logger(SubscriptionBillingRunService.name);

	constructor(
		private readonly subscriptionService: SubscriptionService,
		private readonly billingService: SubscriptionBillingService,
		private readonly operationService: OperationService,
		private readonly operationRegistry: OperationRegistry,
		private readonly outbox: EventOutboxService,
		private readonly typeOrmSubscriptionBillingRepository: TypeOrmSubscriptionBillingRepository
	) {}

	/**
	 * Registers the run's steps with the operation runtime.
	 */
	onModuleInit(): void {
		this.operationRegistry.register(
			SUBSCRIPTION_BILLING_RUN_OPERATION,
			subscriptionBillingRunDefinition({
				select: (input) => this.selectStep(input),
				bill: (input, context) => this.billStep(input, context),
				report: (input, context) => this.reportStep(input, context)
			})
		);
	}

	/**
	 * What a run would do, written nowhere: the subscriptions it takes, each with the decision `billCycle` takes for it
	 * and, for a cycle it bills, the plan, the period and the amount; the held and refused ones; the totals per currency.
	 * A cycle the run could not charge (no payment method remembered, a payer that may not be charged) is a line that
	 * fails with the run's own code, and is left out of the totals.
	 *
	 * @param request The run's filters and instant.
	 * @param now The moment the preview is asked for.
	 * @returns The preview.
	 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_FUTURE_DATE` when the instant is later than now.
	 */
	public async preview(
		request: ISubscriptionBillingRunRequest,
		now: Date = new Date()
	): Promise<ISubscriptionBillingRunPreview> {
		const asOf = billingRunInstantOf(request.asOf, now);
		const choice = await this.choose(request, asOf);
		const lines: ISubscriptionBillingRunLine[] = [];

		for (const subscription of choice.taken) {
			lines.push(await this.explain(subscription, asOf));
		}

		lines.push(...choice.held, ...choice.refusals);

		return { preview: true, asOf, examined: lines.length, totals: billingRunTotalsOf(lines), lines };
	}

	/**
	 * Starts a run and lets it go on after the answer: the caller reads its progress and its result from
	 * `/operations/:id`.
	 *
	 * @param request The run's filters and instant.
	 * @param options The caller's key and the moment the run is asked for.
	 * @returns The run's operation.
	 * @throws ConflictException `SUBSCRIPTION_BILLING_RUN_IN_PROGRESS` while another run of the organization is live.
	 */
	public async start(
		request: ISubscriptionBillingRunRequest,
		options: ISubscriptionBillingRunStartOptions = {}
	): Promise<Operation> {
		const operation = await this.open(request, options);

		void this.drive(operation.id as ID);

		return operation;
	}

	/**
	 * Runs a run to its end and answers what it did, in the shape the pass answers, with the run's operation, its
	 * held and refused subscriptions.
	 *
	 * @param request The run's filters and instant.
	 * @param options The caller's key and the moment the run is asked for.
	 * @returns What the run did.
	 * @throws ConflictException `SUBSCRIPTION_BILLING_RUN_IN_PROGRESS` while another run of the organization is live.
	 */
	public async run(
		request: ISubscriptionBillingRunRequest,
		options: ISubscriptionBillingRunStartOptions = {}
	): Promise<ISubscriptionBillingRunOutcome> {
		const operation = await this.open(request, options);
		const executed = await this.operationService.execute(operation.id as ID, {
			leaseMs: SUBSCRIPTION_BILLING_RUN_LEASE_MS
		});

		return await this.outcomeOf(executed.operation);
	}

	/**
	 * Opens a run's operation, held on the organization so two live runs of one organization cannot both bill.
	 *
	 * @param request The run's filters and instant.
	 * @param options The caller's key and the moment the run is asked for.
	 * @returns The operation this request opened, or the one its key opened before.
	 */
	private async open(request: ISubscriptionBillingRunRequest, options: ISubscriptionBillingRunStartOptions): Promise<Operation> {
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();

		if (!tenantId || !organizationId) {
			throw new BadRequestException(
				'SUBSCRIPTION_BILLING_RUN_ORGANIZATION_REQUIRED: a run recorded as an operation bills one organization; state the organization.'
			);
		}

		const asOf = billingRunInstantOf(request.asOf, options.now ?? new Date());
		const idempotencyKey = billingRunKeyOf(options.idempotencyKey);
		const { operation, created } = await this.operationService.start({
			type: SUBSCRIPTION_BILLING_RUN_OPERATION,
			input: { ...this.inputOf(request, asOf, { tenantId, organizationId }) },
			aggregateType: SUBSCRIPTION_BILLING_RUN_AGGREGATE,
			aggregateId: organizationId,
			idempotencyKey
		});
		const sameKey = !!idempotencyKey && operation.idempotencyKey === idempotencyKey;

		if (!created && !sameKey) {
			throw new ConflictException(
				`SUBSCRIPTION_BILLING_RUN_IN_PROGRESS: run ${operation.id} of this organization has not finished; start another once it has.`
			);
		}

		return operation;
	}

	/**
	 * @param request The run's filters.
	 * @param asOf The instant it bills at.
	 * @param scope The tenant and organization it is opened in, the only ones its steps run in.
	 * @returns What its operation records, every member a JSON value.
	 */
	private inputOf(
		request: ISubscriptionBillingRunRequest,
		asOf: Date,
		scope: { tenantId: ID; organizationId: ID }
	): ISubscriptionBillingRunInput {
		const input: ISubscriptionBillingRunInput = {
			asOf: asOf.toISOString(),
			limit: billingRunLimitOf(request.limit),
			...scope
		};
		const named = namedSubscriptionsOf(request);

		if (named.length) {
			input.subscriptionIds = named;
		}

		if (request.planId) {
			input.planId = request.planId;
		}

		if (request.customerId) {
			input.customerId = request.customerId;
		}

		return input;
	}

	/**
	 * Drives a started run in the background. It runs in the request's context, so it reads and writes the caller's
	 * tenant and organization as the request would.
	 *
	 * @param operationId The run.
	 */
	private async drive(operationId: ID): Promise<void> {
		try {
			await this.operationService.execute(operationId, { leaseMs: SUBSCRIPTION_BILLING_RUN_LEASE_MS });
		} catch (error) {
			this.logger.error(`Billing run ${operationId} stopped: ${(error as Error)?.message ?? error}`);
		}
	}

	/**
	 * @param operation The run, as its last pass left it.
	 * @returns What it did, in the shape the pass answers.
	 * @throws ConflictException `SUBSCRIPTION_BILLING_RUN_IN_PROGRESS` when another process is still driving it.
	 * @throws InternalServerErrorException `SUBSCRIPTION_BILLING_RUN_FAILED` when it stopped before its end.
	 */
	private async outcomeOf(operation: Operation): Promise<ISubscriptionBillingRunOutcome> {
		const live = [OperationStatus.PENDING, OperationStatus.RUNNING].includes(operation.status);

		if (live) {
			throw new ConflictException(
				`SUBSCRIPTION_BILLING_RUN_IN_PROGRESS: run ${operation.id} is still running; GET /operations/${operation.id} tells where it is.`
			);
		}

		if (operation.status !== OperationStatus.COMPLETED) {
			throw new InternalServerErrorException(
				`SUBSCRIPTION_BILLING_RUN_FAILED: run ${operation.id} stopped before its end; GET /operations/${operation.id} tells where.`
			);
		}

		const steps = await this.operationService.findSteps(operation.id as ID);
		const billed = steps.find((step) => step.name === SubscriptionBillingRunStep.BILL)?.output as
			| ISubscriptionBillingRunBilled
			| undefined;
		const result = (operation.result as { output?: ISubscriptionBillingRunResult } | undefined)?.output;

		return {
			examined: result?.examined ?? 0,
			billed: result?.billed ?? 0,
			failed: result?.failed ?? 0,
			skipped: result?.skipped ?? 0,
			held: result?.held ?? 0,
			refused: result?.refused ?? 0,
			refusals: result?.refusals ?? [],
			results: billed?.outcomes ?? [],
			operationId: operation.id as ID
		};
	}

	/**
	 * The select step: the subscriptions the run bills. A run that names none first recovers the changes abandoned with
	 * a plan reserved, as the pass does.
	 */
	private async selectStep(input: ISubscriptionBillingRunStepInput): Promise<ISubscriptionBillingRunSelection> {
		this.scopeOf(input);

		const request = this.requestOf(input);
		const named = namedSubscriptionsOf(request);

		if (!named.length) {
			await this.subscriptionService.recoverAbandonedChanges(billingRunLimitOf(request.limit));
		}

		const choice = await this.choose(request, new Date(input.asOf));

		return {
			subscriptionIds: choice.taken.map((subscription) => subscription.id as ID),
			periodStarts: await this.selectedPeriods(choice.taken, new Date(input.asOf)),
			held: choice.held,
			refusals: choice.refusals
		};
	}

	private async selectedPeriods(taken: Subscription[], asOf: Date): Promise<string[]> {
		const starts: string[] = [];
		for (const subscription of taken) {
			const start = await this.subscriptionService.billingRunPeriodStart(subscription, asOf);
			starts.push(start.toISOString());
		}
		return starts;
	}

	/**
	 * The bill step: each subscription the select step took, billed through `billCycle`, one failure never stopping
	 * the others. A cycle the run wrote is stamped with the run. A cancellation asked of the run stops it between two
	 * subscriptions, and so does its deadline drawing near: the ones left stay due for a later run.
	 */
	private async billStep(
		input: ISubscriptionBillingRunStepInput,
		context: IOperationStepContext
	): Promise<ISubscriptionBillingRunBilled> {
		this.scopeOf(input);

		const asOf = new Date(input.asOf);
		const selection = input.outputs.select;
		const taken = selection?.subscriptionIds ?? [];
		const periods = selection?.periodStarts;
		if (!periods || periods.length !== taken.length || !context.checkpointVariables) {
			throw new ConflictException('SUBSCRIPTION_BILLING_RUN_UNPINNED: start a new run to select the periods.');
		}

		const outcomes = (context.variables.billingOutcomes ?? []) as ISubscriptionBillingOutcome[];
		if (outcomes.length > taken.length || outcomes.some((row, i) => row.subscriptionId !== taken[i])) {
			throw new ConflictException('SUBSCRIPTION_BILLING_RUN_CHECKPOINT_MISMATCH');
		}
		for (let i = outcomes.length; i < taken.length; i++) {
			if (await context.cancelRequested()) {
				break;
			}

			if (this.nearsDeadline(context)) {
				this.logger.warn(
					`Billing run ${context.operationId} stopped near its deadline with ${taken.length - outcomes.length} of its subscriptions unbilled; a later run bills them.`
				);
				break;
			}

			const periodStart = new Date(periods[i]);
			if (!Number.isFinite(periodStart.getTime())) {
				throw new ConflictException('SUBSCRIPTION_BILLING_RUN_INVALID_PERIOD');
			}
			const outcome = await this.billOne(taken[i], asOf, context.operationId, periodStart);
			outcomes.push(outcome);
			context.variables.billingOutcomes = outcomes;
			await context.checkpointVariables();
		}

		// Completing the step stores its final output and clears the interim copy together.
		delete context.variables.billingOutcomes;
		return { outcomes };
	}

	/**
	 * The runtime refuses a step once the run's deadline has passed, so a bill step must end before it or the run is
	 * left unreported. Billing one subscription takes far less than the lease the run holds, so a step that takes no
	 * subscription within a lease of the deadline always ends before it.
	 *
	 * @param context The bill step's context.
	 * @returns True once the deadline is less than a lease away.
	 */
	private nearsDeadline(context: IOperationStepContext): boolean {
		if (!context.deadlineAt) {
			return false;
		}

		return Date.now() >= new Date(context.deadlineAt).getTime() - SUBSCRIPTION_BILLING_RUN_LEASE_MS;
	}

	/**
	 * @param subscriptionId The subscription.
	 * @param asOf The instant the run bills at.
	 * @param operationId The run.
	 * @param periodStart The exact cycle the selection recorded.
	 * @returns What its cycle did.
	 */
	private async billOne(subscriptionId: ID, asOf: Date, operationId: ID, periodStart: Date): Promise<ISubscriptionBillingOutcome> {
		let outcome: ISubscriptionBillingOutcome;

		try {
			outcome = await this.subscriptionService.billCycle(subscriptionId, {
				asOf,
				dueOnly: true,
				run: { operationId, periodStart }
			});
		} catch (error) {
			return failedBillingOutcomeOf(subscriptionId, error);
		}

		const wroteCycle = !!outcome.billingId && !outcome.replayed;

		if (wroteCycle) {
			await this.stamp(outcome.billingId as ID, operationId);
		}

		return outcome;
	}

	/**
	 * Records the run on a cycle it billed. The cycle is billed whether or not the record is written, so a failure to
	 * write it is logged rather than failing the run.
	 */
	private async stamp(billingId: ID, operationId: ID): Promise<void> {
		try {
			await this.billingService.recordRunOf(billingId, operationId);
		} catch (error) {
			this.logger.warn(
				`Billing run ${operationId}: cycle ${billingId} was billed, its run could not be recorded: ${(error as Error)?.message ?? error}`
			);
		}
	}

	/**
	 * The report step: the run's counts and failures, which become the operation's result, appended once as
	 * `subscription.billing-run-completed`.
	 */
	private async reportStep(
		input: ISubscriptionBillingRunStepInput,
		context: IOperationStepContext
	): Promise<ISubscriptionBillingRunResult> {
		const { tenantId, organizationId } = this.scopeOf(input);
		const outputs = await this.recordedOutputsOf(input, context.operationId);
		const selection = outputs.select;
		const result = billingRunResultOf(
			input.asOf,
			{ held: selection?.held ?? [], refusals: selection?.refusals ?? [] },
			outputs.bill?.outcomes ?? []
		);

		await this.outbox.append(this.typeOrmSubscriptionBillingRepository.manager, {
			name: SUBSCRIPTION_BILLING_RUN_COMPLETED,
			aggregateType: SUBSCRIPTION_BILLING_RUN_OPERATION,
			aggregateId: context.operationId,
			data: { operationId: context.operationId, ...result },
			tenantId,
			organizationId
		} as Parameters<EventOutboxService['append']>[1]);

		return result;
	}

	/**
	 * The scope a run was opened in, refused to any other. Every read and write a step makes, down to the order path
	 * `billCycle` takes, is scoped by the caller's request, and core's retry and resume find a run by its tenant alone:
	 * a step driven from another organization, or from none, would bill that organization's due subscriptions, or every
	 * organization's, under this run. Running only when the caller's scope is the run's own is what keeps every one of
	 * those reads inside it; a run opened before it recorded its scope fails rather than take the caller's.
	 *
	 * @param input What the run's operation recorded.
	 * @returns The run's tenant and organization.
	 * @throws SubscriptionBillingRunScopeError `SUBSCRIPTION_BILLING_RUN_SCOPE_UNRECORDED` when the run recorded no
	 * scope, `SUBSCRIPTION_BILLING_RUN_SCOPE_MISMATCH` when the caller's tenant or organization is not the run's.
	 */
	private scopeOf(input: ISubscriptionBillingRunInput): { tenantId: ID; organizationId: ID } {
		const { tenantId, organizationId } = input;

		if (!tenantId || !organizationId) {
			throw new SubscriptionBillingRunScopeError(
				'SUBSCRIPTION_BILLING_RUN_SCOPE_UNRECORDED',
				'this run was opened before a run recorded its organization, so it cannot tell whose subscriptions it bills; start a new run.'
			);
		}

		const sameTenant = RequestContext.currentTenantId() === tenantId;
		const sameOrganization = RequestContext.currentOrganizationId() === organizationId;

		if (!sameTenant || !sameOrganization) {
			throw new SubscriptionBillingRunScopeError(
				'SUBSCRIPTION_BILLING_RUN_SCOPE_MISMATCH',
				'a run bills only the organization it was opened in; retry or resume it from that organization.'
			);
		}

		return { tenantId, organizationId };
	}

	/**
	 * What the select and bill steps recorded. The runtime hands a step the outputs of completed steps only, and a report
	 * that failed sends the run through the compensation walk, which marks those two steps, having no undo, as skipped:
	 * a retried report reads them from the steps' own rows, so it counts what the run billed without billing again.
	 *
	 * @param input What the report step was handed.
	 * @param operationId The run.
	 * @returns The two steps' outputs.
	 */
	private async recordedOutputsOf(
		input: ISubscriptionBillingRunStepInput,
		operationId: ID
	): Promise<ISubscriptionBillingRunStepInput['outputs']> {
		const handed = input.outputs;
		const bothHanded = !!handed.select && !!handed.bill;

		if (bothHanded) {
			return handed;
		}

		const steps = await this.operationService.findSteps(operationId);
		const recorded = (name: SubscriptionBillingRunStep) => steps.find((step) => step.name === name)?.output;
		const select = handed.select ?? recorded(SubscriptionBillingRunStep.SELECT);
		const bill = handed.bill ?? recorded(SubscriptionBillingRunStep.BILL);

		return {
			select: select as ISubscriptionBillingRunSelection | undefined,
			bill: bill as ISubscriptionBillingRunBilled | undefined
		};
	}

	/**
	 * @param input What the run's operation recorded.
	 * @returns The request it records.
	 */
	private requestOf(input: ISubscriptionBillingRunInput): ISubscriptionBillingRunRequest {
		return {
			asOf: new Date(input.asOf),
			limit: input.limit,
			subscriptionIds: input.subscriptionIds,
			planId: input.planId,
			customerId: input.customerId
		};
	}

	/**
	 * The subscriptions a run takes: the ones it was named, or the due ones the pass would take, narrowed by its
	 * filters; less the ones it refuses (FR-59). A named subscription the caller cannot read, or that the filters leave
	 * out, is refused by name rather than failing the run; one whose calendar waits on an open invoice is held, as the
	 * scan holds it.
	 *
	 * @param request The run's filters.
	 * @param asOf The instant it bills at.
	 * @returns What it takes, holds and refuses.
	 */
	private async choose(request: ISubscriptionBillingRunRequest, asOf: Date): Promise<ISubscriptionBillingRunChoice> {
		const filters = { planId: request.planId, customerId: request.customerId };
		const named = namedSubscriptionsOf(request);

		if (!named.length) {
			const { due, held } = await this.subscriptionService.findDueForRun(asOf, billingRunLimitOf(request.limit), filters);
			const gated = this.gate(due, asOf);

			return { ...gated, held: held.map((subscription) => this.heldLineOf(subscription)) };
		}

		const found: Subscription[] = [];
		const refusals: ISubscriptionBillingRunLine[] = [];

		for (const subscriptionId of named) {
			const subscription = await this.findNamed(subscriptionId);

			if (!subscription) {
				refusals.push({
					subscriptionId,
					decision: SubscriptionBillingRunDecision.REFUSE,
					reason: 'SUBSCRIPTION_NOT_FOUND',
					message: 'SUBSCRIPTION_NOT_FOUND: the subscription is not one of this organization.'
				});
				continue;
			}

			if (!matchesRunFilters(subscription, filters)) {
				refusals.push({
					subscriptionId,
					customerId: subscription.customerId,
					decision: SubscriptionBillingRunDecision.REFUSE,
					reason: 'SUBSCRIPTION_NOT_SELECTED',
					message: 'SUBSCRIPTION_NOT_SELECTED: the subscription is not on the plan, or not of the customer, the run is narrowed to.'
				});
				continue;
			}

			found.push(subscription);
		}

		const gated = this.gate(found, asOf);
		const holding = await this.subscriptionService.heldByOpenInvoice(gated.taken);
		const taken = gated.taken.filter((subscription) => !holding.has(String(subscription.id)));
		const held = gated.taken.filter((subscription) => holding.has(String(subscription.id)));

		return {
			taken,
			held: held.map((subscription) => this.heldLineOf(subscription)),
			refusals: [...refusals, ...gated.refusals]
		};
	}

	/**
	 * @param subscriptionId A subscription a run was named.
	 * @returns It, or null when it is not the caller's.
	 */
	private async findNamed(subscriptionId: ID): Promise<Subscription | null> {
		try {
			return await this.subscriptionService.findOneScoped(subscriptionId);
		} catch (error) {
			if (error instanceof NotFoundException) {
				return null;
			}

			throw error;
		}
	}

	/**
	 * Refuses the subscriptions whose cycle is due after the run's instant (FR-59): the run bills a cycle from its
	 * billing date, never before. A subscription records no start date of its own (its `createdAt` is when the row was
	 * written), so one that has not started yet is one whose first cycle is not due, which is how today's pass reads it.
	 *
	 * @param subscriptions The subscriptions the run would take.
	 * @param asOf The instant it bills at.
	 * @returns The ones it takes and the ones it refuses.
	 */
	private gate(subscriptions: Subscription[], asOf: Date): Pick<ISubscriptionBillingRunChoice, 'taken' | 'refusals'> {
		const taken: Subscription[] = [];
		const refusals: ISubscriptionBillingRunLine[] = [];

		for (const subscription of subscriptions) {
			const dueAt = subscriptionDueAt(subscription);
			let billingDate: Date | null = null;

			if (dueAt) {
				billingDate = cycleBillingDate(dueAt);
			}

			const refusal = billingRunRefusalOf({ billingDate }, asOf);

			if (!refusal) {
				taken.push(subscription);
				continue;
			}

			refusals.push({
				subscriptionId: subscription.id as ID,
				customerId: subscription.customerId,
				decision: SubscriptionBillingRunDecision.REFUSE,
				reason: refusal.reason,
				message: refusal.message,
				billingDate: billingDate ?? undefined
			});
		}

		return { taken, refusals };
	}

	/**
	 * @param subscription A due subscription whose calendar waits on an open invoice.
	 * @returns Its line: held until the invoice is paid.
	 */
	private heldLineOf(subscription: Subscription): ISubscriptionBillingRunLine {
		return {
			subscriptionId: subscription.id as ID,
			customerId: subscription.customerId,
			...INVOICE_OPEN_HOLD
		};
	}

	/**
	 * @param subscription A subscription the run takes.
	 * @param asOf The instant it bills at.
	 * @returns Its line; a cycle that cannot be read fails its line rather than the preview.
	 */
	private async explain(subscription: Subscription, asOf: Date): Promise<ISubscriptionBillingRunLine> {
		try {
			return await this.subscriptionService.explainCycleAt(subscription, asOf);
		} catch (error) {
			const failed = failedBillingOutcomeOf(subscription.id as ID, error);

			return {
				subscriptionId: subscription.id as ID,
				customerId: subscription.customerId,
				decision: SubscriptionBillingRunDecision.FAIL,
				reason: failed.errorCode,
				message: failed.message
			};
		}
	}
}
