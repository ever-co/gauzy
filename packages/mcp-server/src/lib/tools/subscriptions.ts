import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained, sanitizeErrorMessage, sanitizeForLogging } from '../common/error-utils';
import {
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
const BILLING_RUN_PREVIEW_PATH = '/api/subscriptions/billing-run/preview';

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
const BILLING_RUN_PREVIEW: McpToolRoute = { method: 'POST', path: '/api/subscriptions/billing-run/preview' };

const DEFAULT_PAGE_SIZE = 20;

const BILLING_PERIODS = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
const SUBSCRIPTION_STATUSES = ['PENDING', 'ACTIVE', 'PAUSED', 'CANCELED', 'EXPIRED', 'FAILED'] as const;
const BILLING_STATUSES = ['PENDING', 'INVOICED', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'] as const;

/** The status the API answers a request it refuses as invalid with, such as a subscription without lines to price. */
const BAD_REQUEST = 400;

/** The status an API answers a path none of its routes serves with, and a route of a feature that is off. */
const NOT_FOUND = 404;

/** A decimal the subscription quantity and price columns (`numeric(20,6)`) hold exactly, without sign or exponent. */
const EXACT_DECIMAL = /^\d{1,14}(?:\.\d{1,6})?$/;

/** A route that honours an `Idempotency-Key` refuses one shorter than this. */
const SHORTEST_IDEMPOTENCY_KEY = 8;

/** How many subscriptions one billing run names at most: the route's own ceiling. */
const MOST_NAMED_SUBSCRIPTIONS = 200;

/** A code as the billing run route states one, such as `SUBSCRIPTION_PAYMENT_METHOD_MISSING`. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{2,99}$/;

/**
 * The code the billing run route gives a cycle that threw an error naming no code of its own: one it did not foresee,
 * whose raw text (a database or driver error, say) it puts in its answer as it is.
 */
const UNFORESEEN_FAILURE_CODE = 'SUBSCRIPTION_BILL_FAILED';

/** What the tool answers in place of the route's text of a cycle that failed: the text never reaches the caller. */
const RUN_FAILURE_SENTENCES = {
	unforeseen:
		'The run could not bill this subscription, on an error the route did not foresee. Its text is left out of this ' +
		"answer and of the MCP server's log; the run's operation keeps it.",
	coded: "The run could not bill this subscription; errorCode says why. The route's own text is left out of this answer."
};
const PREVIEW_FAILURE_SENTENCES = {
	unforeseen:
		'The cycle of this subscription could not be read, on an error the route did not foresee. Its text is left out ' +
		"of this answer and of the MCP server's log.",
	coded: "The run would fail this cycle; reason says why. The route's own text is left out of this answer."
};
/** A subscription id as the route states it, the only form of it the log takes. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECTION_REQUIRED =
	'A run names the subscriptions it bills: pass subscriptionIds, for example those the lines of a preview list ' +
	`(at most ${MOST_NAMED_SUBSCRIPTIONS}). The tool never sends the route's unrecorded pass over every due ` +
	'subscription. Nothing was billed.';
const RUN_KEY_TOO_SHORT =
	`The billing run route takes an idempotencyKey of at least ${SHORTEST_IDEMPOTENCY_KEY} characters, spaces at ` +
	'either end not counted. Nothing was billed.';
const TOKEN_NEEDS_INSTANT =
	'A previewToken commits only a run previewed and committed as of the same stated asOf: a preview as of now shows ' +
	'another instant at every call. Preview with asOf (for example the asOf a preview answered), then commit with the ' +
	'same arguments, or commit without the previewToken. Nothing was billed.';
/**
 * What a run refused for its previewToken advises. The token guards a run's first attempt: once that run billed, the
 * preview read again shows its cycles no longer due, so the same call with the token is refused after a lost answer.
 * The same key without the token reaches the route, which answers the run it recorded under that key. No read-only
 * lookup of that run is made first: the operations list needs OPERATIONS_VIEW, which SUBSCRIPTIONS_BILL does not
 * imply, and reads the whole tenant, while the route records a run under the organization the user last signed in to.
 */
const STALE_TOKEN_ADVICE =
	'If an earlier call with this idempotencyKey may have reached the API (its answer was lost or timed out), its run ' +
	'may be what changed the preview: repeat the call with the same idempotencyKey and no previewToken. The route ' +
	'answers with the run it recorded if there is one, and otherwise runs the named subscriptionIds. If no earlier ' +
	'call with this key can have reached the API, preview again and show the new preview to the person.';
const NOT_A_PREVIEW =
	"The billing run's preview route (POST /subscriptions/billing-run/preview) answered something that is no preview, " +
	'so the tool shows nothing of it and sends no run. That route only previews; if cycles may have been billed all ' +
	'the same, read them (subscription_billings_list) before calling again.';
/**
 * What an API without the route that only previews is told. Its `404` is also what the route answers a tenant whose
 * `FEATURE_SUBSCRIPTION` is off, so the sentence names both.
 */
const PREVIEW_ROUTE_MISSING =
	'This API does not serve the route that only previews a billing run (POST /subscriptions/billing-run/preview): it ' +
	'is older than that route, or FEATURE_SUBSCRIPTION is off. The tool asks no other route for a preview, since an ' +
	'API that old can ignore the preview field of POST /subscriptions/billing-run and bill instead. Nothing was billed.';
const CHARGE_NOT_ASKED =
	'The preview lists a subscription that remembers no payment method, or whose payer may not be charged, as a FAIL ' +
	'line (for example SUBSCRIPTION_PAYMENT_METHOD_MISSING). It does not ask the payment provider: a charge the ' +
	'provider declines fails its cycle when the run makes it.';
const FAILING_LINES =
	'A line with decision FAIL is not billed: a run that names its subscription bills nothing for it and, for a ' +
	'payment failure (no payment method, a payer that may not be charged), records the failed attempt, moves the ' +
	"subscription's dunning schedule on and still settles a plan change scheduled for the period (the line's " +
	'planChange). Leave it out of subscriptionIds unless that is wanted.';

/**
 * The instant the capability check asks the preview route at: one no subscription is due by, so the check lists
 * nothing to bill.
 */
const RUN_PREVIEW_CHECK_INSTANT = '1970-01-01T00:00:00.000Z';
const PREVIEW_ROUTE_UNCONFIRMED =
	'This API did not confirm the route that only previews a billing run (POST /subscriptions/billing-run/preview), so ' +
	'the tool sends it no run: an API without that route can be one from before a run took a list of subscriptions, ' +
	'which bills only the first of them, outside a recorded run. The check reads the same when the API cannot be ' +
	'reached or refuses the caller; the MCP server logged its reason. Nothing was billed.';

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

/** Which subscriptions a billing run takes, and the instant it bills at: the selection of the route's DTO. */
interface BillingRunArgs extends ToolArgs {
	asOf?: string;
	subscriptionIds?: string[];
	planId?: string;
	customerId?: string;
}

/** A call of the billing run tool, with the arguments the write conventions add. */
type BillingRunCall = BillingRunArgs & WriteConventionArgs;

/** One subscription in the route's preview of a run, or in its answer, as far as the tool reads it. */
interface RunEntry {
	subscriptionId?: unknown;
	decision?: unknown;
	reason?: unknown;
	errorCode?: unknown;
	message?: unknown;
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
 * The terms of the plan a new subscription bills on, all of them in the signed effects: a plan whose price terms,
 * delivered goods or availability changed since the preview refuses its commit, so a preview that warned the route
 * would refuse an inactive plan never commits once the plan was activated.
 */
function planSummaryOf(plan: PlanRow) {
	return {
		id: plan.id,
		code: plan.code ?? null,
		name: plan.name ?? null,
		isActive: plan.isActive ?? null,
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
	const namesNoLine = (args.items ?? []).length === 0 && !plan.productId && !plan.variantId;
	if (namesNoLine) {
		warnings.push(
			`Plan ${label} names no product or variant and the call names no items: the route will refuse it ` +
				'(SUBSCRIPTION_ITEMS_REQUIRED). Name the items to bill.'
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

/**
 * The selection of `POST /subscriptions/billing-run`, which its preview route takes as well: the fields of its DTO the
 * call states, and, when it names subscriptions, the first of them again as `subscriptionId`. The route with the list
 * counts each named subscription
 * once, so the selection, the run's mode and what its operation records are the same; a route from before the list
 * drops `subscriptionIds` and then bills that one subscription, which the caller named, instead of every due one. A
 * call that names none sends no `subscriptionId`. Never `limit`, which a recorded run does not need, and never `async`,
 * which answers before the run ends.
 */
function runSelectionOf({ asOf, subscriptionIds, planId, customerId }: BillingRunArgs) {
	const subscriptionId = subscriptionIds?.length ? subscriptionIds[0] : undefined;
	return { asOf, subscriptionId, subscriptionIds, planId, customerId };
}

/** A code the route states, or the unforeseen failure's when what it states is not a code. */
function failureCodeOf(code: unknown): string {
	if (typeof code === 'string' && ERROR_CODE.test(code)) {
		return code;
	}
	return UNFORESEEN_FAILURE_CODE;
}

/**
 * One failed subscription as the tool answers it: the answer gets the code and a sentence of the tool's own, whatever
 * the route's text holds (a driver error, a payment provider's reason). That text reaches neither the answer nor the
 * MCP server's log, since it can hold a password or a payer's address that no sanitizing pattern knows: the log gets
 * the subscription id when it is a uuid, the code as the answer gives it and the length of the text withheld.
 */
function withheldFailureOf(
	entry: RunEntry,
	codeField: 'errorCode' | 'reason',
	sentences: { unforeseen: string; coded: string }
): RunEntry {
	const code = failureCodeOf(entry[codeField]);
	const subscriptionId =
		typeof entry.subscriptionId === 'string' && UUID.test(entry.subscriptionId)
			? entry.subscriptionId
			: 'not named';
	const statedCode = code === entry[codeField] ? '' : ' (the route stated no code)';
	const withheld = typeof entry.message === 'string' ? entry.message.length : 0;
	logger.warn(
		`${BILLING_RUN_TOOL}: subscription ${subscriptionId} failed with ${code}${statedCode}; its text ` +
			`(${withheld} characters) is withheld from this log and from the answer`
	);
	const unforeseen = code === UNFORESEEN_FAILURE_CODE;
	return { ...entry, [codeField]: code, message: unforeseen ? sentences.unforeseen : sentences.coded };
}

function hasCode(value: unknown): boolean {
	return value !== undefined && value !== null && value !== '';
}

/** A line of the route's preview as the tool shows it: a line the run would fail has its text withheld. */
function shownLineOf(line: unknown): unknown {
	const entry = line as RunEntry | null;
	if (entry?.decision !== 'FAIL') {
		return line;
	}
	return withheldFailureOf(entry, 'reason', PREVIEW_FAILURE_SENTENCES);
}

/** A subscription's outcome in a run's answer as the tool shows it: one that failed has its text withheld. */
function shownResultOf(result: unknown): unknown {
	const entry = result as RunEntry | null;
	if (!hasCode(entry?.errorCode)) {
		return result;
	}
	return withheldFailureOf(entry as RunEntry, 'errorCode', RUN_FAILURE_SENTENCES);
}

/** The route's answer with each listed entry as the tool shows it. */
function withShownEntries(answer: unknown, field: 'lines' | 'results', shown: (entry: unknown) => unknown): unknown {
	const entries = (answer as Record<string, unknown> | null)?.[field];
	if (!Array.isArray(entries)) {
		return answer;
	}
	return { ...(answer as object), [field]: entries.map(shown) };
}

/** Whether the preview route answered a preview: the tool shows nothing else as one. */
function isRunPreview(answer: unknown): boolean {
	const preview = answer as { preview?: unknown; lines?: unknown } | null;
	return preview?.preview === true && Array.isArray(preview.lines);
}

function hasLineOf(answer: unknown, decision: string): boolean {
	const lines = (answer as { lines: RunEntry[] }).lines;
	return lines.some((line) => line?.decision === decision);
}

/** What the route's preview leaves for the caller to know before a run. */
function runWarningsOf(args: BillingRunArgs, answer: unknown): string[] {
	const warnings: string[] = [];
	if (!args.asOf) {
		const asOf = String((answer as { asOf?: unknown }).asOf);
		warnings.push(
			`Previewed as of ${asOf}. A run as of a later instant bills what is due then, and a resumed subscription's ` +
				`period starts at the run's own instant: run with asOf ${asOf} and the subscriptionIds of these lines ` +
				'to bill what this preview shows.'
		);
	}
	if (hasLineOf(answer, 'BILL')) {
		warnings.push(CHARGE_NOT_ASKED);
	}
	if (hasLineOf(answer, 'FAIL')) {
		warnings.push(FAILING_LINES);
	}
	return warnings;
}

/**
 * Refuses a commit the tool would not send: one naming no subscriptions (the route would run its unrecorded pass over
 * every due one), one whose key the route would not record, and one whose token cannot match.
 *
 * @returns The key the route receives: the caller's, trimmed as the route trims it.
 */
function refuseUnfitRun(args: BillingRunCall, idempotencyKey: string): string {
	if (!args.subscriptionIds?.length) {
		throw new Error(SELECTION_REQUIRED);
	}
	const key = idempotencyKey.trim();
	if (key.length < SHORTEST_IDEMPOTENCY_KEY) {
		throw new Error(RUN_KEY_TOO_SHORT);
	}
	if (args.previewToken && !args.asOf) {
		throw new Error(TOKEN_NEEDS_INSTANT);
	}
	return key;
}

/**
 * The capability check before a run: a preview of one subscription no organization has (a new random id), as of 1970,
 * with no key, sent to the route that only previews. An API with that route answers it `200` with `preview: true` and
 * writes nothing. An API without it has no route for the path and answers `404`, whatever its version: none of the
 * routes it serves under `/subscriptions` takes a `POST` to `billing-run/preview`, so the check bills nothing anywhere.
 */
function previewRouteCheckBody() {
	return { subscriptionId: randomUUID(), asOf: RUN_PREVIEW_CHECK_INSTANT, preview: true };
}

/**
 * Refuses, before every run is sent, an API that does not confirm its preview-only route: only a `200` whose body says
 * `preview: true` confirms it. Any other status, any other body or no answer refuses, and no run is sent. An API with
 * that route takes the list of subscriptions a run names and records the run as an operation; one from before the list
 * drops it and bills the first named subscription alone, outside a recorded run. No answer is remembered, a
 * confirmation included: an API can be rolled back under a running MCP server.
 */
async function refuseApiWithoutPreviewRoute(): Promise<void> {
	let answer: unknown;
	try {
		answer = await apiClient.post<unknown>(BILLING_RUN_PREVIEW_PATH, previewRouteCheckBody(), {
			validateStatus: (status) => status === 200
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : error;
		logger.warn(`${BILLING_RUN_TOOL}: the check of the preview route failed: ${sanitizeForLogging(reason)}`);
		throw new Error(PREVIEW_ROUTE_UNCONFIRMED);
	}
	if ((answer as { preview?: unknown } | null)?.preview !== true) {
		logger.warn(`${BILLING_RUN_TOOL}: the check of the preview route was answered without preview: true`);
		throw new Error(PREVIEW_ROUTE_UNCONFIRMED);
	}
}

/**
 * One `POST` to the route that only previews. An API from before that route answers `404`, as it answers any path it
 * has no route for, and bills nothing: the tool says so instead of passing the bare status on. Every other refusal
 * (the instant is later than now, the caller may not bill) is the route's own and is thrown as it is.
 */
async function readRunPreview(body: Record<string, unknown>): Promise<unknown> {
	try {
		return await apiClient.post<unknown>(BILLING_RUN_PREVIEW_PATH, body);
	} catch (error) {
		if (statusOf(error) === NOT_FOUND) {
			throw new Error(PREVIEW_ROUTE_MISSING);
		}
		throw error;
	}
}

/**
 * The preview of the run, read from the route that only previews: it answers what the run would do and can bill
 * nothing, on this API or on an older one, which has no such route. The body still carries `preview: true`, which the
 * route takes, so the request reads as a preview wherever it is logged. A commit checking its token reads the preview
 * again through here, so it refuses an unfit commit first, before anything is sent.
 */
async function previewBillingRun(args: BillingRunCall): Promise<WritePreview> {
	if (args.preview === false) {
		refuseUnfitRun(args, args.idempotencyKey ?? '');
	}
	const answer = await readRunPreview({ ...runSelectionOf(args), preview: true });
	if (!isRunPreview(answer)) {
		throw new Error(NOT_A_PREVIEW);
	}
	return { effects: withShownEntries(answer, 'lines', shownLineOf), warnings: runWarningsOf(args, answer) };
}

/**
 * The run, recorded by the route as an operation under the caller's key: the selection always names its subscriptions,
 * which is what makes the route record it rather than run its unrecorded pass. It is sent only right after the API
 * confirmed its preview-only route, so not to an API that would drop the list; a route from before the list that
 * answers it anyway (an API changed between the check and the run) bills only the first named subscription.
 */
async function runBilling(args: BillingRunCall, { idempotencyKey }: WriteCommitContext): Promise<unknown> {
	const key = refuseUnfitRun(args, idempotencyKey);
	await refuseApiWithoutPreviewRoute();
	const headers = { 'Idempotency-Key': key };
	const answer = await apiClient.post<unknown>(BILLING_RUN_PATH, runSelectionOf(args), { headers });
	return withShownEntries(answer, 'results', shownResultOf);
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
	registerWriteTool<BillingRunCall>(server, {
		name: BILLING_RUN_TOOL,
		description:
			'Bills the due cycles of subscriptions of the organization the user is signed in to. Without preview: false ' +
			"it answers the route's own preview and bills nothing: per subscription what the run would do (BILL with " +
			'plan, amount, currency and period; CANCEL, EXPIRE, HOLD, SKIP, REFUSE or FAIL with a reason), the totals ' +
			'per currency and the asOf it was read at, for the due subscriptions (at most 200, oldest first) narrowed ' +
			'by planId and customerId, or for exactly the subscriptionIds named. Show that preview to the person and ' +
			'wait for their agreement before calling with preview: false. A real run bills exactly the subscriptionIds ' +
			"it names (at most 200, for example those of the preview's lines), and is refused without them, so it never " +
			'bills a subscription nobody was shown; pass the asOf the preview answered to bill what it showed (now when ' +
			'omitted). Each cycle it bills raises its order and charges the payment method the subscription remembers. ' +
			'The route records the run as an operation, one live run per organization (refused with 409 while another ' +
			'runs), under the idempotencyKey, which is required and passed on as its Idempotency-Key (at least 8 ' +
			'characters): called again after a timeout or a lost answer, the same key answers the run it started ' +
			'instead of starting another, so keep it for the retries of one run and take a new one for the next run. ' +
			"The answer gives the run's counts, each subscription's outcome and refusal, and its operationId; the text " +
			'of a failed cycle is replaced by its code and a sentence of the tool. A previewToken guards the first ' +
			'attempt of a run: it commits only while a preview with the same arguments, asOf stated, still shows the ' +
			'same, and a run that billed changes it, so retry a run whose answer was lost with the same ' +
			'idempotencyKey and no previewToken. The preview is read from a route that only previews (POST ' +
			'/subscriptions/billing-run/preview): an API older than that route has no route for it and answers 404, so ' +
			'the tool refuses and nothing is billed on any version. Before every run the tool also checks that route ' +
			'(a preview of a made-up subscription as of 1970) and never remembers the answer, since an API can be ' +
			'rolled back under a running MCP server; unless it answers a preview, the tool sends no run. The preview ' +
			'lists a subscription without a payment method, or whose payer may not be charged, as a FAIL line with ' +
			'the code the run would record; it does not ask the payment provider, so a cycle it lists to bill can ' +
			'still be declined when run. Calls POST /subscriptions/billing-run, its preview POST ' +
			'/subscriptions/billing-run/preview, under SUBSCRIPTIONS_BILL, where FEATURE_SUBSCRIPTION is on.',
		schema: {
			asOf: z
				.string()
				.datetime({ offset: true })
				.optional()
				.describe(
					'The instant the run bills at, not later than now, for example the asOf a preview answered; now ' +
						'when omitted'
				),
			subscriptionIds: z
				.array(z.string().uuid())
				.min(1)
				.max(MOST_NAMED_SUBSCRIPTIONS)
				.optional()
				.describe(
					'Exactly these subscriptions, at most 200, for example those the lines of a preview list; required ' +
						'with preview: false. A preview without them takes the due subscriptions'
				),
			planId: z
				.string()
				.uuid()
				.optional()
				.describe('Only subscriptions on this plan, for example an id subscription_plans_list answers'),
			customerId: z
				.string()
				.uuid()
				.optional()
				.describe('Only subscriptions of this customer (organization contact)')
		},
		metadata: {
			...SUBSCRIPTIONS,
			permissions: ['SUBSCRIPTIONS_BILL'],
			route: BILLING_RUN,
			reads: [BILLING_RUN_PREVIEW],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) => explained('Could not preview the billing run', () => previewBillingRun(args)),
		commit: (args, context) => explained('Could not run the billing', () => runBilling(args, context)),
		staleTokenAdvice: STALE_TOKEN_ADVICE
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
