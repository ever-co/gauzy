import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained, sanitizeErrorMessage } from '../common/error-utils';
import { registerReadTool, registerWriteTool, WriteCommitContext, WritePreview } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { McpToolRoute } from './tool-metadata';
import { buildListQuery, pageAnswerOf, validateOrganizationContext } from './utils';

const PLANS_PATH = '/api/subscription-plans';
const SUBSCRIPTIONS_PATH = '/api/subscriptions';
const BILLINGS_PATH = '/api/subscription-billings';

/** What every subscription tool declares: its group and the feature code its routes are gated by. */
const SUBSCRIPTIONS = { group: 'subscriptions', feature: 'FEATURE_SUBSCRIPTION' };

const PLAN: McpToolRoute = { method: 'GET', path: '/api/subscription-plans/:id' };
const PLAN_LIST: McpToolRoute = { method: 'GET', path: '/api/subscription-plans' };
const CREATE_SUBSCRIPTION: McpToolRoute = { method: 'POST', path: '/api/subscriptions' };
const SUBSCRIPTION: McpToolRoute = { method: 'GET', path: '/api/subscriptions/:id' };
const SUBSCRIPTION_LIST: McpToolRoute = { method: 'GET', path: '/api/subscriptions' };
const UPCOMING_BILLING: McpToolRoute = { method: 'GET', path: '/api/subscriptions/:id/upcoming-billing' };
const BILLING_LIST: McpToolRoute = { method: 'GET', path: '/api/subscription-billings' };

const DEFAULT_PAGE_SIZE = 20;

const BILLING_PERIODS = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
const SUBSCRIPTION_STATUSES = ['PENDING', 'ACTIVE', 'PAUSED', 'CANCELED', 'EXPIRED', 'FAILED'] as const;
const BILLING_STATUSES = ['PENDING', 'INVOICED', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'] as const;

/** The status the API answers a request it refuses as invalid with, such as a subscription without lines to price. */
const BAD_REQUEST = 400;

/** A decimal the subscription quantity and price columns (`numeric(20,6)`) hold exactly, without sign or exponent. */
const EXACT_DECIMAL = /^\d{1,14}(?:\.\d{1,6})?$/;

/** A route that honours an `Idempotency-Key` refuses one shorter than this. */
const SHORTEST_IDEMPOTENCY_KEY = 8;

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
}
