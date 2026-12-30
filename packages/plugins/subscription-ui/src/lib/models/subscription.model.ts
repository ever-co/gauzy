import { ID, IOperation, IOperationStep } from '@gauzy/contracts';

/**
 * What the subscriptions API answers with, as far as these pages read it. The types are kept here, and not taken from
 * `@gauzy/plugin-subscription`: that is a server package.
 */

/** An exact decimal: the API sends and takes amounts and quantities as text. */
export type DecimalText = string;

/** An instant as JSON carries it. */
type InstantText = string;

export const SUBSCRIPTION_STATUSES = ['PENDING', 'ACTIVE', 'PAUSED', 'FAILED', 'CANCELED', 'EXPIRED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const CYCLE_STATUSES = ['PAID', 'INVOICED', 'PENDING', 'FAILED', 'WAIVED', 'REFUNDED'] as const;
export type CycleStatus = (typeof CYCLE_STATUSES)[number];

export const BILLING_PERIODS = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

export interface ISubscriptionPlan {
	id: ID;
	name: string;
	code: string;
	description?: string | null;
	/** What is sold: a product or one variant of it, never both. */
	productId?: ID | null;
	variantId?: ID | null;
	billingPeriod: BillingPeriod;
	/** How many periods one bill covers: three months, two weeks. */
	billingInterval: number;
	maxBillingCycles?: number | null;
	trialDays?: number | null;
	setupFee?: DecimalText | null;
	/** A fraction: `0.1` is ten percent. */
	discountPercentage?: DecimalText | null;
	currency: string;
	isActive: boolean;
}

export type IPlanBody = Omit<ISubscriptionPlan, 'id'>;

export interface ISubscriptionItem {
	id: ID;
	variantId: ID;
	quantity: DecimalText;
	unitPrice: DecimalText;
}

/** One billing period of a subscription, and what became of its bill. */
export interface ISubscriptionCycle {
	id: ID;
	periodStart: InstantText;
	periodEnd: InstantText;
	amount: DecimalText;
	currency: string;
	status: CycleStatus;
	dueAt?: InstantText | null;
	paidAt?: InstantText | null;
	attemptCount?: number;
	lastError?: string | null;
	nextRetryAt?: InstantText | null;
	metadata?: { waivedReason?: unknown } | null;
}

export interface ISubscription {
	id: ID;
	/** Every change states the version it was decided on. */
	version: number;
	planId: ID;
	customerId: ID;
	status: SubscriptionStatus;
	quantity: DecimalText;
	currency: string;
	currentPeriodStart?: InstantText | null;
	currentPeriodEnd?: InstantText | null;
	nextBillingAt?: InstantText | null;
	billingCycleCount: number;
	pausedUntil?: InstantText | null;
	canceledAt?: InstantText | null;
	cancelReason?: string | null;
	createdAt?: InstantText;
	metadata?: {
		trialEndsAt?: unknown;
		cancelAtPeriodEnd?: unknown;
		scheduledPlanChange?: { planId?: ID; effectiveAt?: InstantText | null } | null;
	} | null;
	items?: ISubscriptionItem[];
	/** The billing history, the newest period first. */
	billings?: ISubscriptionCycle[];
}

export interface IUpcomingBilling {
	amount: DecimalText;
	currency: string;
	nextBillingAt?: InstantText | null;
}

export interface ISubscriptionQuery {
	status?: string;
	planId?: ID | null;
	customerId?: ID | null;
	skip: number;
	take: number;
}

export const PLAN_CHANGE_TIMES = ['IMMEDIATE', 'NEXT_PERIOD'] as const;
export type PlanChangeTime = (typeof PLAN_CHANGE_TIMES)[number];

export interface IPlanChangeBody {
	planId: ID;
	quantity?: DecimalText;
	effective: PlanChangeTime;
	note?: string;
}

/** What a plan change came to: what was given back for the old plan and asked for the new one. */
export interface IPlanChangeOutcome {
	net: DecimalText;
	settlement: 'CHARGED' | 'DEFERRED' | 'WAIVED' | 'SCHEDULED';
	currency: string;
}

// ------------------------------------------------------------ billing runs

export type RunDecision = 'BILL' | 'CANCEL' | 'EXPIRE' | 'HOLD' | 'SKIP' | 'REFUSE' | 'FAIL';

/** What a billing run is narrowed to. */
export interface IRunRequest {
	/** Bills what is due by then; now when it is left out. */
	asOf?: InstantText;
	planId?: ID;
	subscriptionIds?: ID[];
	limit?: number;
}

export interface IRunLine {
	subscriptionId: ID;
	customerId?: ID | null;
	decision: RunDecision;
	reason?: string;
	message?: string;
	/** The run first ends the pause of this subscription, which has run out. */
	resumes?: boolean;
	planId?: ID | null;
	amount?: DecimalText;
	currency?: string;
	periodStart?: InstantText;
	periodEnd?: InstantText;
}

export interface IRunTotal {
	currency: string;
	amount: DecimalText;
	cycles: number;
}

/** What a run would do, without doing it. */
export interface IRunPreview {
	preview: true;
	asOf: InstantText;
	examined: number;
	totals: IRunTotal[];
	lines: IRunLine[];
}

/** The answer of a run that was started: where to follow it. */
export interface IRunStarted {
	operationId: ID;
}

export interface IRunFailure {
	subscriptionId: ID;
	errorCode?: string;
	message?: string;
}

/** What a finished run recorded on its operation. */
export interface IRunResult {
	asOf?: InstantText;
	examined: number;
	billed: number;
	failed: number;
	skipped: number;
	held: number;
	refused: number;
	failures?: IRunFailure[];
}

export type IRunOperation = Pick<
	IOperation,
	'id' | 'status' | 'input' | 'state' | 'result' | 'lastError' | 'startedAt' | 'finishedAt' | 'createdAt'
> & { steps?: IOperationStep[] };

// ------------------------------------------------------------ choices

/** A row of a picker. */
export interface IChoice {
	value: string;
	label: string;
}
