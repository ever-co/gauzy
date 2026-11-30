import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained, sanitizeErrorMessage, sanitizeForLogging } from '../common/error-utils';
import {
	previewTokenRefusal,
	registerReadTool,
	registerWriteTool,
	WriteCommitContext,
	WriteConventionArgs,
	WritePreview
} from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { McpToolRoute } from './tool-metadata';
import { buildListQuery, pageAnswerOf, validateOrganizationContext } from './utils';

const PLANS_PATH = '/api/subscription-plans';
const SUBSCRIPTIONS_PATH = '/api/subscriptions';
const BILLINGS_PATH = '/api/subscription-billings';
const BILLING_RUN_PATH = '/api/subscriptions/billing-run';

const BILLING_RUN_TOOL = 'subscriptions_billing_run';

const logger = new Logger('SubscriptionTools');

/** What every subscription tool declares: its group and the feature code its routes are gated by. */
const SUBSCRIPTIONS = { group: 'subscriptions', feature: 'FEATURE_SUBSCRIPTION' };

const PLAN: McpToolRoute = { method: 'GET', path: '/api/subscription-plans/:id' };
const PLAN_LIST: McpToolRoute = { method: 'GET', path: '/api/subscription-plans' };
const CREATE_SUBSCRIPTION: McpToolRoute = { method: 'POST', path: '/api/subscriptions' };
const SUBSCRIPTION: McpToolRoute = { method: 'GET', path: '/api/subscriptions/:id' };
const SUBSCRIPTION_LIST: McpToolRoute = { method: 'GET', path: '/api/subscriptions' };
const UPCOMING_BILLING: McpToolRoute = { method: 'GET', path: '/api/subscriptions/:id/upcoming-billing' };
const BILLING_LIST: McpToolRoute = { method: 'GET', path: '/api/subscription-billings' };
const BILLING_RUN: McpToolRoute = { method: 'POST', path: '/api/subscriptions/billing-run' };

const DEFAULT_PAGE_SIZE = 20;

const BILLING_PERIODS = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
const SUBSCRIPTION_STATUSES = ['PENDING', 'ACTIVE', 'PAUSED', 'CANCELED', 'EXPIRED', 'FAILED'] as const;
const BILLING_STATUSES = ['PENDING', 'INVOICED', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'] as const;

/** The status the API answers a request it refuses as invalid with, such as a subscription without lines to price. */
const BAD_REQUEST = 400;
const NOT_FOUND = 404;

/** A decimal the subscription quantity and price columns (`numeric(20,6)`) hold exactly, without sign or exponent. */
const EXACT_DECIMAL = /^\d{1,14}(?:\.\d{1,6})?$/;

/** A route that honours an `Idempotency-Key` refuses one shorter than this. */
const SHORTEST_IDEMPOTENCY_KEY = 8;

/** How many subscriptions one billing run takes: the route's own default, which the tool leaves as it is. */
const RUN_PASS_SIZE = 200;

/**
 * The most rows a list route answers in one page, and how many rows of the page before each page reads again: the rows
 * that show whether the list moved under the read.
 */
const LIST_PAGE_SIZE = 100;
const LIST_PAGE_OVERLAP = 10;

/** How many times the preview reads a list from the start while rows leave or join it before the page being read. */
const LIST_READ_ATTEMPTS = 3;

const LIST_CHANGED_REFUSAL =
	'The subscriptions changed too much while they were read to preview a run. Preview again. Nothing was billed.';

/** The statuses a billing run takes, in the order it reads them: active, paused, pending inside a trial. */
const RUN_STATUSES = ['ACTIVE', 'PAUSED', 'PENDING'] as const;

/** The keys of a subscription's metadata the billing run reads. */
const TRIAL_ENDS_AT = 'trialEndsAt';
const CANCEL_AT_PERIOD_END = 'cancelAtPeriodEnd';
const CHARGED_SETUP_FEES = 'chargedSetupFeePlanIds';
const PENDING_CREDIT = 'pendingCredit';

/** An unpaid invoice whose cycle holds its subscription's calendar until it is paid: the run leaves such a one out. */
const OPEN_INVOICE_STATUS = 'INVOICED';
const CALENDAR_DEFERRED = 'calendarDeferred';

/** The plan change a subscription records for a later period, which the run applies when that period opens. */
const SCHEDULED_PLAN_CHANGE = 'scheduledPlanChange';

const CHARGE_WARNING =
	'Each billed cycle raises an order for its amount, with the setup fee and less the carried credit shown, and ' +
	'charges it to the payment method remembered for the subscription. This preview does not check that the method ' +
	'can still be charged: one that cannot fails the cycle instead, a step of its dunning.';
const MISSING_PAYER_REASON =
	'No payment method is remembered for it: the run records a failed charge of its cycle ' +
	'(SUBSCRIPTION_PAYMENT_METHOD_MISSING), a step of its dunning, and raises no order.';
const RECOVERY_WARNING =
	'Before billing, the run also settles the plan changes of the organization left unfinished, which this preview ' +
	'does not show.';
const PAST_INSTANT_REFUSAL =
	'The next billings are read as of now, so a run as of an instant already past can be neither previewed nor run ' +
	'here. Omit asOf to run as of now. Nothing was billed.';
const PREVIEW_TOKEN_REQUIRED =
	'The billing run commits only the run a preview showed: preview it, then commit with its previewToken. ' +
	'Nothing was billed.';
const SELECTION_CHANGED_REFUSAL =
	'The selection changed since the preview: a subscription fell due or left the run, or a cycle shown moved its ' +
	'period or its amount. Preview again. Nothing was billed.';
const PREVIEW_UNUSABLE_REFUSAL =
	'The previewToken cannot commit this run any more: it expired, or this server did not answer it. Preview again. ' +
	'Nothing was billed.';
const FUTURE_INSTANT_REFUSAL =
	'The run bills at once every period due by its instant, so a run as of a later instant would charge periods ' +
	'before they are due. Omit asOf to run as of now. Nothing was billed.';

/**
 * The code the run route gives a subscription whose billing threw an error naming no code of its own: one the route did
 * not foresee, whose raw message (a database or driver error, say) it puts in the run's answer as it is.
 */
const UNFORESEEN_FAILURE_CODE = 'SUBSCRIPTION_BILL_FAILED';
const UNFORESEEN_FAILURE_MESSAGE =
	'The run could not bill this subscription, on an error it did not foresee. The MCP server logged its reason.';

/** How far ahead of the current time an asOf is taken, for the clocks of the caller and the API to differ by. */
const AS_OF_CLOCK_SKEW_MS = 60 * 1000;

interface PageArgs extends ToolArgs {
	page?: number;
	limit?: number;
}

interface PlanListArgs extends PageArgs {
	isActive?: boolean;
	billingPeriod?: string;
	currency?: string;
	code?: string;
}

interface SubscriptionSearchArgs extends PageArgs {
	status?: string;
	planId?: string;
	customerId?: string;
}

interface BillingListArgs extends PageArgs {
	subscriptionId?: string;
	status?: string;
}

interface ListPage {
	items?: unknown[];
	total?: number;
}

/** One recurring line as the subscription route takes it, without a price: the route prices it from the catalogue. */
interface SubscriptionLineArgs {
	variantId: string;
	quantity?: string;
	position?: number;
}

interface CreateSubscriptionArgs extends ToolArgs {
	planId: string;
	customerId: string;
	items?: SubscriptionLineArgs[];
	quantity?: string;
	currency?: string;
	activate?: boolean;
	startTrial?: boolean;
	originOrderId?: string;
	paymentAccountHolderId?: string;
	paymentMethodTokenId?: string;
}

/** What the tools read of a plan. */
interface PlanRow {
	id: string;
	code?: string;
	name?: string;
	isActive?: boolean;
	billingPeriod?: string;
	billingInterval?: number;
	currency?: string;
	trialDays?: number | null;
	setupFee?: string | null;
	maxBillingCycles?: number | null;
	discountPercentage?: string | null;
	productId?: string | null;
	variantId?: string | null;
}

interface BillingRunArgs extends ToolArgs, WriteConventionArgs {
	asOf?: string;
}

/** What the billing run reads of a subscription. */
interface SubscriptionRow {
	id: string;
	planId: string;
	customerId: string;
	status: string;
	currency?: string;
	billingCycleCount?: number;
	nextBillingAt?: string | null;
	pausedUntil?: string | null;
	currentPeriodStart?: string | null;
	currentPeriodEnd?: string | null;
	paymentAccountHolderId?: string | null;
	paymentMethodTokenId?: string | null;
	metadata?: Record<string, unknown> | null;
}

/** Why a run bills nothing for a subscription it takes. */
type UnbilledOutcome = 'CANCELED' | 'EXPIRED' | 'FAILS' | 'NOTHING_DUE' | 'RETRY_LATER';

interface UnbilledSubscription {
	subscriptionId: string;
	customerId: string;
	outcome: UnbilledOutcome;
	reason: string;
}

/** The cycle a run bills for one subscription, as its preview shows it. */
interface BilledCycle {
	subscriptionId: string;
	customerId: string;
	planId: string;
	plan: string | null;
	status: string;
	amount: string;
	currency: string;
	/** Null for a period that starts at the run's own instant, which no read knows before the run. */
	periodStart: string | null;
	periodEnd: string | null;
	setupFee: string | null;
	carriedCredit: string | null;
	/** The cycle bills on the plan a scheduled change moves the subscription to. */
	scheduledPlanChange: boolean;
	/** The plan the cycle bills on instead when the run refuses that change on grounds no route shows. */
	ifChangeRefused: BillingPlanSummary | null;
}

interface BillingPlanSummary {
	planId: string;
	plan: string | null;
	setupFee: string | null;
}

/** The plan a cycle bills on, and the current plan when the run may still refuse a change to that one. */
interface BillingPlans {
	plan: PlanRow;
	ifChangeRefused: PlanRow | null;
}

interface RunOutcome {
	billed?: BilledCycle;
	unbilled?: UnbilledSubscription;
	warnings?: string[];
}

/** Reads a plan by id, each plan once per preview. */
type PlanReader = (planId: string) => Promise<PlanRow>;

/** What a run's selection reads: its instant, and the billing instants unpaid invoices hold per subscription. */
interface RunContext {
	asOf: number;
	held: Map<string, number[]>;
}

/** A row a list route answers, which a read in id order finds again by its id. */
interface IdentifiedRow {
	id: string;
}

/** What the billing run reads of a cycle invoiced and not paid yet. */
interface BillingRow {
	id: string;
	subscriptionId: string;
	periodStart: string;
	metadata?: Record<string, unknown> | null;
}

/** The next billing of a subscription, as `GET /subscriptions/:id/upcoming-billing` answers it. */
interface UpcomingBilling {
	subscriptionId: string;
	amount: string;
	currency: string;
	periodStart: string;
	periodEnd: string;
	nextBillingAt: string;
}

/** The next billing of a subscription, or why the route refused to price it. */
interface UpcomingRead {
	billing: UpcomingBilling | null;
	refusal: string | null;
}

/** One page of a list route of the caller's organization, filtered by `where`. */
async function readPage(
	path: string,
	where: Record<string, unknown>,
	{ page = 1, limit = DEFAULT_PAGE_SIZE }: PageArgs
) {
	const scope = validateOrganizationContext();
	const params = buildListQuery(scope, where, { page, limit });
	const answer = await apiClient.get<ListPage>(path, { params });
	return pageAnswerOf(answer, page, limit);
}

function listPlans(args: PlanListArgs) {
	const { isActive, billingPeriod, currency, code } = args;
	return readPage(PLANS_PATH, { isActive, billingPeriod, currency, code }, args);
}

function searchSubscriptions(args: SubscriptionSearchArgs) {
	const { status, planId, customerId } = args;
	return readPage(SUBSCRIPTIONS_PATH, { status, planId, customerId }, args);
}

function listBillings(args: BillingListArgs) {
	const { subscriptionId, status } = args;
	return readPage(BILLINGS_PATH, { subscriptionId, status }, args);
}

function statusOf(error: unknown): unknown {
	return (error as { response?: { status?: unknown } } | undefined)?.response?.status;
}

function isBadRequest(error: unknown): boolean {
	return statusOf(error) === BAD_REQUEST;
}

/** The route answers an empty body when the subscription will not bill again as it stands. */
function upcomingBillingOf(answer: unknown): UpcomingBilling | null {
	const previewed = typeof answer === 'object' && answer !== null;
	if (previewed) {
		return answer as UpcomingBilling;
	}
	return null;
}

/**
 * The next billing of a subscription. A subscription the route refuses to price (one without recurring lines) answers
 * the reason; any other failure is thrown.
 */
async function readUpcomingBilling(subscriptionId: string): Promise<UpcomingRead> {
	try {
		const answer = await apiClient.get<unknown>(`${SUBSCRIPTIONS_PATH}/${subscriptionId}/upcoming-billing`);
		return { billing: upcomingBillingOf(answer), refusal: null };
	} catch (error) {
		if (!isBadRequest(error)) {
			throw error;
		}
		return { billing: null, refusal: sanitizeErrorMessage(error) };
	}
}

async function readSubscription(subscriptionId: string) {
	const subscription = await apiClient.get(`${SUBSCRIPTIONS_PATH}/${subscriptionId}`);
	const upcoming = await readUpcomingBilling(subscriptionId);
	return { subscription, upcomingBilling: upcoming.billing, upcomingBillingRefusal: upcoming.refusal };
}

function readPlan(planId: string): Promise<PlanRow> {
	return apiClient.get<PlanRow>(`${PLANS_PATH}/${planId}`);
}

/** The trial a new subscription starts in: the plan's trial days when the call asks for a trial, else none. */
function trialDaysOf(plan: PlanRow, startTrial: boolean | undefined): number {
	if (startTrial !== true) {
		return 0;
	}
	const days = Math.trunc(Number(plan.trialDays ?? 0));
	return Math.max(0, days);
}

/** A subscription starts active only when the call activates it without a trial; otherwise it waits, pending. */
function createdStatusOf(activate: boolean | undefined, trialDays: number): string {
	const startsAtOnce = activate === true && trialDays === 0;
	if (startsAtOnce) {
		return 'ACTIVE';
	}
	return 'PENDING';
}

/** When a new subscription is first billed: after its trial, by the next billing run, or once it is activated. */
function firstBillingOf(status: string, trialDays: number): string {
	if (trialDays > 0) {
		return 'AFTER_TRIAL';
	}
	if (status === 'ACTIVE') {
		return 'NEXT_RUN';
	}
	return 'ON_ACTIVATION';
}

/**
 * The terms of the plan a new subscription bills on, all of them in the signed effects: a plan whose price terms or
 * delivered goods changed since the preview refuses its commit.
 */
function planSummaryOf(plan: PlanRow) {
	return {
		id: plan.id,
		code: plan.code ?? null,
		name: plan.name ?? null,
		billingPeriod: plan.billingPeriod ?? null,
		billingInterval: plan.billingInterval ?? null,
		currency: plan.currency ?? null,
		setupFee: plan.setupFee ?? null,
		discountPercentage: plan.discountPercentage ?? null,
		maxBillingCycles: plan.maxBillingCycles ?? null,
		productId: plan.productId ?? null,
		variantId: plan.variantId ?? null
	};
}

function createEffectsOf(plan: PlanRow, args: CreateSubscriptionArgs) {
	const trialDays = trialDaysOf(plan, args.startTrial);
	const status = createdStatusOf(args.activate, trialDays);
	const lines = args.items ?? [];
	return {
		subscription: {
			planId: args.planId,
			customerId: args.customerId,
			status,
			currency: args.currency ?? plan.currency ?? null,
			quantity: args.quantity ?? '1',
			trialDays,
			firstBilling: firstBillingOf(status, trialDays),
			lines,
			linesFromPlan: lines.length === 0,
			originOrderId: args.originOrderId ?? null,
			paymentAccountHolderId: args.paymentAccountHolderId ?? null,
			paymentMethodTokenId: args.paymentMethodTokenId ?? null
		},
		plan: planSummaryOf(plan)
	};
}

/** The currency the call states, when the plan is priced in another one: the route refuses it. */
function statesOtherCurrency(plan: PlanRow, currency: string | undefined): boolean {
	const bothStated = !!currency && !!plan.currency;
	return bothStated && currency !== plan.currency;
}

/** The refusals of the subscription route the preview can see on the plan, and what the route does otherwise. */
function createWarningsOf(plan: PlanRow, args: CreateSubscriptionArgs): string[] {
	const label = plan.code ?? plan.id;
	const warnings: string[] = [];
	if (plan.isActive === false) {
		warnings.push(`Plan ${label} is not active: the route will refuse a new subscription on it.`);
	}
	if (statesOtherCurrency(plan, args.currency)) {
		warnings.push(
			`Plan ${label} is priced in ${plan.currency} and the call states ${args.currency}: the route will refuse it.`
		);
	}
	const trialAskedWithout = args.startTrial === true && trialDaysOf(plan, args.startTrial) === 0;
	if (trialAskedWithout) {
		warnings.push(`Plan ${label} has no trial: the subscription starts without one.`);
	}
	if (args.originOrderId) {
		warnings.push('When a subscription already exists for this order, the route answers it and creates nothing.');
	}
	return warnings;
}

async function previewCreateSubscription(args: CreateSubscriptionArgs): Promise<WritePreview> {
	const plan = await readPlan(args.planId);
	const effects = createEffectsOf(plan, args);
	const warnings = createWarningsOf(plan, args);
	return { effects, warnings };
}

/** The body of `POST /subscriptions`: the fields of its DTO the call states. */
function createBodyOf(args: CreateSubscriptionArgs) {
	const { planId, customerId, items, quantity, currency, activate, startTrial } = args;
	const { originOrderId, paymentAccountHolderId, paymentMethodTokenId } = args;
	return {
		planId,
		customerId,
		items,
		quantity,
		currency,
		activate,
		startTrial,
		originOrderId,
		paymentAccountHolderId,
		paymentMethodTokenId
	};
}

function createSubscription(args: CreateSubscriptionArgs, { idempotencyKey }: WriteCommitContext) {
	if (idempotencyKey.length < SHORTEST_IDEMPOTENCY_KEY) {
		throw new Error(
			`The subscription route takes an idempotencyKey of at least ${SHORTEST_IDEMPOTENCY_KEY} characters. ` +
				'Nothing was written.'
		);
	}
	const body = createBodyOf(args);
	const headers = { 'Idempotency-Key': idempotencyKey };
	return apiClient.post(SUBSCRIPTIONS_PATH, body, { headers });
}

/** The query of one page of a list route of the caller's organization in id order, from a row offset. */
function pageByIdQuery(where: Record<string, unknown>, offset: number) {
	const scope = validateOrganizationContext();
	const query = buildListQuery(scope, where, { limit: LIST_PAGE_SIZE, order: { id: 'ASC' } });
	return { ...query, skip: offset };
}

/**
 * Whether a page starts with the rows the page before ended with, at the places they were read at. A row that left
 * the list or joined it before them since moves them: the rows read before would then keep a copy of a row no longer
 * in the list (a subscription cancelled meanwhile, taking a place in the pass it no longer takes) or miss one now in
 * it (a subscription activated meanwhile, which the run bills).
 */
function startsWithRowsRead(items: readonly IdentifiedRow[], readAgain: readonly IdentifiedRow[]): boolean {
	if (items.length < readAgain.length) {
		return false;
	}
	return readAgain.every((row, index) => items[index].id === row.id);
}

/**
 * The rows of a list route the filter keeps, in id order, page by page: each page starts with the last rows of the
 * page before, read again to show that no row left or joined the list before them meanwhile. Null when one did: the
 * rows read no longer hold the list as it is, so it is read again from the start.
 */
async function readByIdOnce<T extends IdentifiedRow>(
	path: string,
	where: Record<string, unknown>
): Promise<T[] | null> {
	const rows: T[] = [];
	for (let offset = 0; ; offset += LIST_PAGE_SIZE - LIST_PAGE_OVERLAP) {
		const params = pageByIdQuery(where, offset);
		const answer = await apiClient.get<{ items?: T[] }>(path, { params });
		const items = answer?.items ?? [];
		const readAgain = rows.slice(offset);
		if (!startsWithRowsRead(items, readAgain)) {
			return null;
		}
		rows.push(...items.slice(readAgain.length));
		if (items.length < LIST_PAGE_SIZE) {
			return rows;
		}
	}
}

/** Every row of a list route the filter keeps, read again from the start while rows leave or join it meanwhile. */
async function readAllById<T extends IdentifiedRow>(path: string, where: Record<string, unknown>): Promise<T[]> {
	for (let attempt = 1; attempt <= LIST_READ_ATTEMPTS; attempt += 1) {
		const rows = await readByIdOnce<T>(path, where);
		if (rows) {
			return rows;
		}
	}
	throw new Error(LIST_CHANGED_REFUSAL);
}

/** The subscriptions of the caller's organization in the statuses a run takes, every one, status by status. */
async function readRunCandidates(): Promise<SubscriptionRow[]> {
	const rows: SubscriptionRow[] = [];
	for (const status of RUN_STATUSES) {
		const read = await readAllById<SubscriptionRow>(SUBSCRIPTIONS_PATH, { status });
		rows.push(...read);
	}
	return rows;
}

/** The cycles of the caller's organization invoiced and not paid yet, every one. */
function readOpenInvoiceCycles(): Promise<BillingRow[]> {
	return readAllById<BillingRow>(BILLINGS_PATH, { status: OPEN_INVOICE_STATUS });
}

/** The billing instants each subscription's calendar waits at for an unpaid invoice to be paid. */
function heldInstantsOf(invoiced: BillingRow[]): Map<string, number[]> {
	const held = new Map<string, number[]>();
	for (const cycle of invoiced) {
		if (cycle.metadata?.[CALENDAR_DEFERRED] !== true) {
			continue;
		}
		const instants = held.get(cycle.subscriptionId) ?? [];
		instants.push(Date.parse(cycle.periodStart));
		held.set(cycle.subscriptionId, instants);
	}
	return held;
}

/**
 * A subscription the run leaves out: its cycle at its billing instant is invoiced, unpaid, and holds its calendar,
 * and no cancellation at the end of the period waits to be carried out.
 */
function isHeldByOpenInvoice(row: SubscriptionRow, held: Map<string, number[]>): boolean {
	if (!row.nextBillingAt) {
		return false;
	}
	if (row.metadata?.[CANCEL_AT_PERIOD_END] === true) {
		return false;
	}
	const instants = held.get(row.id) ?? [];
	return instants.includes(Date.parse(row.nextBillingAt));
}

/** A pending subscription is billed by a run only inside a trial: one nobody activated never is. */
function isTakenByRun(row: SubscriptionRow): boolean {
	if (row.status !== 'PENDING') {
		return true;
	}
	return !!row.metadata?.[TRIAL_ENDS_AT];
}

/** When a run takes a subscription: a paused one at the end of its pause, any other at its next billing. */
function dueInstantOf(row: SubscriptionRow): string | null {
	if (row.status === 'PAUSED') {
		return row.pausedUntil ?? null;
	}
	return row.nextBillingAt ?? null;
}

function isDueBy(row: SubscriptionRow, asOf: number): boolean {
	const due = dueInstantOf(row);
	if (!due) {
		return false;
	}
	return Date.parse(due) <= asOf;
}

/** The order a run bills in: the oldest billing instant first, else the oldest end of a pause. */
function runOrderOf(row: SubscriptionRow): number {
	const instant = row.nextBillingAt ?? row.pausedUntil ?? '';
	return Date.parse(instant);
}

function compareText(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

/** The order the run reads one status in: the oldest billing instant first, then by id. */
function byBillingInstant(left: SubscriptionRow, right: SubscriptionRow): number {
	const difference = Date.parse(left.nextBillingAt ?? '') - Date.parse(right.nextBillingAt ?? '');
	if (difference !== 0) {
		return difference;
	}
	return compareText(left.id, right.id);
}

/** The end of a pause; an indefinite pause after every dated one, where PostgreSQL sorts a null in ascending order. */
function pauseEndOf(row: SubscriptionRow): number {
	if (!row.pausedUntil) {
		return Number.POSITIVE_INFINITY;
	}
	return Date.parse(row.pausedUntil);
}

/**
 * The order the run reads paused subscriptions in: the oldest end of a pause first. The run orders by that instant
 * only, so the id breaks a tie here to keep the preview the same from one read to the next.
 */
function byPauseEnd(left: SubscriptionRow, right: SubscriptionRow): number {
	const leftEnd = pauseEndOf(left);
	const rightEnd = pauseEndOf(right);
	if (leftEnd === rightEnd) {
		return compareText(left.id, right.id);
	}
	if (leftEnd < rightEnd) {
		return -1;
	}
	return 1;
}

function sortedPausedOf(rows: SubscriptionRow[]): SubscriptionRow[] {
	const paused = rows.filter((row) => row.status === 'PAUSED');
	return paused.sort(byPauseEnd);
}

/**
 * The database answers paused subscriptions ending their pause at one instant in any order, so when such a tie of due
 * subscriptions straddles the cut of a pass, the run may take others of them than the preview: said, never hidden.
 */
function pausedTieWarningOf(rows: SubscriptionRow[], asOf: number): string | null {
	const paused = sortedPausedOf(rows);
	if (paused.length <= RUN_PASS_SIZE) {
		return null;
	}
	const lastTaken = pauseEndOf(paused[RUN_PASS_SIZE - 1]);
	const firstLeft = pauseEndOf(paused[RUN_PASS_SIZE]);
	const straddles = lastTaken === firstLeft && lastTaken <= asOf;
	if (!straddles) {
		return null;
	}
	const endsThen = (row: SubscriptionRow) => pauseEndOf(row) === lastTaken;
	const tied = paused.filter(endsThen).length;
	const shown = paused.slice(0, RUN_PASS_SIZE).filter(endsThen).length;
	const instant = new Date(lastTaken).toISOString();
	return (
		`${tied} paused subscriptions end their pause at ${instant}, across the cut of one pass: the run orders them ` +
		`by that instant only, so it may take others of them than the ${shown} this preview shows.`
	);
}

/**
 * The subscriptions of one status the run takes, as `dueOf` reads them: those whose billing instant has come, oldest
 * first, kept by `accept` and not held by an unpaid invoice, at most a pass of them.
 */
function dueOfStatus(rows: SubscriptionRow[], status: string, context: RunContext): SubscriptionRow[] {
	const due = rows.filter((row) => row.status === status && isDueBy(row, context.asOf));
	due.sort(byBillingInstant);
	const accepted = due.filter(isTakenByRun);
	const free = accepted.filter((row) => !isHeldByOpenInvoice(row, context.held));
	return free.slice(0, RUN_PASS_SIZE);
}

/** The paused subscriptions the run reads: a pass of them by the end of their pause, due or not. */
function pausedOf(rows: SubscriptionRow[]): SubscriptionRow[] {
	const paused = sortedPausedOf(rows);
	return paused.slice(0, RUN_PASS_SIZE);
}

/**
 * The subscriptions one run bills, selected as `findDue` selects them: per status a pass of them (the unpaid invoices
 * left out first), then those due by the run's instant, oldest first, at most a pass in all.
 */
function runSelectionOf(rows: SubscriptionRow[], context: RunContext): SubscriptionRow[] {
	const active = dueOfStatus(rows, 'ACTIVE', context);
	const paused = pausedOf(rows);
	const pending = dueOfStatus(rows, 'PENDING', context);
	const due = [...active, ...paused, ...pending].filter((row) => isDueBy(row, context.asOf));
	due.sort((left, right) => runOrderOf(left) - runOrderOf(right));
	return due.slice(0, RUN_PASS_SIZE);
}

/** Every subscription due by the run's instant that some run bills: paused ones, and the others no invoice holds. */
function isDueForAnyRun(row: SubscriptionRow, context: RunContext): boolean {
	if (!isTakenByRun(row)) {
		return false;
	}
	if (!isDueBy(row, context.asOf)) {
		return false;
	}
	const paused = row.status === 'PAUSED';
	return paused || !isHeldByOpenInvoice(row, context.held);
}

/** Reads each plan once, however many of the due subscriptions are on it. */
function planReader(): PlanReader {
	const plans = new Map<string, Promise<PlanRow>>();
	return (planId) => {
		const known = plans.get(planId);
		if (known) {
			return known;
		}
		const read = readPlan(planId);
		plans.set(planId, read);
		return read;
	};
}

/** The run cancels, and bills nothing, a subscription cancelled at the end of a period that is over by then. */
function endsBeforeRun(row: SubscriptionRow, asOf: number): boolean {
	if (row.metadata?.[CANCEL_AT_PERIOD_END] !== true) {
		return false;
	}
	if (!row.currentPeriodEnd) {
		return true;
	}
	return Date.parse(row.currentPeriodEnd) <= asOf;
}

function reachedCycleLimit(row: SubscriptionRow, plan: PlanRow): boolean {
	const limit = plan.maxBillingCycles;
	const limited = limit !== undefined && limit !== null;
	if (!limited) {
		return false;
	}
	return (row.billingCycleCount ?? 0) >= limit;
}

/** The plan's setup fee, which the order of a subscription's first cycle carries unless it was charged already. */
function setupFeeOf(row: SubscriptionRow, plan: PlanRow): string | null {
	const firstCycle = (row.billingCycleCount ?? 0) === 0;
	const hasFee = Number(plan.setupFee ?? 0) > 0;
	const owesFee = firstCycle && hasFee;
	if (!owesFee) {
		return null;
	}
	const charged = row.metadata?.[CHARGED_SETUP_FEES];
	const chargedAlready = Array.isArray(charged) && charged.includes(plan.id);
	if (chargedAlready) {
		return null;
	}
	return plan.setupFee ?? null;
}

/** The credit a plan change left on the subscription, which its next cycle takes off. */
function carriedCreditOf(row: SubscriptionRow): string | null {
	const pending = row.metadata?.[PENDING_CREDIT] as { amount?: unknown } | undefined;
	const amount = pending?.amount;
	if (typeof amount !== 'string') {
		return null;
	}
	if (Number(amount) === 0) {
		return null;
	}
	return amount;
}

/** The plan a change scheduled on the subscription moves it to once the period being billed opens, if any. */
function scheduledPlanIdOf(row: SubscriptionRow, periodStart: string): string | null {
	const change = row.metadata?.[SCHEDULED_PLAN_CHANGE] as { planId?: unknown; effectiveAt?: unknown } | undefined;
	const planId = change?.planId;
	if (typeof planId !== 'string') {
		return null;
	}
	const effectiveAt = change?.effectiveAt;
	const startsLater = typeof effectiveAt === 'string' && Date.parse(effectiveAt) > Date.parse(periodStart);
	if (startsLater) {
		return null;
	}
	return planId;
}

/** The run refuses a change to a plan closed to new subscriptions, priced in another currency, or at its cycle limit. */
function refusesPlanChange(row: SubscriptionRow, target: PlanRow): boolean {
	const closed = target.isActive === false;
	const otherCurrency = !!target.currency && target.currency !== row.currency;
	const atLimit = reachedCycleLimit(row, target);
	return closed || otherCurrency || atLimit;
}

/** The plan a scheduled change moves to; none when the API refuses it or no longer has it, which refuses the change. */
async function scheduledPlanOf(planId: string, planOf: PlanReader): Promise<PlanRow | null> {
	try {
		return await planOf(planId);
	} catch (error) {
		const status = statusOf(error);
		const refused = status === BAD_REQUEST || status === NOT_FOUND;
		if (!refused) {
			throw error;
		}
		return null;
	}
}

/**
 * The plan a cycle bills on: the run applies a change scheduled for the period before it prices the period and its
 * setup fee, so the plan the change moves to, unless the run refuses the change; else the subscription's own plan.
 * The run also refuses a change on what no route shows (the plan's product no longer sold, its lines not priced, the
 * change's record not verified), so a change that passes what the routes show keeps the current plan beside it.
 */
async function billingPlansOf(
	row: SubscriptionRow,
	plan: PlanRow,
	billing: UpcomingBilling,
	planOf: PlanReader
): Promise<BillingPlans> {
	const current = { plan, ifChangeRefused: null };
	const scheduledPlanId = scheduledPlanIdOf(row, billing.periodStart);
	if (!scheduledPlanId) {
		return current;
	}
	const target = await scheduledPlanOf(scheduledPlanId, planOf);
	if (!target) {
		return current;
	}
	if (refusesPlanChange(row, target)) {
		return current;
	}
	return { plan: target, ifChangeRefused: plan };
}

/** A plan a cycle may bill on, as the preview shows it: its id, its code and the setup fee it would carry. */
function billingPlanSummaryOf(row: SubscriptionRow, plan: PlanRow) {
	return { planId: plan.id, plan: plan.code ?? null, setupFee: setupFeeOf(row, plan) };
}

/**
 * A paused subscription whose paid period is over resumes onto a period that starts at the resume itself, the instant
 * the run is made at: the next billing route answers that period from the instant it is asked at, so two reads a moment
 * apart answer two periods, and neither is the run's. Any other period a resume bills starts at an instant the
 * subscription holds (its next billing, or the start or the end of its current period).
 */
function startsAtResume(row: SubscriptionRow, billing: UpcomingBilling): boolean {
	if (row.status !== 'PAUSED') {
		return false;
	}
	const start = Date.parse(billing.periodStart);
	const held = [row.nextBillingAt, row.currentPeriodStart, row.currentPeriodEnd];
	return !held.some((instant) => !!instant && Date.parse(instant) === start);
}

/** The period a cycle covers as the preview shows and signs it: unknown, both ends null, when it starts at the run. */
function shownPeriodOf(row: SubscriptionRow, billing: UpcomingBilling) {
	if (startsAtResume(row, billing)) {
		return { periodStart: null, periodEnd: null };
	}
	return { periodStart: billing.periodStart, periodEnd: billing.periodEnd };
}

/** The cycle a run bills, on the plan that bills it, and on the current plan should the run refuse the change. */
function billedCycleOf(row: SubscriptionRow, plans: BillingPlans, billing: UpcomingBilling): BilledCycle {
	const billingPlan = plans.plan;
	let ifChangeRefused: BillingPlanSummary | null = null;
	if (plans.ifChangeRefused) {
		ifChangeRefused = billingPlanSummaryOf(row, plans.ifChangeRefused);
	}
	return {
		subscriptionId: row.id,
		customerId: row.customerId,
		planId: billingPlan.id,
		plan: billingPlan.code ?? null,
		status: row.status,
		amount: billing.amount,
		currency: billing.currency,
		...shownPeriodOf(row, billing),
		setupFee: setupFeeOf(row, billingPlan),
		carriedCredit: carriedCreditOf(row),
		scheduledPlanChange: billingPlan.id !== row.planId,
		ifChangeRefused
	};
}

/** Says that a scheduled change the routes cannot confirm may leave the cycle on the current plan. */
function unconfirmedChangeWarningOf(row: SubscriptionRow, plans: BillingPlans): string | null {
	if (!plans.ifChangeRefused) {
		return null;
	}
	const target = plans.plan.code ?? plans.plan.id;
	const current = plans.ifChangeRefused.code ?? plans.ifChangeRefused.id;
	return (
		`Subscription ${row.id} moves to plan ${target} by a scheduled change that passes what the routes show, but ` +
		"the run also refuses it when the plan's product is no longer sold, its lines cannot be priced or the " +
		`change's record does not verify, and then bills plan ${current} as ifChangeRefused shows. The amount shown ` +
		"is the route's own either way."
	);
}

/** Says why a cycle shows no period: it starts when the run resumes the subscription. */
function resumePeriodWarningOf(row: SubscriptionRow, billing: UpcomingBilling): string | null {
	if (!startsAtResume(row, billing)) {
		return null;
	}
	return (
		`Subscription ${row.id} resumes from its pause after the period it paid for ended: its new period starts ` +
		'when the run resumes it, at the instant the run is made, so this preview shows no period for it. The ' +
		"amount shown is the route's."
	);
}

function unbilled(row: SubscriptionRow, outcome: UnbilledOutcome, reason: string): RunOutcome {
	return { unbilled: { subscriptionId: row.id, customerId: row.customerId, outcome, reason } };
}

/**
 * A charge of the period that failed waits for the dunning schedule's next attempt, which the next billing answers as
 * its billing instant. A paused subscription bills the period its resume puts it on at once, however late that period
 * starts, so for it only a retry waits: one the next billing answers apart from the start of the period, which a failed
 * opening charge keeps when the pause ends before its next attempt.
 */
function waitsForRetry(row: SubscriptionRow, billing: UpcomingBilling, asOf: number): boolean {
	const later = Date.parse(billing.nextBillingAt) > asOf;
	if (!later) {
		return false;
	}
	if (row.status !== 'PAUSED') {
		return true;
	}
	return Date.parse(billing.nextBillingAt) !== Date.parse(billing.periodStart);
}

/**
 * The run charges a cycle to the account holder or the payment method the subscription remembers, and fails one that
 * remembers neither before it raises an order (`resolvePayer`). Whether a remembered one can still be charged, no route
 * shows.
 */
function remembersPayer(row: SubscriptionRow): boolean {
	return !!row.paymentAccountHolderId || !!row.paymentMethodTokenId;
}

/** Why a run bills nothing for a subscription whose failed charge waits for its retry, the resume of a paused one said. */
function retryLaterReasonOf(row: SubscriptionRow, billing: UpcomingBilling): string {
	const retried = `failed charge of its period is retried at ${billing.nextBillingAt}: the run bills nothing before.`;
	if (row.status === 'PAUSED') {
		return `Its pause is over, so the run resumes it, but a ${retried}`;
	}
	return `A ${retried}`;
}

/** What the next billing of a due subscription tells of the run: the cycle it bills, or why it bills none. */
async function upcomingOutcomeOf(
	row: SubscriptionRow,
	plan: PlanRow,
	upcoming: UpcomingRead,
	asOf: number,
	planOf: PlanReader
): Promise<RunOutcome> {
	if (upcoming.refusal) {
		return unbilled(row, 'FAILS', `The run records a failed cycle: ${upcoming.refusal}`);
	}
	const billing = upcoming.billing;
	if (!billing) {
		return unbilled(row, 'NOTHING_DUE', 'Its period is already invoiced or paid: the run bills nothing.');
	}
	if (waitsForRetry(row, billing, asOf)) {
		return unbilled(row, 'RETRY_LATER', retryLaterReasonOf(row, billing));
	}
	if (!remembersPayer(row)) {
		return unbilled(row, 'FAILS', MISSING_PAYER_REASON);
	}
	const plans = await billingPlansOf(row, plan, billing, planOf);
	const billed = billedCycleOf(row, plans, billing);
	const warnings = [unconfirmedChangeWarningOf(row, plans), resumePeriodWarningOf(row, billing)];
	return { billed, warnings: warnings.filter((warning): warning is string => warning !== null) };
}

/** What a run does with one due subscription, read in the order the run decides it. */
async function runOutcomeOf(row: SubscriptionRow, asOf: number, planOf: PlanReader): Promise<RunOutcome> {
	if (endsBeforeRun(row, asOf)) {
		return unbilled(row, 'CANCELED', 'The run cancels it: it ends with the period it was cancelled at, now over.');
	}
	const plan = await planOf(row.planId);
	if (reachedCycleLimit(row, plan)) {
		return unbilled(row, 'EXPIRED', `The run expires it: its plan bills at most ${plan.maxBillingCycles} cycles.`);
	}
	const upcoming = await readUpcomingBilling(row.id);
	return upcomingOutcomeOf(row, plan, upcoming, asOf, planOf);
}

/** The instant a run treats as now: the one the call states, else the current time. */
function runInstantOf(args: BillingRunArgs, now: number): number {
	if (args.asOf) {
		return Date.parse(args.asOf);
	}
	return now;
}

/**
 * The next billing route decides as of the current time (a cancellation over, a retry due), so it answers for a run
 * as of now or later only: an earlier instant is refused rather than previewed as of the wrong time.
 */
function refusePastInstant(asOf: number, now: number): void {
	if (asOf < now) {
		throw new Error(PAST_INSTANT_REFUSAL);
	}
}

/**
 * The route takes `asOf` as its clock and bills at once every period due by then, so a later instant would charge
 * periods early: only the time the caller's and the API's clocks may differ by is taken ahead of now.
 */
function refuseFutureInstant(asOf: number, now: number): void {
	if (asOf > now + AS_OF_CLOCK_SKEW_MS) {
		throw new Error(FUTURE_INSTANT_REFUSAL);
	}
}

/** The instant of a run the next billings can price, refused before any read when they cannot. */
function refuseUnpricedInstant(args: BillingRunArgs, now: number): number {
	const asOf = runInstantOf(args, now);
	refusePastInstant(asOf, now);
	refuseFutureInstant(asOf, now);
	return asOf;
}

/** A run resumes a paused subscription at its own instant, which the next billing route prices as of now only. */
function refusePausedAfterNow(taken: SubscriptionRow[], asOf: number, now: number): void {
	if (asOf <= now) {
		return;
	}
	const paused = taken.filter((row) => row.status === 'PAUSED').length;
	if (paused === 0) {
		return;
	}
	let subject = `${paused} paused subscriptions are`;
	if (paused === 1) {
		subject = '1 paused subscription is';
	}
	throw new Error(
		`${subject} due by asOf, and a resumed period is priced as of now only. Omit asOf to preview and run ` +
			'them. Nothing was billed.'
	);
}

/** What one run would take: every subscription due by its instant, and those it bills, as the run selects them. */
interface RunSelection {
	asOf: number;
	due: SubscriptionRow[];
	taken: SubscriptionRow[];
	/** Why the run may take other paused subscriptions than these, when a tie straddles the cut of the pass. */
	pausedTieWarning: string | null;
}

/** The subscriptions a run as of the call's instant takes, refused where the next billings cannot price that run. */
async function selectRun(args: BillingRunArgs): Promise<RunSelection> {
	const now = Date.now();
	const asOf = refuseUnpricedInstant(args, now);
	const candidates = await readRunCandidates();
	const invoiced = await readOpenInvoiceCycles();
	const context: RunContext = { asOf, held: heldInstantsOf(invoiced) };
	const due = candidates.filter((row) => isDueForAnyRun(row, context));
	const taken = runSelectionOf(candidates, context);
	refusePausedAfterNow(taken, asOf, now);
	const pausedTieWarning = pausedTieWarningOf(candidates, asOf);
	return { asOf, due, taken, pausedTieWarning };
}

function runWarningsOf(selection: RunSelection, billed: number, cycleWarnings: string[]): string[] {
	const due = selection.due.length;
	const warnings: string[] = [];
	if (due > RUN_PASS_SIZE) {
		warnings.push(
			`${due} subscriptions are due: one run takes the ${RUN_PASS_SIZE} due first, a later run the rest.`
		);
	}
	if (selection.pausedTieWarning) {
		warnings.push(selection.pausedTieWarning);
	}
	if (billed > 0) {
		warnings.push(CHARGE_WARNING);
	}
	warnings.push(...cycleWarnings);
	warnings.push(RECOVERY_WARNING);
	return warnings;
}

/**
 * What a billing run would do, read from the routes only: the subscriptions due by the run's instant as the run
 * selects them, at most a pass of them, and for each the cycle it would bill or why it would bill none.
 */
async function previewBillingRun(args: BillingRunArgs): Promise<WritePreview> {
	const selection = await selectRun(args);
	const { asOf, due, taken } = selection;
	const planOf = planReader();
	const billed: BilledCycle[] = [];
	const notBilled: UnbilledSubscription[] = [];
	const cycleWarnings: string[] = [];
	for (const row of taken) {
		const outcome = await runOutcomeOf(row, asOf, planOf);
		if (outcome.billed) {
			billed.push(outcome.billed);
		}
		if (outcome.unbilled) {
			notBilled.push(outcome.unbilled);
		}
		cycleWarnings.push(...(outcome.warnings ?? []));
	}
	const effects = { asOf: args.asOf ?? null, due: due.length, billed, notBilled };
	const warnings = runWarningsOf(selection, billed.length, cycleWarnings);
	return { effects, warnings };
}

/** The body of `POST /subscriptions/billing-run`: the instant, when the call states one; the route's own pass size. */
function runBillingBodyOf(args: BillingRunArgs) {
	return { asOf: args.asOf };
}

/**
 * The route takes no selection and bills what is due when it runs, so a run is made only from its preview, and only
 * when, read again just before it is made, it is the run that preview showed: the same subscriptions, each with the
 * same period and amount. A subscription that falls due between this read and the route's own is still billed.
 */
async function refuseChangedSelection(args: BillingRunArgs): Promise<void> {
	refuseUnpricedInstant(args, Date.now());
	const token = args.previewToken;
	if (!token) {
		throw new Error(PREVIEW_TOKEN_REQUIRED);
	}
	const preview = await previewBillingRun(args);
	const refusal = previewTokenRefusal(token, BILLING_RUN_TOOL, args, preview.effects);
	if (refusal === 'mismatch') {
		throw new Error(SELECTION_CHANGED_REFUSAL);
	}
	if (refusal) {
		throw new Error(PREVIEW_UNUSABLE_REFUSAL);
	}
}

/** One subscription's outcome in the run's answer, as far as the tool reads it. */
interface RunResult {
	subscriptionId?: unknown;
	errorCode?: unknown;
	message?: unknown;
}

/**
 * One subscription's outcome as the commit answers it: as the route answered it, but for the message of a failure the
 * route did not foresee, which goes to the MCP server's log and is answered with a message of the tool's own.
 */
function shownResultOf(result: unknown): unknown {
	const outcome = result as RunResult | null;
	if (outcome?.errorCode !== UNFORESEEN_FAILURE_CODE) {
		return result;
	}
	logger.warn(
		`Billing run: subscription ${String(outcome.subscriptionId)} failed: ${sanitizeForLogging(outcome.message)}`
	);
	return { ...outcome, message: UNFORESEEN_FAILURE_MESSAGE };
}

/** The run's answer as the commit gives it: its counts and every outcome kept, an unforeseen error's text held back. */
function shownRunOf(answer: unknown): unknown {
	const results = (answer as { results?: unknown } | null)?.results;
	if (!Array.isArray(results)) {
		return answer;
	}
	return { ...(answer as object), results: results.map(shownResultOf) };
}

async function runBilling(args: BillingRunArgs) {
	await refuseChangedSelection(args);
	const body = runBillingBodyOf(args);
	const answer = await apiClient.post(BILLING_RUN_PATH, body);
	return shownRunOf(answer);
}

/** An input the subscription routes take as an exact decimal string. */
function exactDecimal(description: string) {
	return z.string().regex(EXACT_DECIMAL, 'An exact decimal, for example "2" or "19.99"').describe(description);
}

/** The inputs of a page of a list tool. */
const PAGE_SCHEMA = {
	page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
	limit: z.number().int().min(1).max(100).optional().describe('Rows per page (default 20, at most 100)')
};

function registerPlanListTool(server: McpServer): void {
	registerReadTool<PlanListArgs>(server, {
		name: 'subscription_plans_list',
		description:
			"The organization's subscription plans (code, name, billing period and interval, currency, trial days, " +
			'setup fee, discount, cycle limit, the product or variant they deliver), filtered by whether they are ' +
			'active, their billing period, currency or code, a page at a time. Reads GET /subscription-plans under ' +
			'SUBSCRIPTIONS_VIEW, where FEATURE_SUBSCRIPTION is on.',
		schema: {
			isActive: z
				.boolean()
				.optional()
				.describe('Only the plans open to new subscriptions (true) or closed (false)'),
			billingPeriod: z.enum(BILLING_PERIODS).optional().describe('One billing period, for example MONTHLY'),
			currency: z.string().length(3).optional().describe('One currency, ISO 4217, for example EUR'),
			code: z.string().min(1).max(64).optional().describe('The plan with this code, for example PRO-MONTHLY'),
			...PAGE_SCHEMA
		},
		metadata: { ...SUBSCRIPTIONS, permissions: ['SUBSCRIPTIONS_VIEW'], route: PLAN_LIST },
		read: (args) => explained('Could not list the subscription plans', () => listPlans(args))
	});
}

function registerSubscriptionSearchTool(server: McpServer): void {
	registerReadTool<SubscriptionSearchArgs>(server, {
		name: 'subscriptions_search',
		description:
			"The organization's subscriptions (plan, customer, status, quantity, currency, current period, next " +
			'billing, cycles billed, pause and cancellation), filtered by status, plan or customer, a page at a time. ' +
			'Reads GET /subscriptions under SUBSCRIPTIONS_VIEW, where FEATURE_SUBSCRIPTION is on.',
		schema: {
			status: z.enum(SUBSCRIPTION_STATUSES).optional().describe('One status, for example ACTIVE'),
			planId: z
				.string()
				.uuid()
				.optional()
				.describe('One plan, for example an id subscription_plans_list answers'),
			customerId: z.string().uuid().optional().describe('One customer (organization contact)'),
			...PAGE_SCHEMA
		},
		metadata: { ...SUBSCRIPTIONS, permissions: ['SUBSCRIPTIONS_VIEW'], route: SUBSCRIPTION_LIST },
		read: (args) => explained('Could not search the subscriptions', () => searchSubscriptions(args))
	});
}

function registerSubscriptionGetTool(server: McpServer): void {
	registerReadTool<{ subscriptionId: string }>(server, {
		name: 'subscriptions_get',
		description:
			'One subscription with its recurring lines and its billing cycles, newest period first, and its next ' +
			'billing as the next cycle would bill it (amount, currency, period and when it is due), or null when it ' +
			'will not bill again as it stands. A subscription whose next billing cannot be priced, such as one ' +
			'without recurring lines, answers the reason in upcomingBillingRefusal. Reads GET /subscriptions/:id and ' +
			'GET /subscriptions/:id/upcoming-billing under SUBSCRIPTIONS_VIEW, where FEATURE_SUBSCRIPTION is on; ' +
			'nothing is billed.',
		schema: {
			subscriptionId: z
				.string()
				.uuid()
				.describe('The subscription, for example an id subscriptions_search answers')
		},
		metadata: {
			...SUBSCRIPTIONS,
			permissions: ['SUBSCRIPTIONS_VIEW'],
			route: SUBSCRIPTION,
			reads: [UPCOMING_BILLING]
		},
		read: ({ subscriptionId }) =>
			explained('Could not read the subscription', () => readSubscription(subscriptionId))
	});
}

function registerBillingListTool(server: McpServer): void {
	registerReadTool<BillingListArgs>(server, {
		name: 'subscription_billings_list',
		description:
			"The billing cycles of the organization's subscriptions (period, amount, currency, status, the order it " +
			'raised, attempts and the next retry of a failed charge), filtered by subscription or status, a page at a ' +
			'time. Reads GET /subscription-billings under SUBSCRIPTIONS_VIEW, where FEATURE_SUBSCRIPTION is on.',
		schema: {
			subscriptionId: z.string().uuid().optional().describe('The cycles of one subscription'),
			status: z.enum(BILLING_STATUSES).optional().describe('One status, for example FAILED'),
			...PAGE_SCHEMA
		},
		metadata: { ...SUBSCRIPTIONS, permissions: ['SUBSCRIPTIONS_VIEW'], route: BILLING_LIST },
		read: (args) => explained('Could not list the billing cycles', () => listBillings(args))
	});
}

/**
 * The inputs of one recurring line: the fields of the subscription route's line DTO but its price. Every cycle bills a
 * line's price to the stored payment method, so the tool takes none: the route prices each line from the catalogue.
 */
const SUBSCRIPTION_LINE = {
	variantId: z.string().uuid().describe('The product variant the line bills, priced from the catalogue'),
	quantity: exactDecimal('The quantity of the line, for example "2"; 1 when omitted').optional(),
	position: z.number().int().min(0).optional().describe('The place of the line among the lines, from 0')
};

function registerCreateSubscriptionTool(server: McpServer): void {
	registerWriteTool<CreateSubscriptionArgs>(server, {
		name: 'subscriptions_create',
		description:
			'Puts a customer on a subscription plan: the subscription, its recurring lines (those named, else the ' +
			"plan's product) and the row of its first cycle. It takes no price: the route prices each line from the " +
			"catalogue, as an order would be (the customer's price list where one applies), and refuses a line it " +
			'cannot price. It charges nothing: an activated subscription without a ' +
			'trial is billed by the next billing run, one in a trial after its trial ends, a pending one once it is ' +
			'activated. The preview reads the plan and shows the subscription to be created, with a warning where the ' +
			'route would refuse it (plan not active, other currency). Calls POST /subscriptions under ' +
			'SUBSCRIPTIONS_CREATE with the idempotencyKey (at least 8 characters) as its Idempotency-Key, its preview ' +
			'GET /subscription-plans/:id under SUBSCRIPTIONS_VIEW, where FEATURE_SUBSCRIPTION is on.',
		schema: {
			planId: z.string().uuid().describe('The plan, for example an id subscription_plans_list answers'),
			customerId: z.string().uuid().describe('The customer (organization contact) the subscription belongs to'),
			items: z
				.array(z.object(SUBSCRIPTION_LINE))
				.min(1)
				.optional()
				.describe(
					"The recurring lines, each priced from the catalogue; the plan's product or variant when omitted"
				),
			quantity: exactDecimal(
				'How many of the plan the customer takes, for example "3"; 1 when omitted'
			).optional(),
			currency: z
				.string()
				.length(3)
				.optional()
				.describe("The currency, ISO 4217, for example EUR; the plan's when omitted, and refused when another"),
			activate: z
				.boolean()
				.optional()
				.describe('true: start it now, its first period due at once; pending until activated when omitted'),
			startTrial: z
				.boolean()
				.optional()
				.describe("true: start it in the plan's trial, billed when the trial ends"),
			originOrderId: z
				.string()
				.uuid()
				.optional()
				.describe('The order that sold it: a subscription already made for this order is answered instead'),
			paymentAccountHolderId: z.string().uuid().optional().describe('The account holder that pays the cycles'),
			paymentMethodTokenId: z
				.string()
				.uuid()
				.optional()
				.describe('The stored payment method the cycles are charged to')
		},
		metadata: {
			...SUBSCRIPTIONS,
			permissions: ['SUBSCRIPTIONS_CREATE', 'SUBSCRIPTIONS_VIEW'],
			route: CREATE_SUBSCRIPTION,
			reads: [PLAN],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.write,
		preview: (args) => explained('Could not preview the subscription', () => previewCreateSubscription(args)),
		commit: (args, context) =>
			explained('Could not create the subscription', () => createSubscription(args, context))
	});
}

function registerBillingRunTool(server: McpServer): void {
	registerWriteTool<BillingRunArgs>(server, {
		name: BILLING_RUN_TOOL,
		description:
			"Runs a billing pass over the organization's subscriptions due by asOf (now when omitted), oldest first and " +
			`at most ${RUN_PASS_SIZE} per run: each active subscription whose billing instant has come, each paused one ` +
			'whose pause ran out (resumed first) and each one whose trial ended is billed for its next period, unless an ' +
			'unpaid invoice holds it. Billing a cycle raises its order and charges the payment method remembered for the ' +
			'subscription; one that remembers none fails its cycle instead, and the preview shows so. One cancelled ' +
			'at the end of a period that is over is cancelled instead, and ' +
			'one at the cycle limit of its plan expired. The preview reads the due subscriptions, the unpaid invoices, ' +
			'the plans and the next billings, and shows per subscription the cycle the run would bill (its plan, after ' +
			'a change scheduled for the period, with the current plan beside it where the routes cannot confirm the ' +
			'change, amount, period, setup fee, carried credit) or why it would bill none; a paused subscription whose ' +
			'paid period is over resumes onto a period starting at the run itself, shown as no period (null); ' +
			'it bills nothing. The run is made as of now: an asOf already past is refused, since the next billings are ' +
			'read as of now, and so is one more than a minute ahead, which would bill periods before they are due, or ' +
			'one ahead at all that takes a paused subscription. A commit needs the previewToken of its preview, and reads ' +
			'the run again just before it is made: it is refused when the subscriptions, periods or amounts changed. A ' +
			'subscription falling due between that read and the run itself is still billed. Calls POST ' +
			'/subscriptions/billing-run under SUBSCRIPTIONS_BILL, which takes no idempotency key (each period is billed ' +
			'once, however many runs), its preview GET /subscriptions, GET /subscription-billings, ' +
			'GET /subscription-plans/:id and GET /subscriptions/:id/upcoming-billing under SUBSCRIPTIONS_VIEW, where ' +
			'FEATURE_SUBSCRIPTION is on.',
		schema: {
			asOf: z
				.string()
				.datetime({ offset: true })
				.optional()
				.describe(
					'The instant the run treats as now: the current time, or at most a minute after it for the clocks ' +
						'to differ by, for example 2026-12-01T00:00:00Z; now when omitted'
				)
		},
		metadata: {
			...SUBSCRIPTIONS,
			permissions: ['SUBSCRIPTIONS_BILL', 'SUBSCRIPTIONS_VIEW'],
			route: BILLING_RUN,
			reads: [SUBSCRIPTION_LIST, BILLING_LIST, PLAN, UPCOMING_BILLING],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) => explained('Could not preview the billing run', () => previewBillingRun(args)),
		commit: (args) => explained('Could not run the billing', () => runBilling(args))
	});
}

/**
 * The subscription tools, over the subscription routes: each call runs as the signed-in user, in the organization
 * the user is signed in to, under the route's own permission and feature code. The writing tools answer a preview
 * unless called with `preview: false`.
 */
export function registerSubscriptionTools(server: McpServer): void {
	registerPlanListTool(server);
	registerSubscriptionSearchTool(server);
	registerSubscriptionGetTool(server);
	registerBillingListTool(server);
	registerCreateSubscriptionTool(server);
	registerBillingRunTool(server);
}
