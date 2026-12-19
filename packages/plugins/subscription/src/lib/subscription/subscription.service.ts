// cspell:ignore bookkept Finishable
import {
	BadRequestException,
	ConflictException,
	HttpException,
	Injectable,
	Inject,
	Logger,
	NotFoundException,
	Optional
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DeepPartial, EntityManager, IsNull, LessThanOrEqual, MoreThan, Not } from 'typeorm';
import {
	AdjustmentOwnerType,
	AdjustmentType,
	CurrencyCode,
	DecimalString,
	ID,
	IdempotencyOutcome,
	IdempotencyStatus
} from '@gauzy/contracts';
import {
	AdjustmentService,
	ApiErrorCode,
	ApiException,
	EventOutboxService,
	IVersionExpectation,
	IVersionedWriter,
	IdempotencyService,
	Money,
	RequestContext,
	assertPlainReferencesNotForeign,
	commitVersionedUpdate,
	matchesExpectation,
	parseEntityVersion,
	redactDatabaseError,
	toClientSafeError
} from '@gauzy/core';
import {
	IChangeSubscriptionPlanInput,
	ICreateSubscriptionInput,
	ISubscriptionInstrumentPort,
	ISubscriptionItem,
	ISubscriptionItemInput,
	ISubscriptionOrderGatewayPort,
	ISubscriptionOrderResult,
	ISubscriptionPlanChangeOutcome,
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunLine,
	ISubscriptionBillingRunOutcome,
	ISubscriptionUpcomingBilling,
	SUBSCRIPTION_INSTRUMENTS,
	SUBSCRIPTION_ORDER_GATEWAY,
	SubscriptionBillingRunDecision,
	SubscriptionBillingStatus,
	SubscriptionStatus
} from '../subscription.types';
import {
	DEFAULT_MINIMUM_PRORATION_CHARGE,
	ISubscriptionCadence,
	ISubscriptionPeriod,
	addDays,
	applyRecurringDiscount,
	cycleDiscountOf,
	isDunningExhausted,
	nextCyclePeriod,
	nextRetryAt,
	normalizeDecimal,
	normalizeDiscountFraction,
	periodFrom,
	priceCycle,
	prorate,
	recurringAmount,
	resumedNextBillingAt
} from '../subscription.cycle';
import { signScheduledChange, verifyScheduledChange } from '../subscription.schedule-signature';
import { SubscriptionPlan } from '../subscription-plan/subscription-plan.entity';
import { SubscriptionPlanService } from '../subscription-plan/subscription-plan.service';
import { lockPlanRow } from '../subscription-plan/subscription-plan.lock';
import { SUBSCRIPTION_REFERENCES } from '../subscription.references';
import { currentScope } from '../subscription.scope';
import { movedReadOnlyMembers, notWritable, writableOnly } from '../subscription.writable';
import { SubscriptionItem } from '../subscription-item/subscription-item.entity';
import { SubscriptionItemService } from '../subscription-item/subscription-item.service';
import { SubscriptionBilling } from '../subscription-billing/subscription-billing.entity';
import {
	CHARGE_CLAIM_LOST,
	ICycleBookkeeping,
	IFrozenAttempt,
	SubscriptionBillingService
} from '../subscription-billing/subscription-billing.service';
import {
	INVOICE_OPEN_HOLD,
	ISubscriptionBillingRunFilters,
	billingRunLimitOf,
	billingRunRefusalOf,
	billingRunTallyOf,
	cycleBillingDate,
	failedBillingOutcomeOf,
	subscriptionDueAt
} from '../billing-run/subscription-billing-run.rules';
import { Subscription } from './subscription.entity';
import { MikroOrmSubscriptionRepository } from './repository/mikro-orm-subscription.repository';
import { TypeOrmSubscriptionRepository } from './repository/type-orm-subscription.repository';
import { SubscriptionCrudService } from '../subscription-crud.service';

/**
 * The version a write that no caller conditioned on is predicated on.
 *
 * A write that arrives from a route is predicated on what its caller accepted in `If-Match`. A write
 * that arrives from anywhere else — a scheduled billing pass, another service, a replayed event — has
 * no caller to condition it, so it is predicated on the version the row holds when the statement runs.
 * Either way the check and the increment are one statement rather than two.
 */
const ANY_VERSION: IVersionExpectation = { wildcard: true, versions: [] };

/**
 * The members of a subscription an edit may move (review R4-07): the payer, the quantity and the metadata - the
 * members the GraphQL `UpdateSubscriptionInput` admits. Everything else moves through the subscription's own actions.
 */
export const SUBSCRIPTION_WRITABLE_MEMBERS: readonly string[] = [
	'paymentAccountHolderId',
	'paymentMethodTokenId',
	'quantity',
	'metadata',
	// The concurrency and retry controls the GraphQL input carries beside the fields; they are read by the write and
	// the retry kernel, never stored as values of the subscription.
	'version',
	'idempotencyKey'
];

/**
 * The version each write of one request is predicated on, handed out one write at a time.
 *
 * The caller's version is spent by the first write the request makes, because that write is the one
 * the caller's precondition was about. Every write after it belongs to the request's own follow-up —
 * the cycle row's metadata, the calendar it advances — and is predicated on the version the row holds
 * when its statement runs; predicating a follow-up on the caller's version would report the request's
 * own increment as a race it lost.
 *
 * The reader is handed to the writes rather than to the calls that contain them, so a branch that
 * writes nothing does not spend the caller's version on behalf of the branch that does.
 *
 * @param expectation What the caller accepted, or the wildcard a caller-less write is predicated on.
 * @returns A reader that answers the caller's version once and the wildcard thereafter.
 */
function spendableExpectation(expectation: IVersionExpectation): () => IVersionExpectation {
	let pending = expectation;

	return () => {
		const current = pending;

		pending = ANY_VERSION;

		return current;
	};
}

/** The subscriptions a due scan leaves out because their calendar waits on an open invoice, kept up to `capacity`. */
interface IHeldByInvoice {
	rows: Subscription[];
	capacity: number;
}

/** The key a billing cycle's idempotency claim is scoped under. */
const BILLING_SCOPE = 'subscription.bill';

/**
 * The code the order path refuses an attempt with while another call still holds the attempt's key and is working
 * (`ISubscriptionOrderGatewayPort.raiseSubscriptionOrder`).
 *
 * That attempt is in flight elsewhere, not failed. Recorded as a failure, it would move the cycle's attempt count — and
 * with it the order key of the next attempt, which the order path no longer fences against the call still running.
 */
const ORDER_ATTEMPT_IN_FLIGHT = 'ORDER_SUBSCRIPTION_IN_FLIGHT';

/**
 * The code the order path refuses an attempt with when its key already raised an order for a request priced otherwise
 * (`ISubscriptionOrderGatewayPort.raiseSubscriptionOrder`).
 *
 * The attempt key is reused only by a pass that recovered a stale claim, and the call that took the key first is one
 * whose outcome this pass cannot learn: recorded as a failure, it would move the attempt count, and the next attempt's
 * new key could charge a period that call already charged.
 */
const ORDER_ATTEMPT_KEY_REUSED = 'ORDER_SUBSCRIPTION_KEY_REUSED';

/** The key a proration charge's idempotency claim is scoped under. */
const PRORATION_SCOPE = 'subscription.proration';

/**
 * The key a proration credit's idempotency claim is scoped under: one claim per change, so two requests resuming one
 * recorded change (`reserveChange`) write its `CREDIT` adjustment once.
 */
const PRORATION_CREDIT_SCOPE = 'subscription.proration.credit';

/**
 * The key the release of an invoiced cycle's held-back rights is claimed under (R4-05): one claim per cycle,
 * so two payments - or a payment and the billing run - racing on one cycle release its rights exactly once,
 * and a release interrupted half-way is taken over and finished by the next attempt once its lease is stale.
 */
const RIGHTS_RELEASE_SCOPE = 'subscription.rights.release';

/**
 * The key the reconciliation of a raised cycle's discount rows is claimed under (`reconcileRecordedDiscount`): one claim
 * per cycle, so two passes meeting one cycle — one whose period's lease ran out, and the pass that took it over — do not
 * both append the difference the ledger is missing.
 */
const DISCOUNT_RECONCILE_SCOPE = 'subscription.discount.reconcile';

/**
 * The subscription statuses a late payment releases no rights for (R4-05, review note from px-refunds): the
 * subscription ended — cancelled, expired, or failed out of dunning — while the invoice was open. The cycle is
 * recorded paid and the reason the rights were withheld is kept on it; nothing extends a right of a
 * subscription that is over.
 */
const RIGHTS_WITHHELD_STATUSES: SubscriptionStatus[] = [
	SubscriptionStatus.CANCELED,
	SubscriptionStatus.EXPIRED,
	SubscriptionStatus.FAILED
];

/**
 * Cycle statuses that mean the period's charge has been raised — an order is open for it, or it was paid,
 * waived or refunded — and must never be charged again.
 *
 * This is the list every "has this period been billed already?" question reads, and it is the list that used
 * to be called `SETTLED_CYCLE_STATUSES`. `INVOICED` belongs here — its order exists, and raising a second one
 * would bill the customer twice — but it does **not** belong to the settled list below (R4-05).
 */
const RAISED_CYCLE_STATUSES: SubscriptionBillingStatus[] = [
	SubscriptionBillingStatus.PAID,
	SubscriptionBillingStatus.INVOICED,
	SubscriptionBillingStatus.WAIVED,
	SubscriptionBillingStatus.REFUNDED
];

/**
 * Cycle statuses that mean the period is actually paid for (or deliberately settled without money): the only
 * cycles whose rights are put in force (R4-05, interim).
 *
 * An `INVOICED` cycle has an order and no money: counting it as settled extended the customer's rights — the
 * `subscription.renewed` that the entitlement package extends every right on, and the trial's
 * `subscription.activated` — for a period nobody had paid. Those two events now wait for the cycle's payment
 * (`payCycle`), and so does the calendar (Q7-W4): an invoiced cycle stays the subscription's open cycle — the
 * period is not counted, the trial does not convert, and no later period is invoiced — until it is paid.
 */
const SETTLED_CYCLE_STATUSES: SubscriptionBillingStatus[] = [
	SubscriptionBillingStatus.PAID,
	SubscriptionBillingStatus.WAIVED,
	SubscriptionBillingStatus.REFUNDED
];

/** The metadata key that records the plans whose setup fee was already charged. */
const CHARGED_SETUP_FEES = 'chargedSetupFeePlanIds';

/** The metadata key that carries a proration credit into the next cycle. */
const PENDING_CREDIT = 'pendingCredit';

/**
 * The description of the adjustment a cycle consumes the carried credit under (`consumePendingCredit`). A plan
 * change's own record of a credit it decided is described in the change's words (`appendCredit`), so this one tells the
 * consumption apart when a cycle recorded before `CYCLE_BOOKKEEPING` existed is finished (`owedBookkeepingOf`).
 */
const CONSUMED_CREDIT_DESCRIPTION = 'Credit from an earlier plan change.';

/**
 * The metadata key the cycles whose consumed credit was taken off the carried credit are listed under, apart from the
 * carried entry, so the list outlives an entry consumed to nothing. The last {@link CONSUMED_CREDIT_CYCLES_KEPT} are kept.
 *
 * A build that took the credit off in the billing pass itself (`clearPendingCredit`, #11603) listed the cycle here, and
 * the finish (`bookkeptMetadata`) takes nothing more off a cycle listed here: a cycle that build charged and left
 * unfinished has had its credit taken off already, and a second subtraction would come out of a credit a change carried
 * since. The finish lists the cycles it takes credit off too, so the two builds agree while both run.
 */
const CONSUMED_CREDIT_CYCLES = 'consumedCreditCycles';

/** How many cycles {@link CONSUMED_CREDIT_CYCLES} keeps: far more than can be billed while one pass runs. */
const CONSUMED_CREDIT_CYCLES_KEPT = 20;

/** The metadata key a per-subscription discount override is stored under. */
const DISCOUNT_OVERRIDE = 'discountPercentage';

/** The metadata key the end of a trial is stored under; billing starts there. */
const TRIAL_ENDS_AT = 'trialEndsAt';

/** The metadata key a per-subscription proration threshold is stored under; a smaller difference is waived. */
const MINIMUM_PRORATION_CHARGE = 'minimumProrationCharge';

/** The metadata key a cancellation at the end of the paid period is recorded under; the billing run acts on it. */
const CANCEL_AT_PERIOD_END = 'cancelAtPeriodEnd';

/**
 * The metadata key a subscription records the cycle whose payment expired it under (Q7-W4).
 *
 * The payment of an invoiced cycle that reaches the plan's ceiling moves the calendar onto that cycle's period and
 * expires the subscription, and the cycle's id is written here in the same statement. The release of that cycle's
 * rights reads it to tell this expiry from one that ended the subscription any other way while the invoice was open —
 * a matching period cannot, because an opening invoice shares the subscription's period before it is paid — and,
 * being written with the expiry, it lets a payment interrupted before the expiry was told tell it on its retry.
 */
const EXPIRED_BY_CYCLE = 'expiredByCycle';

/**
 * The metadata key a subscription records the last cycle whose charge's bookkeeping it applied under: the setup fee the
 * order carried, and the deferred credit it consumed, subtracted from the one still carried (`finishCycle`).
 *
 * It is written in the statement that applies the bookkeeping, so a cycle's bookkeeping is applied once, whichever of
 * the run, a later pass recovering the cycle, or the payment of an invoiced cycle reaches it first. One cycle is open
 * at a time — the calendar stays on a cycle until it is finished or paid — so the last one is all it needs to name.
 */
const BOOKKEPT_CYCLE = 'bookkeptCycleId';

/**
 * The metadata key a change taken from the next period is recorded under (`effective = 'NEXT_PERIOD'`), until the
 * cycle that opens that period applies it (`applyScheduledChange`).
 */
const SCHEDULED_PLAN_CHANGE = 'scheduledPlanChange';

/**
 * The metadata key a mid-cycle change records what it is about to settle under (`reserveChange`), before any money
 * moves, until the write that applies it clears it (`applySettledChange`) or a settlement that failed releases it.
 */
const CHANGE_INTENT = 'changeIntent';

/**
 * The metadata key the write that applies a change adds the change's key to: a request that settled the same change
 * and lost the race to apply it finds it here and stops, rather than taking the change for one replaced — also when
 * further changes were applied since. The last {@link APPLIED_CHANGES_KEPT} are kept.
 */
const APPLIED_CHANGES = 'appliedChanges';

/** How many applied changes' keys {@link APPLIED_CHANGES} keeps: far more than can be applied while one request runs. */
const APPLIED_CHANGES_KEPT = 20;

/**
 * The metadata key a settlement that stands without the change it paid for is recorded under, for an operator to
 * reverse: a charge or a `CREDIT` adjustment whose change was replaced before it could be applied. Each entry is
 * announced with `subscription.settlement-reversal-required`.
 */
const SETTLEMENT_REVERSALS = 'settlementReversals';

/**
 * The metadata key the plan-change charges waived as below the proration threshold are recorded under: the audit
 * record of money the customer was not charged.
 */
const WAIVED_PRORATIONS = 'waivedProrations';

/**
 * How long a recorded change holds the subscription against another change. Inside it, another change is refused
 * (`SUBSCRIPTION_CHANGE_IN_FLIGHT`) because the first may still be settling; past it, the request that recorded it is
 * taken to be gone, and the next change replaces the record (`reserveChange`). It is well past the window a proration
 * claim's lock is taken over after (`IdempotencyService.DEFAULT_STALE_LOCK_MS`), so a charge still running is seen as
 * one (`settlementOf`) rather than replaced unseen.
 */
const CHANGE_INTENT_LEASE_MS = 10 * 60 * 1000;

/**
 * How long after a change was recorded its settlement may be made again under its own key to find out what it did.
 * The order path replays a proration raised under a key it has seen for as long as it keeps the key's claim — a day,
 * `IdempotencyService.DEFAULT_RETENTION_MS` — so inside this window raising the charge again answers with the order
 * already made, or makes the one never made; past it, raising it again could charge twice (`resolveAbandonedChange`).
 */
const CHANGE_REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000;

/**
 * The adjustment reason a cycle's discount is lowered under when a retry is priced on a smaller one. A `PROMOTION`
 * only ever lowers what is payable, so giving part of an earlier grant back is a governed `MANUAL` correction.
 */
const DISCOUNT_RESTATED_REASON = 'SUBSCRIPTION_DISCOUNT_RESTATED';

/** A recurring line as `SubscriptionItemService.prepareItems` prices it, written nowhere yet. */
type IPricedLine = {
	variantId: ID;
	quantity: DecimalString;
	unitPrice: DecimalString;
	position: number;
	metadata?: Record<string, unknown>;
};

/** The part of a subscription's calendar a cycle derives the period it bills from (`nextCyclePeriod`). */
type ICycleCalendar = { nextBillingAt?: Date | null; currentPeriodEnd?: Date | null };

/** A change recorded under {@link SCHEDULED_PLAN_CHANGE}, as `applyChange` writes it. */
interface IScheduledPlanChange {
	/** What `signScheduledChange` signed the change with when `applyChange` recorded it. */
	signature?: string;
	/** The plan to move to; absent for a change of lines alone. */
	planId?: ID;
	/** The quantity the plan change states. */
	quantity?: DecimalString;
	/** The recurring lines of a change of lines alone, as they were priced when it was recorded. */
	items?: IPricedLine[];
	/** The start of the first period the change applies to; null when it was recorded with no current period. */
	effectiveAt?: Date | string | null;
	description?: string;
	/**
	 * A token of this decision alone, signed with it: the same change scheduled again is another decision, which a plan
	 * change decided before it does not replace (`replacesSchedule`).
	 */
	decision?: string;
}

/**
 * A mid-cycle change recorded under {@link CHANGE_INTENT} before it is settled (`reserveChange`): what it moves to and
 * what it settles, so a write that fails after the money moved leaves the settlement on the subscription instead of
 * nowhere.
 */
interface IChangeIntent {
	/**
	 * The settlement's key, derived from the change: the subscription, what changes, the amount, the period and the
	 * version the change was read at. The charge is claimed under it and the `CREDIT` adjustment carries it, so the
	 * change settles once however often it is repeated while outstanding.
	 */
	key: string;
	/**
	 * What changes — the plan, the quantity, the lines and the description — with the amount and the period aside: the
	 * same change repeated resumes this record rather than pricing another, in the period it was recorded in or after a
	 * renewal moved the subscription on.
	 */
	change: string;
	/** The plan the change moves to; reserved on the row (`reservedPlanId`) until the change is applied or released. */
	planId: ID | null;
	/** How the change settles: charged now, credited against the next cycle, or waived. */
	settlement: 'CHARGED' | 'DEFERRED' | 'WAIVED';
	credit: DecimalString;
	charge: DecimalString;
	net: DecimalString;
	currency: CurrencyCode;
	/** The start of the period the change was priced in. */
	periodStart: string;
	description: string;
	/** When the change was recorded or last resumed: what tells a change still settling from an abandoned one. */
	at: string;
	/** When the change was first recorded, kept when it is resumed: what the replay window is measured from. */
	recordedAt?: string;
	/**
	 * The request holding the record: a token written by each request that records or resumes it. A request releases
	 * the record only while it still holds it (`releaseChange`), so it never takes the record from one that resumed it.
	 */
	owner?: string;
	/** The quantity the change states, as stored; null when it states none. */
	quantity?: DecimalString | null;
	/** The discount a plan change restates: the new plan's, or null when it grants none. Unused for a change of lines. */
	discountPercentage?: string | null;
	/**
	 * The recurring lines the change writes, as priced: every line the subscription is left with when `replaceLines`,
	 * otherwise only the lines whose quantity changes. The record carries what it applies, so it can be applied from the
	 * record alone — by a request resuming it, or by a billing pass recovering it (`recoverAbandonedChange`).
	 */
	items?: IPricedLine[];
	/** Whether the change replaces the line set (a plan change, a line added or removed), or only changes quantities. */
	replaceLines?: boolean;
	/**
	 * What the change scheduled for the next period was when this plan change was decided (`scheduleIdentity`), or null
	 * when none was: the one it replaces, signed or not. A change scheduled after it is a later decision, and the apply
	 * leaves it.
	 */
	replacesSchedule?: string | null;
	/**
	 * When the settlement was made, written only when the apply that should have followed it could not be: a repeat of
	 * the change applies it without settling it again, however long after (the claim a charge was made under is deleted
	 * once its retention ends), and a change replacing it knows its settlement stands.
	 */
	settledAt?: string;
	/** Whether that settlement moved money outside the row: a charge, or a `CREDIT` adjustment written. */
	moved?: boolean;
}

/** Whether a recorded change's settlement moved money, as far as the stores that took it can tell (`settlementOf`). */
type ISettlementState = 'SETTLED' | 'UNKNOWN' | 'UNSETTLED';

/**
 * The metadata keys the service writes and the billing run trusts (SEC-B-03): the discount override, the proration
 * credit carried into the next cycle, the plans whose setup fee was charged, the end of the trial, the proration
 * threshold below which a plan change's charge is waived, the cancellation at the end of the period, the cycle
 * whose payment expired the subscription, the change scheduled for the next period, a mid-cycle change being settled
 * with the settlements recorded for reversal, the cycles whose consumed credit was taken off, the cycle whose
 * bookkeeping was last applied, and the record of the plan-change charges waived as below the threshold (a caller
 * could otherwise forge or erase that audit trail). A caller's metadata can neither set nor erase them —
 * `metadata: { discountPercentage: "1" }` billed every later cycle at 0, `{ pendingCredit: { amount: "100000" } }`
 * credited the next one, `{ minimumProrationCharge: "1000000" }` waived every upgrade's charge, and
 * `{ cancelAtPeriodEnd: true }` cancelled the subscription with no cancellation (CodeRabbit);
 * `{ scheduledPlanChange: { planId } }` would move it to another plan at the next renewal with no plan change at all,
 * and erasing `changeIntent` would let a settled change go unapplied and unrecorded. They move through the service's
 * own actions.
 */
export const RESERVED_SUBSCRIPTION_METADATA_KEYS: readonly string[] = [
	DISCOUNT_OVERRIDE,
	PENDING_CREDIT,
	CHARGED_SETUP_FEES,
	TRIAL_ENDS_AT,
	MINIMUM_PRORATION_CHARGE,
	CANCEL_AT_PERIOD_END,
	EXPIRED_BY_CYCLE,
	SCHEDULED_PLAN_CHANGE,
	BOOKKEPT_CYCLE,
	CHANGE_INTENT,
	APPLIED_CHANGES,
	SETTLEMENT_REVERSALS,
	CONSUMED_CREDIT_CYCLES,
	WAIVED_PRORATIONS
];

/**
 * How many times an edit that writes metadata re-reads the subscription after a billing pass moved it between the
 * read its metadata was built from and the write. A pass moves a row a handful of times at most, so this is a bound
 * on a pathological interleaving rather than a retry policy.
 */
const METADATA_EDIT_ATTEMPTS = 3;

/**
 * A caller's metadata without the reserved keys.
 *
 * @param metadata What the caller stated.
 * @returns The caller's own keys.
 */
export function callerMetadataOf(metadata: unknown): Record<string, unknown> {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
		return {};
	}

	return Object.fromEntries(
		Object.entries(metadata as Record<string, unknown>).filter(([key]) => !RESERVED_SUBSCRIPTION_METADATA_KEYS.includes(key))
	);
}

/**
 * The reserved keys a stored subscription carries.
 *
 * @param metadata The stored metadata.
 * @returns The service's own keys, as stored.
 */
function reservedMetadataOf(metadata: unknown): Record<string, unknown> {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
		return {};
	}

	return Object.fromEntries(
		Object.entries(metadata as Record<string, unknown>).filter(([key]) => RESERVED_SUBSCRIPTION_METADATA_KEYS.includes(key))
	);
}

/**
 * @param error What a versioned write raised.
 * @returns True when it is the conflict of a row that moved on, rather than any other failure.
 */
function isVersionConflict(error: unknown): boolean {
	return (error as { code?: unknown } | null)?.code === ApiErrorCode.ENTITY_VERSION_CONFLICT;
}

/**
 * Raised inside the transaction that applies a scheduled change when the plan it moves to is no longer the plan the
 * change was priced on: deactivated, priced in another currency, or given other terms after the change was read. The
 * change is read again (`applyScheduledChange`), so it is refused or priced on the plan as it now stands.
 */
class ScheduledPlanMoved extends ConflictException {
	constructor() {
		super(
			'SUBSCRIPTION_SCHEDULED_PLAN_CHANGED: the plan a scheduled change moves to changed while the change was being applied. Read the subscription again and retry.'
		);
	}
}

/**
 * Raised when the settlement of a change is already being made by another request under the same key: a charge or a
 * credit whose claim is held. That request owns the recorded change, so the one refused leaves it in place
 * (`applyChange`) rather than releasing a record the other still settles and applies.
 */
class ProrationInFlight extends BadRequestException {
	constructor() {
		super('SUBSCRIPTION_PRORATION_IN_FLIGHT: an identical change is already being settled for this period.');
	}
}

/**
 * @param plan A plan as read.
 * @returns What a scheduled change is checked and priced against, so two reads of the plan can be compared: whether it
 * may be taken up, its currency, what it delivers, its discount, its cadence and its cycle ceiling.
 */
function scheduledPlanTerms(plan: SubscriptionPlan | null): string {
	return JSON.stringify(
		plan
			? [
					plan.isActive !== false,
					plan.currency ?? null,
					plan.variantId ?? null,
					plan.productId ?? null,
					plan.discountPercentage ?? null,
					plan.billingPeriod ?? null,
					plan.billingInterval ?? null,
					plan.maxBillingCycles ?? null
			  ]
			: null
	);
}

/**
 * The codes that mean the instrument a subscription points at can no longer be charged.
 *
 * A revocation and an expiry are terminal states of a row, and a miss is a row that is not there at
 * all; whichever one a cycle meets, the action the platform takes is the same — the customer supplies
 * another instrument — and that action is keyed on this domain's own code. The orders specification
 * states it for exactly this case ("the instrument becomes unusable while a subscription points at
 * it": the attempt fails with `SUBSCRIPTION_PAYMENT_METHOD_MISSING`, the code that enters dunning and
 * triggers the "update your payment method" notification).
 *
 * Every other answer the capability gives names a different condition with a different next step — a
 * restricted account, an ambiguous default instrument, a currency the account does not settle in — so
 * it is reported verbatim rather than flattened into the one code, and so is a code this domain does
 * not know.
 */
const UNUSABLE_INSTRUMENT_CODES: ReadonlyArray<string> = [
	'PAYMENT_METHOD_TOKEN_REVOKED',
	'PAYMENT_METHOD_TOKEN_EXPIRED',
	'PAYMENT_METHOD_TOKEN_NOT_FOUND'
];

/**
 * What a cycle fails with where the order capability is not registered: the run records it as the cycle's failed
 * attempt, and the run's preview states it for the same cycle.
 */
const ORDER_GATEWAY_UNAVAILABLE: Readonly<{ code: string; message: string }> = {
	code: 'SUBSCRIPTION_ORDER_GATEWAY_UNAVAILABLE',
	message:
		'The order capability is not registered, so a cycle cannot raise the order it bills; the cycle is recorded as failed rather than marked paid.'
};

/**
 * The subscription lifecycle and the recurring billing run.
 *
 * Four rules make this service what it is, and each of them exists because the alternative is a
 * customer charged for something nobody decided.
 *
 * 1. **A cycle is a row before it is an attempt.** The billing row is opened in `PENDING` before any
 *    work starts, so a crash mid-cycle leaves the period owed rather than skipped.
 * 2. **A cycle is charged at most once.** The period's unique `(subscriptionId, periodStart)` key and
 *    the platform idempotency store both refuse the second attempt, and a settled cycle is replayed
 *    from its own row rather than recomputed.
 * 3. **A renewal goes through the ordinary order path.** This domain states the recurring lines and
 *    the payer and receives an order back; it writes no order, payment or stock row itself, so
 *    invoicing, tax, reservation, approval rules and the off-session charge are the platform's, not a
 *    second implementation of them.
 * 4. **A failure is a state, not an exception.** A declined charge records the attempt and the next
 *    retry instant on the cycle's own row and moves the subscription into dunning. Nothing is
 *    retried blind, and nothing that failed is ever marked paid.
 */
@Injectable()
export class SubscriptionService extends SubscriptionCrudService<Subscription> {
	private readonly logger = new Logger(SubscriptionService.name);

	constructor(
		readonly typeOrmSubscriptionRepository: TypeOrmSubscriptionRepository,
		readonly mikroOrmSubscriptionRepository: MikroOrmSubscriptionRepository,
		private readonly planService: SubscriptionPlanService,
		private readonly itemService: SubscriptionItemService,
		private readonly billingService: SubscriptionBillingService,
		private readonly idempotencyService: IdempotencyService,
		private readonly adjustmentService: AdjustmentService,
		private readonly outbox: EventOutboxService,
		@Optional()
		@Inject(SUBSCRIPTION_ORDER_GATEWAY)
		private readonly orderGateway?: ISubscriptionOrderGatewayPort,
		@Optional()
		@Inject(SUBSCRIPTION_INSTRUMENTS)
		private readonly instruments?: ISubscriptionInstrumentPort
	) {
		super(typeOrmSubscriptionRepository, mikroOrmSubscriptionRepository);
	}

	/**
	 * Refuses a subscription, or a change to one, that names a customer, order, account holder or payment method of
	 * another tenant (`subscription.references.ts`). Checked on the TypeORM manager, which reads these tables under
	 * either ORM.
	 *
	 * @param payload The subscription, or the change set, about to be written.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	private async assertReferences(payload: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmSubscriptionRepository.manager,
			payload,
			SUBSCRIPTION_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	/**
	 * Writes the fields a caller changed onto a subscription, under the version that caller read.
	 *
	 * The write is predicated on the version the caller stated rather than on the one the row happens to
	 * hold, so a second editor's change to the same subscription is refused instead of applied over a
	 * value it never saw. The check and the increment are the statement's own: a stale version reaches
	 * `commitVersionedUpdate`'s affected-row count and is answered with the conflict it is, not with the
	 * "not found" a read-then-write would report for a row that exists and has merely moved on.
	 *
	 * @param id The subscription.
	 * @param changes The fields to change.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The subscription as it stands after the write.
	 */
	public async applyChanges(
		id: ID,
		changes: DeepPartial<Subscription>,
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<Subscription> {
		const writesMetadata = !!changes && (changes as Record<string, unknown>)['metadata'] !== undefined;

		// A payer of another tenant is refused before anything is read (`subscription.references.ts`).
		await this.assertReferences(changes ?? {});

		for (let attempt = 1; ; attempt += 1) {
			// The edit moves the payer, the quantity and the metadata only (review R4-07): the lifecycle moves through
			// pause, resume, cancel and expire, the plan through the plan change, and the billing schedule through the
			// billing run. `PUT /subscriptions/:id {status:"ACTIVE", nextBillingAt:…}` reactivated a cancelled
			// subscription for the next run to charge; the GraphQL input never admitted those members.
			// A subscription that is not the caller's is left to the conditional write below, which answers it as before.
			const stored = await this.findOneDetailed(id).catch((error) => {
				if (error instanceof NotFoundException) return null;
				throw error;
			});
			const moved = stored
				? movedReadOnlyMembers(
						stored as unknown as Record<string, unknown>,
						(changes ?? {}) as Record<string, unknown>,
						SUBSCRIPTION_WRITABLE_MEMBERS
					)
				: [];

			if (moved.length > 0) {
				throw notWritable(
					'SUBSCRIPTION_FIELD_NOT_WRITABLE',
					`${moved.join(', ')} of subscription '${id}' ${moved.length === 1 ? 'is' : 'are'} moved by its lifecycle ` +
						`(pause, resume, cancel, expire, the plan change and the billing run), not by an edit.`,
					{ subscriptionId: id, fields: moved, writable: SUBSCRIPTION_WRITABLE_MEMBERS }
				);
			}

			let patch = changes as Record<string, unknown>;
			let predicate = expectation;

			if (writesMetadata) {
				// The metadata an edit writes is the caller's own keys plus the reserved ones as stored (SEC-B-03): the
				// edit replaces the column, so the stored credit, setup-fee record and trial end are carried over, and
				// whatever the caller stated under a reserved key is dropped.
				patch = {
					...patch,
					metadata: { ...callerMetadataOf(patch['metadata']), ...reservedMetadataOf(stored?.metadata) }
				};
				// Those reserved keys are the read's, so the write is predicated on the version the read saw. Predicated
				// on whatever version the row holds when the statement runs (`If-Match: *`, or no caller), it wrote a
				// billing pass's consumed `pendingCredit` back after the pass cleared it, and the next cycle applied the
				// credit again (Greptile, CodeRabbit).
				predicate = stored ? this.readVersionPredicate(stored, expectation) : expectation;
			}

			try {
				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id,
					expectation: predicate,
					// The version is written by the conditional update and never by the caller's payload, so a body
					// that named one cannot move the row past the version the write was predicated on.
					// Only the writable members are written: a restated lifecycle member was checked above and is not
					// echoed back over a cancellation that lands between the check and this statement.
					patch: writableOnly(patch, SUBSCRIPTION_WRITABLE_MEMBERS) as Record<string, unknown> &
						Partial<Subscription>
				});
			} catch (error) {
				// The row moved on between the read and the write. The next read rebuilds the merge from the row as it
				// now stands, and answers the conflict itself when the caller's expectation no longer accepts it.
				if (predicate !== expectation && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}

			return await this.findOneDetailed(id);
		}
	}

	/**
	 * The version an edit built from a read of the subscription is predicated on: the one that read saw, provided the
	 * caller accepts it.
	 *
	 * The caller's own precondition is kept: a stated version the read does not hold is refused with the conflict the
	 * write would have answered — including one ahead of the read, which a write predicated on the caller's version
	 * would otherwise land with the read's stale metadata. A wildcard, and a list naming the version the read holds,
	 * narrow to that version.
	 *
	 * @param stored The subscription as read.
	 * @param expectation What the caller accepted.
	 * @returns The expectation the write is predicated on.
	 * @throws ApiException with `ENTITY_VERSION_CONFLICT` when the caller does not accept the version read.
	 */
	private readVersionPredicate(stored: Subscription, expectation: IVersionExpectation): IVersionExpectation {
		const read = parseEntityVersion((stored as unknown as Record<string, unknown>)['version']);

		if (read === null) {
			return expectation;
		}

		if (!matchesExpectation(expectation, read)) {
			throw new ApiException(
				409,
				ApiErrorCode.ENTITY_VERSION_CONFLICT,
				'The record changed since you read it. Read it again and reapply your change.',
				{ expectedVersion: expectation.versions?.[0], actualVersion: read }
			);
		}

		return { ...expectation, wildcard: false, versions: [read] };
	}

	/*
	|--------------------------------------------------------------------------
	| Creation
	|--------------------------------------------------------------------------
	*/

	/**
	 * Puts a customer on a plan.
	 *
	 * The whole creation — the agreement, its recurring lines, the first cycle's row and the
	 * `subscription.created` event — commits together, so a subscription can never exist without the
	 * lines it bills or the event that announces it. When the caller names the order that produced
	 * the subscription, creation is idempotent on it: a retried checkout finds the subscription it
	 * already made instead of making a second one.
	 *
	 * @param input The plan, the customer, the lines and the payer.
	 * @returns The created subscription, with its lines.
	 * @throws BadRequestException when the plan is not sellable, the lines cannot be priced, or the
	 * stated currency and the plan's disagree.
	 */
	public async createSubscription(input: ICreateSubscriptionInput): Promise<Subscription> {
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();

		if (!input?.planId) {
			throw new BadRequestException('A subscription must name the plan it is on.');
		}

		if (!input?.customerId) {
			throw new BadRequestException('A subscription must name the customer it belongs to.');
		}

		// The customer, the order and the payer are written as given: none of another tenant.
		await this.assertReferences(input);

		if (input.originOrderId) {
			const existing = await this.typeOrmSubscriptionRepository.findOne({
				where: { originOrderId: input.originOrderId, ...currentScope() }
			});

			if (existing) {
				return await this.findOneDetailed(existing.id);
			}
		}

		const plan = await this.planService.assertSubscribable(input.planId);
		const cadence = this.planService.cadenceOf(plan);
		const currency = input.currency ?? plan.currency;

		if (input.currency && plan.currency && input.currency !== plan.currency) {
			throw new BadRequestException(
				`SUBSCRIPTION_CURRENCY_MISMATCH: the plan is priced in ${plan.currency} and the request states ${input.currency}.`
			);
		}

		const variantId = await this.planService.resolveVariantId(plan);
		const prepared = await this.itemService.prepareItems(input.items ?? [], currency, input.customerId, variantId);
		const now = new Date();
		const trialDays = input.startTrial ? Math.max(0, Math.trunc(Number(plan.trialDays ?? 0))) : 0;
		const period = trialDays > 0 ? { start: now, end: addDays(now, trialDays) } : periodFrom(now, cadence);
		const status = input.activate && trialDays === 0 ? SubscriptionStatus.ACTIVE : SubscriptionStatus.PENDING;

		// A stated discount is a fraction between 0 and 1, as a plan's is (SEC-B-03): `"2"` made the net negative.
		let discountOverride: string | undefined;
		try {
			discountOverride = normalizeDiscountFraction(input.discountPercentage as DecimalString | number | undefined);
		} catch (error) {
			throw new BadRequestException((error as Error).message);
		}

		const metadata: Record<string, unknown> = {
			...callerMetadataOf(input.metadata),
			...(trialDays > 0 ? { [TRIAL_ENDS_AT]: period.end.toISOString() } : {}),
			...(discountOverride !== undefined ? { [DISCOUNT_OVERRIDE]: discountOverride } : {})
		};

		const created = await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
			// The plan row in share mode until this commits (`lockPlanRow`): a plan update waits for it and then counts
			// this subscription, and an update that committed first is seen here, so the subscription never starts on a
			// plan that was deactivated or re-priced in another currency after the checks above.
			await lockPlanRow(manager, plan.id, 'share');
			const current = await manager.findOne(SubscriptionPlan, { where: { id: plan.id } });
			if (!current || current.isActive === false) {
				throw new BadRequestException(
					`SUBSCRIPTION_PLAN_INACTIVE: the plan "${plan.code}" is not active, so no new subscription may be created from it.`
				);
			}
			if (current.currency && currency && current.currency !== currency) {
				throw new BadRequestException(
					`SUBSCRIPTION_CURRENCY_MISMATCH: the plan is priced in ${current.currency} and the request states ${currency}.`
				);
			}

			const subscription = await manager.save(
				Subscription,
				manager.create(Subscription, {
					planId: plan.id,
					customerId: input.customerId,
					originOrderId: input.originOrderId,
					paymentAccountHolderId: input.paymentAccountHolderId,
					paymentMethodTokenId: input.paymentMethodTokenId,
					status,
					quantity: normalizeDecimal(input.quantity, '1'),
					currentPeriodStart: period.start,
					currentPeriodEnd: period.end,
					// The next period a billing run bills is the one starting at `nextBillingAt`
					// (`billCycle`). Without a trial that is the opening period itself, whose cycle row is
					// written below: it was `period.end`, so the first run billed the second period and the
					// opening cycle stayed `PENDING` for good — the first period of every subscription was
					// free, and its setup fee landed on the second. A trial is different: its own period is
					// waived, and the first paid period is the one starting when the trial ends.
					nextBillingAt: trialDays > 0 ? period.end : period.start,
					billingCycleCount: 0,
					currency,
					// The row starts its optimistic lock at one, which is the value the column's own
					// `NOT NULL DEFAULT 1` gives it: stated here as well so the row carries its version
					// from the moment it exists, whichever ORM wrote it.
					version: 1,
					metadata,
					tenantId,
					organizationId
				} as Partial<Subscription>)
			);

			for (const line of prepared) {
				await manager.save(
					SubscriptionItem,
					manager.create(SubscriptionItem, {
						subscriptionId: subscription.id,
						variantId: line.variantId,
						quantity: line.quantity,
						unitPrice: line.unitPrice,
						position: line.position,
						metadata: line.metadata,
						tenantId,
						organizationId
					} as Partial<SubscriptionItem>)
				);
			}

			const gross = recurringAmount(prepared, currency);
			const { discount, net } = applyRecurringDiscount(gross, this.discountOf(plan, discountOverride));
			// A trial owes nothing, so its cycle row is written waived **and for zero** (doc 11 §10.4
			// step 4: "the first billing amount is zero, the billing row is written with
			// `status = 'WAIVED'` and `amount = 0`"). What the period would have cost is kept in the
			// metadata rather than in the amount, because a waived row carrying the recurring amount is
			// indistinguishable from revenue to anything that reads the amount without reading the
			// status first.
			const amount = trialDays > 0 ? Money.zero(currency).round().toStorageString() : net.toStorageString();
			const billing = await manager.save(
				SubscriptionBilling,
				manager.create(SubscriptionBilling, {
					subscriptionId: subscription.id,
					periodStart: period.start,
					periodEnd: period.end,
					amount,
					currency,
					status: trialDays > 0 ? SubscriptionBillingStatus.WAIVED : SubscriptionBillingStatus.PENDING,
					dueAt: period.start,
					paidAt: null,
					attemptCount: 0,
					metadata: {
						gross: gross.toStorageString(),
						discount: discount.toStorageString(),
						...(trialDays > 0 ? { trial: true } : {})
					},
					tenantId,
					organizationId
				} as Partial<SubscriptionBilling>)
			);

			await this.outbox.append(manager, {
				name: 'subscription.created',
				aggregateType: 'SUBSCRIPTION',
				aggregateId: subscription.id as ID,
				data: {
					subscriptionId: subscription.id,
					planId: subscription.planId,
					customerId: subscription.customerId,
					originOrderId: subscription.originOrderId ?? null,
					status: subscription.status,
					billingId: billing.id
				},
				tenantId,
				organizationId
			});

			return subscription;
		});

		return await this.findOneDetailed(created.id);
	}

	/*
	|--------------------------------------------------------------------------
	| Lifecycle
	|--------------------------------------------------------------------------
	*/

	/**
	 * Starts billing a pending subscription.
	 *
	 * The period is computed from the instant it is activated — or from the trial's end, when the
	 * trial has not run out yet — rather than from creation, so a subscription that sat pending for a
	 * week does not inherit a week of period it was never billed for.
	 *
	 * That period is the first one billed: `nextBillingAt` is its **start**, so the next billing run
	 * bills it (or, when it starts at a trial's end, bills it once the trial is over). It was the
	 * period's end, which made the first run bill the second period and left the first one free. The
	 * cycle row written at creation for the period the subscription would have started with moves to
	 * the activation's period, so it is the row that run settles rather than a `PENDING` cycle nothing
	 * ever bills. Activating does not charge anybody itself: billing stays with the billing run and the
	 * permission that drives it.
	 *
	 * @param id The subscription to activate.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The activated subscription.
	 * @throws BadRequestException when it is not pending.
	 */
	public async activate(id: ID, expectation: IVersionExpectation = ANY_VERSION): Promise<Subscription> {
		const subscription = await this.findOneScoped(id);

		if (subscription.status === SubscriptionStatus.ACTIVE) {
			return subscription;
		}

		this.assertStatus(subscription, [SubscriptionStatus.PENDING], 'activate');

		const plan = await this.planService.findOneScoped(subscription.planId);
		const cadence = this.planService.cadenceOf(plan);
		const now = new Date();
		const trialEndsAt = this.trialEndOf(subscription);
		const start = trialEndsAt && trialEndsAt.getTime() > now.getTime() ? trialEndsAt : now;
		const period = periodFrom(start, cadence);

		// One transaction, the claim first. The claim is the subscription's versioned write, predicated on
		// the row still being `PENDING`: its UPDATE takes the row lock, so a second activation that read
		// `PENDING` too waits on it and, once this one commits, matches nothing and is refused — before it
		// has moved anything. The opening cycle moves inside the same transaction, so no billing run sees
		// the subscription `ACTIVE` before its cycle is on the period the activation starts (a run that
		// reached it first would open its own row for that period, and the cycle could not follow), and a
		// refused claim leaves the cycle where the winner put it.
		await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
			// Read before the claim, which rewrites the period the opening cycle is found by.
			const opening = await this.openingCycleOn(subscription, manager);

			await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
				where: { ...currentScope(), status: SubscriptionStatus.PENDING },
				id,
				expectation,
				patch: {
					status: SubscriptionStatus.ACTIVE,
					currentPeriodStart: period.start,
					currentPeriodEnd: period.end,
					nextBillingAt: period.start
				}
			});

			await this.moveOpeningCycle(subscription, opening, period, manager);
		});

		await this.emit('subscription.activated', id, {
			subscriptionId: id,
			planId: subscription.planId,
			currentPeriodStart: period.start,
			currentPeriodEnd: period.end
		});

		return await this.findOneScoped(id);
	}

	/**
	 * Suspends billing.
	 *
	 * `pausedUntil` is the resume instant, and leaving it unset means the pause is indefinite. Either
	 * way the period is not consumed: the billing run skips a paused subscription, and resuming
	 * recomputes the next billing instant from the resume rather than back-dating it.
	 *
	 * @param id The subscription to pause.
	 * @param options Until when, and why.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The paused subscription.
	 * @throws BadRequestException when it is not active.
	 */
	public async pause(
		id: ID,
		options: { until?: Date; reason?: string } = {},
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<Subscription> {
		const subscription = await this.findOneScoped(id);

		this.assertStatus(subscription, [SubscriptionStatus.ACTIVE], 'pause');

		await commitVersionedUpdate<Subscription>(this, {
			where: currentScope(),
			id,
			expectation,
			patch: {
				status: SubscriptionStatus.PAUSED,
				pausedUntil: options.until ?? null
			}
		});

		await this.emit('subscription.paused', id, {
			subscriptionId: id,
			pausedUntil: options.until ?? null,
			reason: options.reason ?? null,
			pausedBy: RequestContext.currentUserId()
		});

		return await this.findOneScoped(id);
	}

	/**
	 * Resumes a paused subscription.
	 *
	 * The next billing instant is the later of now and the end of the period the customer already
	 * paid for, so a pause never refunds time and never charges twice for it. An opening period that
	 * was never billed was not paid for: it starts again at the resume, as an activation's does, and its
	 * cycle moves with it, so the first run bills it instead of the period after it.
	 *
	 * @param id The subscription to resume.
	 * @param at The instant to resume at; defaults to now, and is used by the billing run when a
	 * scheduled pause ends.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The resumed subscription.
	 * @throws BadRequestException when it is not paused.
	 */
	public async resume(id: ID, at?: Date, expectation: IVersionExpectation = ANY_VERSION): Promise<Subscription> {
		const now = at ?? new Date();

		// The calendar a resume writes is decided from the subscription as read, so the write is predicated on the version
		// it was read at (Copilot): predicated on whatever version the row holds when its statement runs, a resume that
		// read the calendar on a cycle being charged wrote that instant back over the calendar the cycle's finish had
		// moved meanwhile, and the next pass finished the cycle a second time. On that conflict the row is read again and
		// the calendar decided again.
		for (let attempt = 1; ; attempt += 1) {
			const subscription = await this.findOneScoped(id);

			this.assertStatus(subscription, [SubscriptionStatus.PAUSED], 'resume');

			try {
				const nextBillingAt = await this.resumeAsRead(subscription, now, this.readVersionPredicate(subscription, expectation));

				await this.emit('subscription.resumed', id, { subscriptionId: id, resumedAt: now, nextBillingAt });

				return await this.findOneScoped(id);
			} catch (error) {
				if (expectation.wildcard && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}
		}
	}

	/**
	 * Writes the resume of a paused subscription, decided from the subscription as read.
	 *
	 * @param subscription The subscription, as read.
	 * @param now The instant it resumes at.
	 * @param expectation The version the decision was read at, which the write is predicated on.
	 * @returns The next billing instant the resume wrote.
	 */
	private async resumeAsRead(subscription: Subscription, now: Date, expectation: IVersionExpectation): Promise<Date> {
		const id = subscription.id;

		if (this.owesOpeningPeriod(subscription)) {
			const plan = await this.planService.findOneScoped(subscription.planId);
			const cadence = this.planService.cadenceOf(plan);
			let nextBillingAt = now;
			// A charge still running has not recorded its order or attempt yet, so its cycle reads untouched;
			// the billing claim it holds on the period is what shows it. Read before the transaction (whose
			// connection a second read would otherwise wait on): no pass starts on a paused subscription, so
			// a pass that holds the claim now began before the pause.
			const charging = await this.chargeInFlight(subscription);

			// One transaction, as in `activate`: no run sees the subscription `ACTIVE` before its opening
			// cycle is on the period it now starts, and a refused claim moves nothing. While it is paused no
			// run touches the cycle, so it is read first and decides what the resume writes.
			await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
				const opening = await this.openingCycleOn(subscription, manager);
				const resumed = this.resumedCalendar(subscription, now, cadence, opening, charging);

				nextBillingAt = resumed.nextBillingAt;

				await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
					where: { ...currentScope(), status: SubscriptionStatus.PAUSED },
					id,
					expectation,
					patch: resumed.restart
						? {
								status: SubscriptionStatus.ACTIVE,
								pausedUntil: null,
								currentPeriodStart: resumed.restart.start,
								currentPeriodEnd: resumed.restart.end,
								nextBillingAt: resumed.restart.start
						  }
						: { status: SubscriptionStatus.ACTIVE, pausedUntil: null, nextBillingAt }
				});

				if (resumed.restart) {
					await this.moveOpeningCycle(subscription, opening, resumed.restart, manager);
				}
			});

			return nextBillingAt;
		}

		// An invoice still waiting for its payment keeps the subscription on its period (Q7-W4): resuming past it
		// would start a new period over the invoiced one, and bill the customer twice for the same time. So does a
		// charge of that period a pass has started or recorded and not finished (`calendarHeldByCycle`).
		const nextBillingAt = (await this.calendarHeldByCycle(subscription))
			? new Date(subscription.nextBillingAt as Date)
			: resumedNextBillingAt(subscription.currentPeriodEnd, now);

		await commitVersionedUpdate<Subscription>(this, {
			where: currentScope(),
			id,
			expectation,
			patch: {
				status: SubscriptionStatus.ACTIVE,
				pausedUntil: null,
				nextBillingAt
			}
		});

		return nextBillingAt;
	}

	/**
	 * Whether the subscription's current period is its opening one and nothing has billed it yet: it was
	 * never billed, and the next run bills the current period (from its start) rather than the one after it.
	 *
	 * @param subscription The subscription, as read.
	 * @returns True when the opening period is still owed.
	 */
	private owesOpeningPeriod(subscription: Subscription): boolean {
		if ((subscription.billingCycleCount ?? 0) > 0 || !subscription.nextBillingAt || !subscription.currentPeriodStart) {
			return false;
		}

		return new Date(subscription.nextBillingAt).getTime() <= new Date(subscription.currentPeriodStart).getTime();
	}

	/**
	 * The calendar a paused subscription resumes onto: the one rule `resume` writes and the upcoming-billing
	 * preview reads, so the preview cannot name a period the resume would not bill.
	 *
	 * Only a subscription that still owes its opening period is decided here; any other resumes onto
	 * `resumedNextBillingAt`. An untouched opening cycle restarts with the period. A settled one (paid, or waived) is a
	 * period already answered: like any paid period, it runs out before the next run bills. Any other was charged and
	 * awaits a retry: it keeps its period and its retry schedule — it cannot move (it records an attempt), and starting
	 * another period would leave it behind and open a new cycle that skips its retries — so resuming only lifts the
	 * pause. Moving the cycle of a running charge would let the returning charge settle a cycle on another period, so
	 * the period stays, as for a retry.
	 *
	 * @param subscription The paused subscription, as read; it owes its opening period.
	 * @param at The instant it resumes.
	 * @param cadence Its plan's period and interval.
	 * @param opening The cycle written for its current period, or null when the period has none.
	 * @param charging Whether a billing pass holds the claim on its current period.
	 * @returns The period the opening cycle restarts on (`restart`, null when it stays), and the next billing instant.
	 */
	private resumedCalendar(
		subscription: Subscription,
		at: Date,
		cadence: ISubscriptionCadence,
		opening: SubscriptionBilling | null,
		charging: boolean
	): { restart: ISubscriptionPeriod | null; nextBillingAt: Date } {
		const opened = new Date(subscription.currentPeriodStart as Date);

		if ((!opening || this.isUntouched(opening)) && !charging) {
			const period = periodFrom(at.getTime() > opened.getTime() ? at : opened, cadence);

			return { restart: period, nextBillingAt: period.start };
		}

		if (opening && (this.billingService.holdsDeferredCalendar(opening) || this.heldByCharge(opening))) {
			// Invoiced and waiting for its payment (Q7-W4): the period stays open, and its payment moves the calendar.
			// A cycle already paid whose payment was interrupted before it moved the calendar still holds it, and is
			// kept just the same: its retry is what moves the calendar. So does a charge of the opening period that is
			// under way, or recorded and not finished: the finish moves the calendar onto it (`finishCycle`).
			return { restart: null, nextBillingAt: new Date(subscription.nextBillingAt as Date) };
		}

		if (opening && RAISED_CYCLE_STATUSES.includes(opening.status)) {
			const periodEnd = new Date(subscription.currentPeriodEnd as Date);

			return { restart: null, nextBillingAt: periodEnd.getTime() > at.getTime() ? periodEnd : at };
		}

		return { restart: null, nextBillingAt: new Date(subscription.nextBillingAt as Date) };
	}

	/**
	 * Ends a subscription.
	 *
	 * Two cancellations, and the difference is which period the customer keeps. `immediate: false`
	 * lets the period already paid for run out and stops the next one; `immediate: true` stops
	 * billing now. Cancelling an expired or already cancelled subscription is a no-op that returns
	 * the row, because the outcome the caller wanted has already happened.
	 *
	 * @param id The subscription to cancel.
	 * @param options Why, and whether it ends now.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The cancelled subscription.
	 */
	public async cancel(
		id: ID,
		options: { reason?: string; immediate?: boolean } = {},
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<Subscription> {
		const now = new Date();
		let deferred = false;

		// Predicated on the version read, and read again on a race while the caller stated none: the metadata is written
		// from that read, so a write made between the read and this one — a change recorded (`reserveChange`), a credit
		// carried — is kept rather than written over.
		for (let attempt = 1; ; attempt += 1) {
			const subscription = await this.findOneScoped(id);

			if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status)) {
				return subscription;
			}

			deferred = !options.immediate && subscription.status === SubscriptionStatus.ACTIVE;

			try {
				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id,
					expectation: this.readVersionPredicate(subscription, expectation),
					patch: {
						status: deferred ? SubscriptionStatus.ACTIVE : SubscriptionStatus.CANCELED,
						canceledAt: now,
						cancelReason: options.reason ?? subscription.cancelReason,
						nextBillingAt: deferred ? subscription.nextBillingAt : null,
						pausedUntil: deferred ? subscription.pausedUntil : null,
						metadata: {
							...(subscription.metadata ?? {}),
							...(deferred ? { [CANCEL_AT_PERIOD_END]: true } : {})
						}
					}
				});

				break;
			} catch (error) {
				if (expectation.wildcard && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}
		}

		await this.emit('subscription.canceled', id, {
			subscriptionId: id,
			canceledAt: now,
			cancelReason: options.reason ?? null,
			immediate: !deferred,
			creditAmount: null
		});

		return await this.findOneScoped(id);
	}

	/**
	 * Withdraws a cancellation at the end of the period, so the subscription keeps billing (Q16 4).
	 *
	 * `cancel({ immediate: false })` leaves an active subscription running to the end of the period it paid for and
	 * records `cancelAtPeriodEnd`, which the billing run acts on. That key is the service's own (SEC-B-03, #10655): a
	 * caller's metadata can neither set nor erase it, so before this action a customer who changed their mind had no
	 * way back short of letting the subscription end and creating another. This clears the key and the cancellation
	 * it recorded (`canceledAt`, `cancelReason`); the period, the next billing instant and the rights stay as they
	 * were, because a deferred cancellation never moved them.
	 *
	 * A live subscription with no deferred cancellation is returned as it stands — the outcome the caller wanted has
	 * already happened. A cancellation that already took effect is not undone: the subscription is reactivated as a
	 * new one. The write is predicated on the version the read saw, so a billing run that ends the period between the
	 * read and the write is not overwritten: the action re-reads, finds the subscription cancelled and refuses.
	 *
	 * @param id The subscription.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The subscription, billing on.
	 * @throws BadRequestException when the subscription is already cancelled or expired.
	 */
	public async undoCancellation(id: ID, expectation: IVersionExpectation = ANY_VERSION): Promise<Subscription> {
		for (let attempt = 1; ; attempt += 1) {
			const subscription = await this.findOneScoped(id);

			this.assertLive(subscription);

			if (subscription.metadata?.[CANCEL_AT_PERIOD_END] !== true) {
				return subscription;
			}

			const predicate = this.readVersionPredicate(subscription, expectation);
			const metadata = Object.fromEntries(
				Object.entries(subscription.metadata ?? {}).filter(([key]) => key !== CANCEL_AT_PERIOD_END)
			);

			try {
				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id,
					expectation: predicate,
					patch: {
						canceledAt: null,
						cancelReason: null,
						metadata
					}
				});
			} catch (error) {
				// The row moved on between the read and the write — a billing pass, or another edit. The next read
				// decides again from the row as it now stands.
				if (predicate !== expectation && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}

			await this.emit('subscription.cancellation-undone', id, {
				subscriptionId: id,
				undoneAt: new Date(),
				undoneBy: RequestContext.currentUserId(),
				currentPeriodEnd: subscription.currentPeriodEnd ?? null,
				nextBillingAt: subscription.nextBillingAt ?? null
			});

			return await this.findOneScoped(id);
		}
	}

	/**
	 * Ends a subscription because it ran out rather than because somebody stopped it.
	 *
	 * Reaching the plan's cycle ceiling is the case this exists for, which is why `EXPIRED` and
	 * `CANCELED` are separate states: one of them was a decision.
	 *
	 * @param id The subscription to expire.
	 * @param reason Why it expired.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The expired subscription.
	 */
	public async expire(id: ID, reason?: string, expectation: IVersionExpectation = ANY_VERSION): Promise<Subscription> {
		const subscription = await this.findOneScoped(id);

		if (subscription.status === SubscriptionStatus.EXPIRED) {
			return subscription;
		}

		this.assertStatus(
			subscription,
			[SubscriptionStatus.PENDING, SubscriptionStatus.ACTIVE, SubscriptionStatus.PAUSED, SubscriptionStatus.FAILED],
			'expire'
		);

		await commitVersionedUpdate<Subscription>(this, {
			where: currentScope(),
			id,
			expectation,
			patch: {
				status: SubscriptionStatus.EXPIRED,
				nextBillingAt: null,
				pausedUntil: null
			}
		});

		await this.emit('subscription.expired', id, {
			subscriptionId: id,
			expiredAt: new Date(),
			reason: reason ?? null
		});

		return await this.findOneScoped(id);
	}

	/*
	|--------------------------------------------------------------------------
	| Plan and line changes, with proration
	|--------------------------------------------------------------------------
	*/

	/**
	 * Moves a subscription to another plan, settling the remainder of the current period.
	 *
	 * The arithmetic is stated once, in the cycle module: the unused share of the period is worth what
	 * the old plan charged for it, and costs what the new plan charges for the same window. The
	 * difference settles one of four ways — charged now through the order path, deferred as a credit
	 * on the next cycle, waived because it is smaller than the cost of taking it, or scheduled to
	 * apply from the next period with no money moving at all.
	 *
	 * The period boundaries are never rewritten by a change, which is what keeps the billing calendar
	 * stable and the arithmetic reproducible from the persisted rows alone.
	 *
	 * @param id The subscription to change.
	 * @param input The plan to move to, the quantity and when the change takes effect.
	 * @param expectation The version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 * @throws BadRequestException when the subscription is terminal, or when a charge is owed and the
	 * order capability is not registered.
	 */
	public async changePlan(
		id: ID,
		input: IChangeSubscriptionPlanInput,
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<ISubscriptionPlanChangeOutcome> {
		const subscription = await this.findOneScoped(id);

		this.assertLive(subscription);

		const plan = await this.planService.assertSubscribable(input.planId);

		// A subscription is billed in its plan's currency (`POST /subscriptions` refuses another, and a plan with live
		// subscriptions may not change it): its lines, prorations and carried credits are priced in it, so it moves
		// only to a plan priced in the same one.
		if (plan.currency && plan.currency !== subscription.currency) {
			throw new BadRequestException(
				`SUBSCRIPTION_CURRENCY_MISMATCH: the plan is priced in ${plan.currency} and the subscription is billed in ${subscription.currency}.`
			);
		}

		const existing = await this.itemService.findForSubscription(id);
		const prepared = await this.planLines(subscription, plan, existing, input.quantity);

		return await this.applyChange(
			subscription,
			{
				planId: plan.id,
				quantity: input.quantity,
				discountPercentage:
					plan.discountPercentage !== undefined && plan.discountPercentage !== null
						? String(plan.discountPercentage)
						: undefined,
				before: existing,
				after: prepared,
				effective: input.effective ?? 'IMMEDIATE',
				description: input.note ?? `Plan changed to ${plan.code}.`
			},
			expectation
		);
	}

	/**
	 * The recurring lines a subscription has on a plan it moves to, priced, written nowhere: the plan's own variant
	 * at the stated quantity, or — for a plan that delivers none — the subscription's lines at that quantity.
	 *
	 * @param subscription The subscription moving.
	 * @param plan The plan it moves to.
	 * @param existing Its recurring lines now.
	 * @param quantity The quantity the change states, when it states one.
	 * @returns The lines, in position order.
	 */
	private async planLines(
		subscription: Subscription,
		plan: SubscriptionPlan,
		existing: SubscriptionItem[],
		quantity?: DecimalString | number
	): Promise<IPricedLine[]> {
		const variantId = await this.planService.resolveVariantId(plan);
		const requested: ISubscriptionItemInput[] = variantId
			? [{ variantId, quantity: quantity ?? subscription.quantity }]
			: existing.map((row) => ({
					variantId: row.variantId,
					quantity: quantity ?? row.quantity,
					unitPrice: row.unitPrice,
					position: row.position
			  }));

		return await this.itemService.prepareItems(requested, subscription.currency, subscription.customerId);
	}

	/**
	 * Adds a recurring line mid-cycle and settles the remainder of the period.
	 *
	 * @param id The subscription to add the line to.
	 * @param item The line as the caller stated it.
	 * @param expectation The version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 */
	public async addItem(
		id: ID,
		item: ISubscriptionItemInput,
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<ISubscriptionPlanChangeOutcome> {
		const subscription = await this.findOneScoped(id);

		this.assertLive(subscription);

		const before = await this.linesToEdit(subscription);
		const prepared = await this.itemService.prepareItems(
			[
				...before.map((row) => ({
					variantId: row.variantId,
					quantity: row.quantity,
					unitPrice: row.unitPrice,
					position: row.position
				})),
				item
			],
			subscription.currency,
			subscription.customerId
		);

		return await this.applyChange(
			subscription,
			{
				before,
				after: prepared,
				effective: 'IMMEDIATE',
				description: `Recurring line added for variant ${item.variantId}.`
			},
			expectation
		);
	}

	/**
	 * Changes the quantity of one recurring line mid-cycle and settles the remainder of the period.
	 *
	 * @param id The subscription whose line is changing.
	 * @param variantId The variant whose line is changing.
	 * @param quantity The new quantity, as an exact decimal.
	 * @param expectation The version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 */
	public async changeItemQuantity(
		id: ID,
		variantId: ID,
		quantity: DecimalString | number,
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<ISubscriptionPlanChangeOutcome> {
		const subscription = await this.findOneScoped(id);

		this.assertLive(subscription);

		const before = await this.linesToEdit(subscription);

		if (!before.some((row) => row.variantId === variantId)) {
			throw new NotFoundException(
				`SUBSCRIPTION_ITEM_NOT_FOUND: subscription ${id} has no recurring line for variant ${variantId}.`
			);
		}

		const prepared = await this.itemService.prepareItems(
			before.map((row) => ({
				variantId: row.variantId,
				quantity: row.variantId === variantId ? quantity : row.quantity,
				unitPrice: row.unitPrice,
				position: row.position
			})),
			subscription.currency,
			subscription.customerId
		);

		return await this.applyChange(
			subscription,
			{
				before,
				after: prepared,
				effective: 'IMMEDIATE',
				description: `Recurring quantity changed for variant ${variantId}.`
			},
			expectation
		);
	}

	/**
	 * Removes a recurring line mid-cycle and settles the remainder of the period.
	 *
	 * @param id The subscription whose line is being removed.
	 * @param variantId The variant whose line is being removed.
	 * @param expectation The version the caller read the subscription at.
	 * @returns What the change decided and what it settled.
	 */
	public async removeItem(
		id: ID,
		variantId: ID,
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<ISubscriptionPlanChangeOutcome> {
		const subscription = await this.findOneScoped(id);

		this.assertLive(subscription);

		const before = await this.linesToEdit(subscription);

		if (!before.some((row) => row.variantId === variantId)) {
			throw new NotFoundException(
				`SUBSCRIPTION_ITEM_NOT_FOUND: subscription ${id} has no recurring line for variant ${variantId}.`
			);
		}

		if (before.length <= 1) {
			throw new BadRequestException(
				'SUBSCRIPTION_LAST_ITEM: a subscription must keep at least one recurring line; pause or cancel it instead of emptying it.'
			);
		}

		const prepared = await this.itemService.prepareItems(
			before
				.filter((row) => row.variantId !== variantId)
				.map((row) => ({
					variantId: row.variantId,
					quantity: row.quantity,
					unitPrice: row.unitPrice,
					position: row.position
				})),
			subscription.currency,
			subscription.customerId
		);

		return await this.applyChange(
			subscription,
			{
				before,
				after: prepared,
				effective: 'IMMEDIATE',
				description: `Recurring line removed for variant ${variantId}.`
			},
			expectation
		);
	}

	/*
	|--------------------------------------------------------------------------
	| Billing
	|--------------------------------------------------------------------------
	*/

	/** Read the same start the preview and bill paths use, including a due pause's resume. */
	public async billingRunPeriodStart(subscription: Subscription, asOf: Date): Promise<Date> {
		let calendar: ICycleCalendar = subscription;
		if (subscription.status === SubscriptionStatus.PAUSED) {
			const plan = await this.planService.findOneScoped(subscription.planId);
			calendar = await this.resumedCalendarAt(subscription, asOf, this.planService.cadenceOf(plan));
		}
		return new Date(calendar.nextBillingAt ?? calendar.currentPeriodEnd ?? asOf);
	}

	/** A crash can separate a committed charge from the step's checkpoint. Never claim the successor cycle. */
	private async previousRunCycle(
		subscription: Subscription,
		run: { operationId: ID; periodStart: Date }
	): Promise<ISubscriptionBillingOutcome> {
		const original = await this.billingService.findByPeriod(subscription.id, run.periodStart);
		if (original) {
			return {
				...this.raisedCycleOutcome(subscription, original),
				replayed: original.operationId !== run.operationId,
				nextRetryAt: original.nextRetryAt ?? undefined
			};
		}
		return this.outcome(subscription, {
			status: SubscriptionBillingStatus.PENDING,
			replayed: true,
			periodStart: run.periodStart,
			message: 'The selected period is no longer current. This run cannot bill another period.'
		});
	}

	/**
	 * Bills one cycle for one subscription.
	 *
	 * The cycle is identified by the period it covers, which is derived from the subscription's own
	 * calendar: the next billing instant while it is billing, and the end of the last settled period
	 * when it is in dunning. Deriving it rather than accepting it is what makes a retry land on the
	 * same row as the attempt it is retrying.
	 *
	 * @param id The subscription to bill.
	 * @param options The instant to bill against, and whether an operator asked for it — a manual
	 * attempt ignores the dunning schedule, which is what makes "retry this now" possible. A billing run also states
	 * `dueOnly`: only a cycle due by that instant is billed (FR-59).
	 * @param expectation The version the caller read the subscription at. The cycle spends it on the
	 * first write it makes to the subscription — a resume, a cancellation, an expiry or the cycle's own
	 * record — because the subscription's version moves with that write and the version the caller
	 * stated no longer exists afterwards.
	 * @returns What the cycle did.
	 */
	public async billCycle(
		id: ID,
		options: { asOf?: Date; manual?: boolean; dueOnly?: boolean; run?: { operationId: ID; periodStart: Date } } = {},
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<ISubscriptionBillingOutcome> {
		const now = options.asOf ?? new Date();
		let subscription = await this.findOneScoped(id);
		const run = options.run;
		if (run && (await this.billingRunPeriodStart(subscription, now)).getTime() !== run.periodStart.getTime()) {
			return this.previousRunCycle(subscription, run);
		}

		// Every subscription write this cycle makes is predicated through this reader, so exactly one of
		// them — whichever runs first — carries the version the caller stated.
		const spend = spendableExpectation(expectation);

		if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status)) {
			return this.outcome(subscription, {
				status: SubscriptionBillingStatus.PENDING,
				replayed: false,
				message: `A subscription in status "${subscription.status}" is not billed.`
			});
		}

		if (subscription.status === SubscriptionStatus.PAUSED) {
			const until = subscription.pausedUntil ? new Date(subscription.pausedUntil) : null;

			if (!until || until.getTime() > now.getTime()) {
				return this.outcome(subscription, {
					status: SubscriptionBillingStatus.PENDING,
					replayed: false,
					message: 'The subscription is paused, so the period is not consumed and nothing is billed.'
				});
			}

			await this.resume(id, now, spend());
			subscription = await this.findOneScoped(id);
		}

		for (let attempt = 1; subscription.metadata?.[CANCEL_AT_PERIOD_END] === true; attempt += 1) {
			const periodEnd = subscription.currentPeriodEnd ? new Date(subscription.currentPeriodEnd) : now;

			if (periodEnd.getTime() > now.getTime()) {
				break;
			}

			// The cancellation is predicated on the version that showed the marker (Greptile on #10862). Predicated on
			// whatever version the row holds when its statement runs, it landed after an `undoCancellation` that had
			// cleared the marker in between — the customer was told the cancellation was withdrawn and still lost the
			// subscription. On that conflict the row is read again and decided again: an undone cancellation is billed.
			const stated = spend();

			try {
				const canceled = await this.cancel(
					id,
					{
						reason: subscription.cancelReason ?? 'Cancelled at the end of the period.',
						immediate: true
					},
					this.readVersionPredicate(subscription, stated)
				);

				return this.outcome(canceled, {
					status: SubscriptionBillingStatus.PENDING,
					replayed: false,
					message: 'The subscription was cancelled at the end of the period it had already paid for.'
				});
			} catch (error) {
				if (stated.wildcard && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					subscription = await this.findOneScoped(id);
					continue;
				}

				throw error;
			}
		}

		if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status)) {
			// Read again above and found ended by another writer meanwhile: nothing is billed.
			return this.outcome(subscription, {
				status: SubscriptionBillingStatus.PENDING,
				replayed: false,
				message: `A subscription in status "${subscription.status}" is not billed.`
			});
		}

		const plan = await this.planService.findOneScoped(subscription.planId);
		const cadence = this.planService.cadenceOf(plan);

		if (plan.maxBillingCycles !== undefined && plan.maxBillingCycles !== null && subscription.billingCycleCount >= plan.maxBillingCycles) {
			const expired = await this.expire(id, 'MAX_BILLING_CYCLES_REACHED', spend());

			return this.outcome(expired, {
				status: SubscriptionBillingStatus.PENDING,
				replayed: false,
				message: `The plan bills at most ${plan.maxBillingCycles} cycles, which the subscription has now used.`
			});
		}

		const period = nextCyclePeriod(subscription, cadence, now);
		// Resume and cancellation races above can replace the original subscription snapshot.
		if (run && period.start.getTime() !== run.periodStart.getTime()) {
			return this.previousRunCycle(subscription, run);
		}

		if (options.dueOnly) {
			// The run chose the subscription by the cycle due at its instant. Another pass may have billed that cycle since,
			// or a resume moved the calendar onto a period already paid for: the period read now is then still ahead, and
			// the run leaves it for its date.
			const notDue = billingRunRefusalOf({ billingDate: cycleBillingDate(period.start) }, now);

			if (notDue) {
				return this.outcome(subscription, {
					status: SubscriptionBillingStatus.PENDING,
					replayed: false,
					periodStart: period.start,
					periodEnd: period.end,
					message: notDue.message
				});
			}
		}

		const key = `${subscription.id}:${period.start.toISOString()}`;

		const claim = await this.idempotencyService.claim({
			scope: BILLING_SCOPE,
			key,
			requestHash: this.hash({ subscriptionId: subscription.id, periodStart: period.start.toISOString(), amount: 'period' }),
			resourceType: 'subscription_billing'
		});

		if (claim.outcome === IdempotencyOutcome.REPLAYED) {
			// A key completed on a cycle the run charged but never finished — a build before this one replayed such a
			// cycle as settled — leaves the subscription on that cycle's period for good, and every pass replays the key.
			// The finish is once-only on its own (`finishCycle`), so it is run here without the key, charging nothing.
			const charged = await this.billingService.findByPeriod(subscription.id, period.start);

			if (charged && this.leftUnfinished(charged)) {
				return await this.finishCycle(subscription.id, charged.id, await this.owedBookkeepingOf(charged), {
					expectation: spend(),
					replayed: !run || charged.operationId !== run.operationId
				});
			}

			return {
				...(claim.response?.body as unknown as ISubscriptionBillingOutcome),
				subscriptionId: subscription.id,
				replayed: !run || charged?.operationId !== run.operationId
			};
		}

		if (claim.outcome === IdempotencyOutcome.REUSED_KEY) {
			throw new BadRequestException(
				'SUBSCRIPTION_BILL_KEY_REUSED: this cycle was already billed under a different request, so it cannot be billed again.'
			);
		}

		if (claim.outcome === IdempotencyOutcome.IN_FLIGHT) {
			return this.outcome(subscription, {
				status: SubscriptionBillingStatus.PENDING,
				replayed: false,
				periodStart: period.start,
				periodEnd: period.end,
				message: 'Another billing pass holds this period and is still working.'
			});
		}

		const outcome = await this.executeCycle(subscription, plan, period, now, options.manual === true, spend(), run?.operationId);

		if (RAISED_CYCLE_STATUSES.includes(outcome.status)) {
			// Only a settled cycle completes its key. A failed cycle leaves the claim in progress so the
			// dunning schedule's next attempt can take it over rather than being answered with the
			// failure it is trying to recover from.
			await this.idempotencyService.complete(claim.record, {
				responseStatus: 200,
				responseBody: outcome as unknown as Record<string, unknown>,
				resourceType: 'subscription_billing',
				resourceId: outcome.billingId
			});
		}

		return outcome;
	}

	/**
	 * Previews the next billing of one subscription, writing nothing.
	 *
	 * The amount is the one `billCycle` would bill, because it is computed by the same function —
	 * `priceCycle`, over the same recurring lines, currency and discount rule — and the period is the
	 * same one, because it is derived by the same functions from the calendar the cycle would see:
	 * `nextCyclePeriod`, and for a paused subscription the rule `resume` writes (`resumedNextBillingAt`,
	 * or `resumedCalendar` while its opening period is owed). Nothing is claimed, created, appended or
	 * emitted: no idempotency key, no billing row, no adjustment, no order and no event, so asking costs
	 * nothing and changes nothing.
	 *
	 * Only what a billing run bills has an upcoming billing: the run takes an active subscription when its
	 * billing instant comes, a paused one when its pause runs out, and a pending one inside its trial when
	 * the trial ends (`findDue`). A cancelled, expired or failed subscription, a pending one nobody has
	 * activated, and an indefinite pause answer null. The cycle's own gates are then read at the instant
	 * the run would bill it rather than acted on: one whose plan's cycle ceiling is reached, one cancelled
	 * at the end of a period that has ended by then, and one whose period is already settled bill nothing,
	 * and the answer is null. A period whose charge failed is billed when the dunning schedule's next
	 * attempt comes, not before (`executeCycle` waits for the cycle row's `nextRetryAt`), so that attempt is
	 * the instant the gates are read at and the billing instant answered; once the schedule is spent the
	 * subscription is `FAILED`, no run takes it, and the answer is null. A subscription with no recurring
	 * lines is refused exactly as `billCycle` refuses it.
	 *
	 * @param id The subscription.
	 * @param now The instant the question is asked.
	 * @returns The next billing, or null when the subscription will not bill again as it stands.
	 * @throws NotFoundException when the subscription is not the caller's.
	 * @throws BadRequestException when it has no recurring lines to price.
	 */
	public async previewNextBilling(id: ID, now: Date = new Date()): Promise<ISubscriptionUpcomingBilling | null> {
		const subscription = await this.findOneScoped(id);
		const paused = subscription.status === SubscriptionStatus.PAUSED;
		const billable =
			subscription.status === SubscriptionStatus.ACTIVE ||
			(paused && !!subscription.pausedUntil) ||
			(subscription.status === SubscriptionStatus.PENDING && !!this.trialEndOf(subscription));

		if (!billable || (!paused && !subscription.nextBillingAt)) {
			return null;
		}

		const plan = await this.planService.findOneScoped(subscription.planId);
		const cadence = this.planService.cadenceOf(plan);
		// The run bills it when its billing instant (or the end of its pause) comes, or at once when that has passed.
		const due = new Date((paused ? subscription.pausedUntil : subscription.nextBillingAt) as Date);
		let runsAt = due.getTime() > now.getTime() ? due : now;
		let calendar: ICycleCalendar = subscription;

		if (paused) {
			calendar = await this.resumedCalendarAt(subscription, runsAt, cadence);
		}

		const period = nextCyclePeriod(calendar, cadence, runsAt);
		const existing = await this.billingService.findByPeriod(subscription.id, period.start);
		const settled = !!existing && RAISED_CYCLE_STATUSES.includes(existing.status);
		// A charge of this period that failed and awaits the dunning schedule's next attempt: no run charges the
		// period before that attempt (`executeCycle`), so it is billed at the retry, and every gate below is read
		// there. A spent schedule never reaches this: the last failure moved the subscription to `FAILED`.
		const retryAt = !settled && existing?.nextRetryAt ? new Date(existing.nextRetryAt) : null;

		if (retryAt && retryAt.getTime() > runsAt.getTime()) {
			runsAt = retryAt;
		}

		if (subscription.metadata?.[CANCEL_AT_PERIOD_END] === true) {
			// `billCycle` cancels instead of billing when the period it was cancelled at has ended by the time it runs.
			const periodEnd = calendar.currentPeriodEnd ? new Date(calendar.currentPeriodEnd) : runsAt;

			if (periodEnd.getTime() <= runsAt.getTime()) {
				return null;
			}
		}

		if (
			plan.maxBillingCycles !== undefined &&
			plan.maxBillingCycles !== null &&
			subscription.billingCycleCount >= plan.maxBillingCycles
		) {
			return null;
		}

		const items = await this.itemService.findForSubscription(subscription.id);

		if (!items.length) {
			throw new BadRequestException(
				'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines, so its cycle cannot be priced.'
			);
		}

		if (settled) {
			// The cycle answers a settled period with the row it already has, and bills nothing.
			return null;
		}

		const { opensOn, periodEnd } = await this.openingOf(subscription, plan, items, period);

		// A retry prices the lines as they stand when it runs, exactly as a first attempt does, rather than
		// charging what the failed attempt recorded — so the preview prices them now, with the same function.
		const { net } = priceCycle({ ...opensOn, currency: subscription.currency });

		return {
			subscriptionId: subscription.id,
			amount: net.toStorageString(),
			currency: subscription.currency,
			periodStart: period.start,
			periodEnd,
			nextBillingAt: retryAt ?? period.start
		};
	}

	/**
	 * The calendar a paused subscription bills on once the cycle running at `runsAt` resumes it: the rule `resume`
	 * writes, read without writing it.
	 *
	 * @param subscription The paused subscription, as read.
	 * @param runsAt The instant the cycle runs at.
	 * @param cadence Its plan's period and interval.
	 * @returns The next billing instant and the end of the period already paid for, as the resume leaves them.
	 */
	private async resumedCalendarAt(
		subscription: Subscription,
		runsAt: Date,
		cadence: ISubscriptionCadence
	): Promise<ICycleCalendar> {
		// The cycle resumes it first, and bills the calendar the resume writes.
		if (this.owesOpeningPeriod(subscription)) {
			const charging = await this.chargeInFlight(subscription);
			const opening = await this.billingService.findByPeriod(subscription.id, new Date(subscription.currentPeriodStart));
			const resumed = this.resumedCalendar(subscription, runsAt, cadence, opening, charging);

			return {
				nextBillingAt: resumed.nextBillingAt,
				currentPeriodEnd: resumed.restart?.end ?? subscription.currentPeriodEnd
			};
		}

		return {
			nextBillingAt: (await this.calendarHeldByCycle(subscription))
				? new Date(subscription.nextBillingAt as Date)
				: resumedNextBillingAt(subscription.currentPeriodEnd, runsAt),
			currentPeriodEnd: subscription.currentPeriodEnd
		};
	}

	/**
	 * What the cycle opening a period prices, read without writing anything: the cycle applies the change scheduled
	 * for the period before pricing it (`applyScheduledChange`), so this is what that change makes of the subscription.
	 *
	 * @param subscription The subscription, as read.
	 * @param plan The plan it is on.
	 * @param items Its recurring lines.
	 * @param period The period the cycle opens.
	 * @returns The lines, plan and metadata the period is priced on, the period's end on that plan, and the change
	 * scheduled for the period, when there is one.
	 */
	private async openingOf(
		subscription: Subscription,
		plan: SubscriptionPlan,
		items: ReadonlyArray<Pick<ISubscriptionItem, 'quantity' | 'unitPrice'>>,
		period: ISubscriptionPeriod
	): Promise<{
		opensOn: {
			items: ReadonlyArray<Pick<ISubscriptionItem, 'quantity' | 'unitPrice'>>;
			plan: SubscriptionPlan;
			metadata?: Record<string, unknown>;
		};
		periodEnd: Date;
		scheduled: Awaited<ReturnType<SubscriptionService['scheduledChangeAt']>>;
	}> {
		const scheduled = await this.scheduledChangeAt(subscription, period.start);
		const opensOn =
			scheduled?.items && !scheduled.refused
				? { items: scheduled.items, plan: scheduled.plan ?? plan, metadata: scheduled.metadata }
				: { items, plan, metadata: subscription.metadata };
		const periodEnd =
			scheduled?.plan && !scheduled.refused
				? periodFrom(period.start, this.planService.cadenceOf(scheduled.plan)).end
				: period.end;

		return { opensOn, periodEnd, scheduled };
	}

	/**
	 * What a billing run as of `asOf` does with one subscription, read without writing anything: the decision
	 * `billCycle` takes at that instant and, for a cycle it bills, the period, the plan and the amount.
	 *
	 * The gates are `billCycle`'s, in its order, read rather than acted on: an ended subscription and an indefinite pause
	 * are skipped, a pause that runs out later holds it, a pause that has run out resumes it first on the calendar
	 * `resume` writes, a cancellation at the end of a period that has ended cancels it, and the plan's cycle ceiling
	 * expires it. The period is the one the cycle opens: a settled one is skipped, or held while its invoice is open and
	 * holds the calendar; a subscription without recurring lines fails as `executeCycle` refuses it; a charge that failed
	 * is held until the dunning schedule's next attempt; an attempt whose outcome was never recorded bills what it froze.
	 * Anything else is priced by `priceCycle` on the plan and lines the period opens on once the change scheduled for it
	 * is settled, as the upcoming-billing preview prices it, and billed. A cycle the run could not charge fails instead,
	 * with the code the run records for it (`chargeRefusalOf`): no order capability, or, for an attempt the run makes
	 * anew, no payer that may be charged, asked after the pricing as the run asks it. A line to bill says the run reaches
	 * the order path, not that the provider accepts the charge.
	 *
	 * @param subscription The subscription, as read.
	 * @param asOf The instant the run bills at.
	 * @returns The run's line for it.
	 */
	public async explainCycleAt(subscription: Subscription, asOf: Date): Promise<ISubscriptionBillingRunLine> {
		const line: ISubscriptionBillingRunLine = {
			subscriptionId: subscription.id,
			customerId: subscription.customerId,
			decision: SubscriptionBillingRunDecision.BILL
		};
		const ended = [SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status);

		if (ended) {
			return {
				...line,
				decision: SubscriptionBillingRunDecision.SKIP,
				reason: 'SUBSCRIPTION_ENDED',
				message: `A subscription in status "${subscription.status}" is not billed.`
			};
		}

		const paused = subscription.status === SubscriptionStatus.PAUSED;

		if (paused) {
			const stillPaused = this.stillPausedAt(subscription, asOf);

			if (stillPaused) {
				return { ...line, ...stillPaused };
			}

			line.resumes = true;
		}

		const plan = await this.planService.findOneScoped(subscription.planId);
		const cadence = this.planService.cadenceOf(plan);
		let calendar: ICycleCalendar = subscription;

		if (paused) {
			calendar = await this.resumedCalendarAt(subscription, asOf, cadence);
		}

		if (subscription.metadata?.[CANCEL_AT_PERIOD_END] === true) {
			const periodEnd = calendar.currentPeriodEnd ? new Date(calendar.currentPeriodEnd) : asOf;

			if (periodEnd.getTime() <= asOf.getTime()) {
				return {
					...line,
					decision: SubscriptionBillingRunDecision.CANCEL,
					reason: 'SUBSCRIPTION_CANCELED_AT_PERIOD_END',
					message: 'The subscription is cancelled at the end of the period it already paid for.'
				};
			}
		}

		if (this.cycleCeilingReached(subscription, plan)) {
			return {
				...line,
				decision: SubscriptionBillingRunDecision.EXPIRE,
				reason: 'MAX_BILLING_CYCLES_REACHED',
				message: `The plan bills at most ${plan.maxBillingCycles} cycles, which the subscription has used.`
			};
		}

		const period = nextCyclePeriod(calendar, cadence, asOf);
		const cycle = {
			...line,
			periodStart: period.start,
			periodEnd: period.end,
			billingDate: cycleBillingDate(period.start)
		};
		const notDue = billingRunRefusalOf({ billingDate: cycle.billingDate }, asOf);

		if (notDue) {
			// A pause that ran out resumes onto the end of the period already paid for, which may still be ahead: the run
			// resumes the subscription and leaves that cycle for its date (`billCycle`'s `dueOnly`).
			return {
				...cycle,
				decision: SubscriptionBillingRunDecision.SKIP,
				reason: notDue.reason,
				message: notDue.message
			};
		}

		const existing = await this.billingService.findByPeriod(subscription.id, period.start);

		if (existing && RAISED_CYCLE_STATUSES.includes(existing.status)) {
			return { ...cycle, ...this.settledPeriodOf(existing) };
		}

		const items = await this.itemService.findForSubscription(subscription.id);

		if (!items.length) {
			return {
				...cycle,
				decision: SubscriptionBillingRunDecision.FAIL,
				reason: 'SUBSCRIPTION_ITEMS_REQUIRED',
				message: 'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines, so its cycle cannot be priced.'
			};
		}

		const retryAt = this.pendingRetryOf(existing, asOf);

		if (retryAt) {
			return {
				...cycle,
				decision: SubscriptionBillingRunDecision.HOLD,
				reason: 'SUBSCRIPTION_RETRY_PENDING',
				message: `The charge of this period failed; the dunning schedule tries it again on ${retryAt.toISOString()}.`,
				billingDate: retryAt
			};
		}

		const resent = this.unrecordedAttemptOf(existing);

		if (resent) {
			// The pass resends that attempt's request as it was frozen (`executeCycle`), whatever the lines say now.
			const frozen = {
				...cycle,
				planId: subscription.planId,
				periodStart: resent.request.periodStart,
				periodEnd: resent.request.periodEnd
			};
			const unraised = await this.chargeRefusalOf(subscription, true);

			if (unraised) {
				return this.unchargedLineOf(frozen, unraised);
			}

			return { ...frozen, amount: resent.request.amount, currency: resent.request.currency };
		}

		const { opensOn, periodEnd, scheduled } = await this.openingOf(subscription, plan, items, period);
		const { net } = priceCycle({ ...opensOn, currency: subscription.currency });
		const opened: ISubscriptionBillingRunLine = { ...cycle, planId: opensOn.plan.id, periodEnd };

		if (scheduled) {
			opened.planChange = {
				planId: scheduled.change.planId,
				applies: !scheduled.refused,
				refusal: scheduled.refused
			};
		}

		// The run settles the change scheduled for the period and prices the cycle before it asks who pays
		// (`executeCycle`). So a cycle that cannot be priced fails as that, and a cycle that cannot be charged still says
		// which plan its period opens on and which change the run settles on the way.
		const uncharged = await this.chargeRefusalOf(subscription, false);

		if (uncharged) {
			return this.unchargedLineOf(opened, uncharged);
		}

		return { ...opened, amount: net.toStorageString(), currency: subscription.currency };
	}

	/**
	 * Why a run could not charge a cycle it would otherwise bill, read without charging or writing anything: the
	 * refusals `raiseCycleOrder` records as the cycle's failed attempt before it calls the order path, in its order.
	 * Without the order capability no cycle raises its order. An attempt whose outcome was never recorded is resent as
	 * it was frozen, payer included, so the payer is asked about only for an attempt the run makes anew: a subscription
	 * that remembers no payment method, or whose remembered payer may not be charged, fails with the code the run
	 * records (`resolvePayer`, which reads and never writes) and enters dunning. A charge the provider declines is not
	 * foreseen here: only the run makes it.
	 *
	 * @param subscription The subscription, as read.
	 * @param resends True when the run resends an attempt it froze instead of making one.
	 * @returns The refusal's code and message, or null when the run reaches the order path.
	 */
	private async chargeRefusalOf(
		subscription: Subscription,
		resends: boolean
	): Promise<{ code: string; message: string } | null> {
		if (!this.orderGateway) {
			return { ...ORDER_GATEWAY_UNAVAILABLE };
		}

		if (resends) {
			return null;
		}

		const payer = await this.resolvePayer(subscription);

		return payer.refusal ?? null;
	}

	/**
	 * @param cycle The cycle's line, with the period the run opens, the plan it opens on and the change scheduled for it.
	 * @param refusal Why the run could not charge it (`chargeRefusalOf`).
	 * @returns The line of a cycle the run fails: the run settles the change scheduled for the period, writes the cycle,
	 * records the refusal as its failed attempt and moves the dunning on; the preview only says so, with no amount,
	 * since none is billed.
	 */
	private unchargedLineOf(
		cycle: ISubscriptionBillingRunLine,
		refusal: { code: string; message: string }
	): ISubscriptionBillingRunLine {
		return {
			...cycle,
			decision: SubscriptionBillingRunDecision.FAIL,
			reason: refusal.code,
			message: refusal.message
		};
	}

	/**
	 * @param subscription A paused subscription.
	 * @param asOf The instant the run bills at.
	 * @returns What the run does while the pause lasts, or null when it has run out and the run resumes it.
	 */
	private stillPausedAt(
		subscription: Subscription,
		asOf: Date
	): Pick<ISubscriptionBillingRunLine, 'decision' | 'reason' | 'message' | 'billingDate'> | null {
		if (!subscription.pausedUntil) {
			return {
				decision: SubscriptionBillingRunDecision.SKIP,
				reason: 'SUBSCRIPTION_PAUSED',
				message: 'The subscription is paused until someone resumes it, so nothing is billed.'
			};
		}

		const until = new Date(subscription.pausedUntil);

		if (until.getTime() > asOf.getTime()) {
			return {
				decision: SubscriptionBillingRunDecision.HOLD,
				reason: 'SUBSCRIPTION_PAUSED',
				message: `The subscription is paused until ${until.toISOString()}; a run from then bills it.`,
				billingDate: until
			};
		}

		return null;
	}

	/**
	 * @param subscription The subscription.
	 * @param plan The plan it is on.
	 * @returns True when the plan bills at most so many cycles and the subscription has used them.
	 */
	private cycleCeilingReached(subscription: Subscription, plan: SubscriptionPlan): boolean {
		const ceiling = plan.maxBillingCycles;

		if (ceiling === undefined || ceiling === null) {
			return false;
		}

		return subscription.billingCycleCount >= ceiling;
	}

	/**
	 * @param existing The cycle that settled the period.
	 * @returns Held while its invoice is open and holds the calendar, which the payment moves on (Q7-W4); skipped
	 * otherwise, because the cycle answers a settled period with the row it has.
	 */
	private settledPeriodOf(
		existing: SubscriptionBilling
	): Pick<ISubscriptionBillingRunLine, 'decision' | 'reason' | 'message'> {
		const invoiceOpen =
			existing.status === SubscriptionBillingStatus.INVOICED && this.billingService.holdsDeferredCalendar(existing);

		if (invoiceOpen) {
			return { ...INVOICE_OPEN_HOLD };
		}

		return {
			decision: SubscriptionBillingRunDecision.SKIP,
			reason: 'SUBSCRIPTION_PERIOD_SETTLED',
			message: 'The period is already settled, so nothing is billed again.'
		};
	}

	/**
	 * @param existing The cycle an earlier attempt wrote for the period, when there is one.
	 * @param asOf The instant the run bills at.
	 * @returns The dunning schedule's next attempt when it is still ahead, as `executeCycle` waits for it; else null.
	 */
	private pendingRetryOf(existing: SubscriptionBilling | null, asOf: Date): Date | null {
		if (!existing?.nextRetryAt) {
			return null;
		}

		const retryAt = new Date(existing.nextRetryAt);

		if (retryAt.getTime() <= asOf.getTime()) {
			return null;
		}

		return retryAt;
	}

	/**
	 * @param existing The cycle an earlier attempt wrote for the period, when there is one.
	 * @returns The attempt it froze and never recorded the outcome of, which the next pass resends; else null.
	 */
	private unrecordedAttemptOf(existing: SubscriptionBilling | null): IFrozenAttempt | null {
		if (!existing) {
			return null;
		}

		const attempt = (existing.attemptCount ?? 0) + 1;

		return this.billingService.frozenAttemptOf(existing, attempt);
	}

	/**
	 * Runs one billing pass.
	 *
	 * The pass examines every subscription whose billing instant has passed, every paused subscription
	 * whose pause has run out, and — when an operator names one — that subscription alone. Each of
	 * them is billed through `billCycle`, so a manual run and a scheduled run are the same code with
	 * the same idempotency and the same dunning.
	 *
	 * @param options The instant to run against, how many subscriptions one pass may take, and an
	 * optional single subscription to restrict the pass to.
	 * @returns What the pass did.
	 */
	public async runBilling(
		options: { asOf?: Date; limit?: number; subscriptionId?: ID } = {}
	): Promise<ISubscriptionBillingRunOutcome> {
		const now = options.asOf ?? new Date();
		const limit = billingRunLimitOf(options.limit);

		if (!options.subscriptionId) {
			await this.recoverAbandonedChanges(limit);
		}

		const due = options.subscriptionId
			? [await this.findOneScoped(options.subscriptionId)]
			: await this.findDue(now, limit);

		const results: ISubscriptionBillingOutcome[] = [];
		let billed = 0;
		let failed = 0;
		let skipped = 0;

		for (const subscription of due) {
			let outcome: ISubscriptionBillingOutcome;

			try {
				outcome = await this.billCycle(subscription.id, { asOf: now });
			} catch (error) {
				// One subscription that cannot be billed must not abandon the pass: the rest of the
				// tenants' due cycles are owed their attempt, and the failure is reported as this
				// subscription's outcome rather than as the run's.
				outcome = failedBillingOutcomeOf(subscription.id, error);
			}

			results.push(outcome);

			const tally = billingRunTallyOf(outcome);

			if (tally === 'billed') {
				billed++;
			} else if (tally === 'failed') {
				failed++;
			} else {
				skipped++;
			}
		}

		return { examined: due.length, billed, failed, skipped, results };
	}

	/**
	 * Recovers the mid-cycle changes abandoned with a plan reserved: a change whose apply kept losing and was not
	 * repeated, one whose release could not be written, one whose request stopped. Each holds its target plan against
	 * every plan update (`SubscriptionPlanService.hasLiveSubscriptions`) until it is resolved, and nothing else resolves
	 * it unless the subscription is changed again, so every billing pass looks for them, by the reservation's index.
	 *
	 * A record past {@link CHANGE_INTENT_LEASE_MS} is resolved as a change meeting it resolves it
	 * (`resolveAbandonedChange`): applied when its settlement was made or is made again under its own key; recorded for
	 * reversal and announced when nothing can tell, its record and reservation cleared in the same versioned write; cleared
	 * when it moved nothing. A record still inside the lease is left to the request settling it. One
	 * that cannot be recovered is logged and left for the next pass; it never stops the billing.
	 *
	 * Every reserving subscription is looked at, page by page in id order: reservations exist only while changes are in
	 * flight, so they are few, and a page that took only the first ones would let a row that keeps failing (or keeps
	 * settling) hold the place of a paid change behind it on every pass.
	 *
	 * **Only in an organization's scope.** The claims a settlement was made under, the lines a change writes and the
	 * events it appends are all the request's tenant's and organization's (`IdempotencyService` reads by the credential;
	 * a new line and an event take the context's), so a pass run without both — a tenant-wide or scheduled one — could
	 * miss a completed claim and raise the charge again under another scope. Such a pass recovers nothing; a pass run in
	 * the organization, and the next change to the subscription (`reserveChange`), do.
	 *
	 * @param limit How many reserving subscriptions one page reads.
	 */
	public async recoverAbandonedChanges(limit: number): Promise<void> {
		if (!RequestContext.currentTenantId() || !RequestContext.currentOrganizationId()) {
			return;
		}

		let after: ID | undefined;

		for (;;) {
			const page = await this.typeOrmSubscriptionRepository.find({
				where: {
					reservedPlanId: Not(IsNull()),
					...(after ? { id: MoreThan(after) } : {}),
					...currentScope()
				} as never,
				order: { id: 'ASC' } as never,
				take: limit
			});

			for (const subscription of page) {
				try {
					await this.recoverAbandonedChange(subscription.id);
				} catch (error) {
					this.logger.error(
						`Subscription ${subscription.id}: its abandoned change could not be recovered: ${(error as Error)?.message ?? error}`
					);
				}
			}

			if (page.length < limit) {
				return;
			}

			after = page[page.length - 1].id;
		}
	}

	/**
	 * @param id A subscription holding a plan reservation.
	 */
	private async recoverAbandonedChange(id: ID): Promise<void> {
		for (let attempt = 1; ; attempt += 1) {
			const current = await this.findOneScoped(id);
			const metadata: Record<string, unknown> = { ...(current.metadata ?? {}) };
			const recorded = this.changeIntentOf(metadata);

			if (!current.reservedPlanId || (recorded && Date.now() - new Date(recorded.at).getTime() < CHANGE_INTENT_LEASE_MS)) {
				return;
			}

			// A charge still being raised (its claim held) throws here and is left for the next pass.
			const state = recorded ? await this.resolveAbandonedChange(current, recorded) : 'UNSETTLED';

			if (state === 'APPLIED') {
				this.logger.warn(`Subscription ${id}: the change ${recorded?.key} was abandoned after it was settled; it is applied.`);

				return;
			}

			const noted = !!recorded && state !== 'UNSETTLED' && this.noteReversal(metadata, recorded, state);

			delete metadata[CHANGE_INTENT];

			try {
				await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
					await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
						where: currentScope(),
						id,
						expectation: this.readVersionPredicate(current, ANY_VERSION),
						patch: { metadata, reservedPlanId: null }
					});

					if (noted) {
						await this.emit(
							'subscription.settlement-reversal-required',
							id,
							this.reversalEvent(id, recorded, state),
							manager
						);
					}
				});

				this.logger.warn(
					`Subscription ${id}: the change ${recorded?.key ?? '(no record)'} was abandoned with plan ${current.reservedPlanId} reserved; the reservation is released and its settlement is ${state}.`
				);

				return;
			} catch (error) {
				if (attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}
		}
	}

	/**
	 * Reads the subscriptions a billing pass must examine.
	 *
	 * A subscription in dunning is not selected here: its retry is driven by the cycle row's own
	 * `nextRetryAt`, and the cycle is reached again through its subscription, so the subscription is
	 * selected while it is active and its billing instant has passed.
	 *
	 * **A subscription inside its trial is `PENDING`, and it is selected here.** It was not, and the
	 * consequence was that no trial ever converted: `createSubscription` puts a trialing subscription
	 * into `PENDING` — the status's own comment says that is what it covers — with `nextBillingAt` set
	 * to the trial's end. The pass scanned `ACTIVE` and `PAUSED` only, so the instant the trial ran out
	 * passed unnoticed, the trial ran on indefinitely and nothing was ever charged, in every tenant,
	 * until a human called the activate endpoint for each one. `billCycle` needs no special case for
	 * it: the period it bills starts at `nextBillingAt`, which is exactly the trial's end, and
	 * `finishCycle` is what moves the row to `ACTIVE` — so the trial's last instant and the first paid
	 * period's first instant are the same instant, with no free interval between them.
	 *
	 * A `PENDING` subscription that is **not** in a trial is one nobody has activated yet, and it stays
	 * where it is: `nextBillingAt` on such a row is a period boundary that was never bought, and billing
	 * it would charge a customer who never started. The trial end recorded at creation is what tells the
	 * two apart.
	 *
	 * **A subscription whose calendar waits on an open invoice is not selected (Q7-W4).** It stays on the invoiced
	 * period, so its billing instant stays in the past until the payment moves it, and every pass would only replay
	 * that invoice for it (`dueOf`).
	 *
	 * @param now The instant to compare against.
	 * @param limit How many subscriptions one pass may take.
	 * @returns The subscriptions, oldest billing instant first.
	 */
	public async findDue(now: Date, limit: number = 200): Promise<Subscription[]> {
		const nothingKept: IHeldByInvoice = { rows: [], capacity: 0 };

		return await this.scanDue(now, limit, {}, nothingKept);
	}

	/**
	 * Reads the subscriptions a billing run takes, as `findDue` reads them, narrowed to one plan or one customer when the
	 * run names one, with the ones left out because their calendar waits on an open invoice (Q7-W4): a run reports those
	 * as held.
	 *
	 * @param now The instant to compare against.
	 * @param limit How many subscriptions one run may take, and how many held ones it reports.
	 * @param filters The plan or the customer the run is narrowed to.
	 * @returns The due subscriptions, oldest billing instant first, and the held ones.
	 */
	public async findDueForRun(
		now: Date,
		limit: number = 200,
		filters: ISubscriptionBillingRunFilters = {}
	): Promise<{ due: Subscription[]; held: Subscription[] }> {
		const held: IHeldByInvoice = { rows: [], capacity: limit };
		const due = await this.scanDue(now, limit, filters, held);

		return { due, held: held.rows };
	}

	/**
	 * @param now The instant to compare against.
	 * @param limit How many subscriptions one pass may take.
	 * @param filters The plan or the customer a run is narrowed to.
	 * @param held Where the subscriptions left out for an open invoice are kept, as many as a run reports.
	 * @returns The due subscriptions, oldest billing instant first.
	 */
	private async scanDue(
		now: Date,
		limit: number,
		filters: ISubscriptionBillingRunFilters,
		held: IHeldByInvoice
	): Promise<Subscription[]> {
		const scope = { ...currentScope(), ...this.runFilterOf(filters) };

		const active = await this.dueOf(SubscriptionStatus.ACTIVE, now, limit, scope, held);

		const paused = await this.typeOrmSubscriptionRepository.find({
			where: { ...scope, status: SubscriptionStatus.PAUSED },
			order: { pausedUntil: 'ASC' },
			take: limit
		});

		// The trial's end is carried in `metadata`, which is a JSON column no dialect narrows the same
		// way, so the status is narrowed in SQL and the trial is recognised in memory. A tenant holds
		// tens of pending rows per page, not thousands.
		const pending = await this.dueOf(
			SubscriptionStatus.PENDING,
			now,
			limit,
			scope,
			held,
			(subscription) => !!this.trialEndOf(subscription)
		);

		return [...active, ...paused, ...pending]
			.filter((subscription) => {
				const dueAt = subscriptionDueAt(subscription);

				return !!dueAt && dueAt.getTime() <= now.getTime();
			})
			.sort(
				(left, right) =>
					new Date(left.nextBillingAt ?? left.pausedUntil).getTime() -
					new Date(right.nextBillingAt ?? right.pausedUntil).getTime()
			)
			.slice(0, limit);
	}

	/**
	 * @param filters The plan or the customer a run is narrowed to.
	 * @returns The conditions they add to the run's reads, carrying only the members stated.
	 */
	private runFilterOf(filters: ISubscriptionBillingRunFilters): { planId?: ID; customerId?: ID } {
		const where: { planId?: ID; customerId?: ID } = {};

		if (filters.planId) {
			where.planId = filters.planId;
		}

		if (filters.customerId) {
			where.customerId = filters.customerId;
		}

		return where;
	}

	/**
	 * Reads the subscriptions of one status whose billing instant has passed, oldest first, page by page until a
	 * pass's worth is found.
	 *
	 * Q7-W4: a subscription whose calendar waits on an invoice nobody has paid keeps that invoice's period, so its
	 * billing instant stays in the past until the payment moves it. Read oldest first and cut at the pass's limit,
	 * those subscriptions took every slot — each of them only replays its open invoice — and a subscription due on
	 * time behind them was never billed (CodeRabbit). They are left out here, before the limit is applied; the
	 * payment is what bills them on (`payCycle`). One that still has something for the pass to do — a cancellation at
	 * the end of its period — is kept.
	 *
	 * @param status The status to read.
	 * @param now The instant to compare against.
	 * @param limit How many subscriptions one pass may take, which is also the size of each page read.
	 * @param scope The tenant, organization and filters the pass reads within.
	 * @param heldByInvoice Keeps the subscriptions left out because their calendar waits on an open invoice.
	 * @param accept Which of the rows read the pass bills at all (a pending subscription only inside its trial).
	 * @returns Up to `limit` subscriptions.
	 */
	private async dueOf(
		status: SubscriptionStatus,
		now: Date,
		limit: number,
		scope: { tenantId?: ID; organizationId?: ID; planId?: ID; customerId?: ID },
		heldByInvoice: IHeldByInvoice,
		accept: (subscription: Subscription) => boolean = () => true
	): Promise<Subscription[]> {
		const due: Subscription[] = [];

		for (let skip = 0; due.length < limit; skip += limit) {
			const page = await this.typeOrmSubscriptionRepository.find({
				where: { ...scope, status, nextBillingAt: LessThanOrEqual(now) },
				order: { nextBillingAt: 'ASC', id: 'ASC' },
				skip,
				take: limit
			});
			const accepted = page.filter(accept);
			const held = await this.heldByOpenInvoice(accepted);

			this.keepHeld(heldByInvoice, accepted, held);
			due.push(...accepted.filter((subscription) => !held.has(String(subscription.id))));

			if (page.length < limit) {
				break;
			}
		}

		return due.slice(0, limit);
	}

	/**
	 * Keeps a page's held subscriptions while there is room, so a scan holds no more of them than a run reports, and
	 * the scheduled pass's own scan (`findDue`), which reports none, keeps none.
	 *
	 * @param heldByInvoice What the scan keeps.
	 * @param accepted The rows of one page the pass bills at all.
	 * @param held The ids of those whose calendar waits on an open invoice.
	 */
	private keepHeld(heldByInvoice: IHeldByInvoice, accepted: Subscription[], held: Set<string>): void {
		const room = heldByInvoice.capacity - heldByInvoice.rows.length;

		if (room <= 0) {
			return;
		}

		const left = accepted.filter((subscription) => held.has(String(subscription.id)));

		heldByInvoice.rows.push(...left.slice(0, room));
	}

	/**
	 * The subscriptions, of those given, that a billing pass would only replay an open invoice for (Q7-W4): the cycle
	 * at the subscription's billing instant is invoiced and holds the calendar, and no cancellation at the end of the
	 * period is waiting to be carried out.
	 *
	 * @param subscriptions The subscriptions, as read.
	 * @returns Their ids.
	 */
	public async heldByOpenInvoice(subscriptions: Subscription[]): Promise<Set<string>> {
		const candidates = subscriptions.filter(
			(subscription) => !!subscription.nextBillingAt && subscription.metadata?.[CANCEL_AT_PERIOD_END] !== true
		);
		const held = new Set<string>();

		if (!candidates.length) {
			return held;
		}

		const invoiced = await this.billingService.findInvoicedFor(candidates.map((subscription) => subscription.id));

		for (const subscription of candidates) {
			const open = invoiced.find(
				(cycle) =>
					String(cycle.subscriptionId) === String(subscription.id) &&
					new Date(cycle.periodStart).getTime() === new Date(subscription.nextBillingAt as Date).getTime()
			);

			if (open && this.billingService.holdsDeferredCalendar(open)) {
				held.add(String(subscription.id));
			}
		}

		return held;
	}

	/*
	|--------------------------------------------------------------------------
	| Reads
	|--------------------------------------------------------------------------
	*/

	/**
	 * Reads a subscription with everything a detail view shows.
	 *
	 * @param id The subscription to read.
	 * @returns The subscription, its lines and its billing history.
	 * @throws NotFoundException when it is not the caller's.
	 */
	public async findOneDetailed(id: ID): Promise<Subscription> {
		const subscription = await this.typeOrmSubscriptionRepository.findOne({
			where: {
				id,
				...currentScope()
			},
			relations: { items: true }
		});

		if (!subscription) {
			throw new NotFoundException('The subscription was not found.');
		}

		subscription.billings = await this.billingService.findForSubscription(id);

		return subscription;
	}

	/**
	 * @param id The subscription whose cycles are being read.
	 * @returns Its billing history, newest period first.
	 */
	public async findBillings(id: ID): Promise<SubscriptionBilling[]> {
		await this.findOneScoped(id);

		return await this.billingService.findForSubscription(id);
	}

	/**
	 * Reads a subscription inside the caller's tenant and organization.
	 *
	 * @param id The subscription to read.
	 * @returns The subscription.
	 * @throws NotFoundException when it is not the caller's.
	 */
	public async findOneScoped(id: ID): Promise<Subscription> {
		const subscription = await this.typeOrmSubscriptionRepository.findOne({
			where: {
				id,
				...currentScope()
			}
		});

		if (!subscription) {
			throw new NotFoundException('The subscription was not found.');
		}

		return subscription;
	}

	/*
	|--------------------------------------------------------------------------
	| One cycle
	|--------------------------------------------------------------------------
	*/

	/**
	 * Does the work of one billing cycle.
	 *
	 * @param subscription The subscription being billed.
	 * @param plan The plan it is on.
	 * @param period The period the cycle covers.
	 * @param now The instant the cycle is running at.
	 * @param manual Whether an operator asked for this attempt, which ignores the dunning schedule.
	 * @param expectation The version the caller read the subscription at, spent by the first write this
	 * cycle makes to it.
	 * @returns What the cycle did.
	 */
	private async executeCycle(
		subscription: Subscription,
		plan: SubscriptionPlan,
		period: ISubscriptionPeriod,
		now: Date,
		manual: boolean,
		expectation: IVersionExpectation = ANY_VERSION,
		operationId?: ID
	): Promise<ISubscriptionBillingOutcome> {
		let items = await this.itemService.findForSubscription(subscription.id);

		if (!items.length) {
			throw new BadRequestException(
				'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines, so its cycle cannot be priced.'
			);
		}

		let existing = await this.billingService.findByPeriod(subscription.id, period.start);

		if (existing && RAISED_CYCLE_STATUSES.includes(existing.status)) {
			// The period is settled. Recomputing it would be a second answer to a question the row has
			// already answered, and acting on that answer is how a customer is charged twice.
			await this.reconcileRecordedDiscount(existing, subscription);

			if (this.leftUnfinished(existing)) {
				// The run charged it and the pass that did was cut off before the cycle was finished: what is left is
				// done from the row, charging nothing.
				return await this.finishCycle(subscription.id, existing.id, await this.owedBookkeepingOf(existing), {
					expectation,
					replayed: !operationId || existing.operationId !== operationId
				});
			}

			return { ...this.raisedCycleOutcome(subscription, existing), replayed: !operationId || existing.operationId !== operationId };
		}

		if (existing?.nextRetryAt && !manual && new Date(existing.nextRetryAt).getTime() > now.getTime()) {
			return {
				subscriptionId: subscription.id,
				billingId: existing.id,
				status: existing.status,
				replayed: true,
				periodStart: existing.periodStart,
				periodEnd: existing.periodEnd,
				nextRetryAt: existing.nextRetryAt,
				message: 'The dunning schedule has not reached the next attempt yet.'
			};
		}

		// The subscription is written by whichever of the writes below runs first — the change scheduled for this
		// period, the failure the dunning schedule records, or the finish of a charged cycle — so the caller's version is
		// handed to the writes rather than to the calls, and a path that writes nothing does not spend it.
		const spend = spendableExpectation(expectation);

		// The charge is claimed on the cycle before anything touches it, and while the order path is called the claim is
		// what an operator's `pay` or `waive` meets (`SubscriptionBillingService.claimCharge`). One conditional statement
		// takes it, so no row lock is held across the external call. A row an earlier attempt wrote is claimed before the
		// change scheduled for its period restates it and before the retry reprices it, so both write under the claim; a
		// row this attempt opens is claimed as soon as it exists.
		let claim = existing ? await this.billingService.claimCharge(existing.id) : null;

		if (claim && !claim.token) {
			return this.unclaimedCycleOutcome(subscription, claim.billing);
		}

		// The claimed row is the one charged: a pass that recovered a stale claim reads the attempt count the earlier
		// call left, so it calls the order path under that call's attempt key and the order path's own idempotency says
		// what the call did.
		existing = claim ? claim.billing : existing;
		let stillFenced = false;
		// A takeover of an attempt whose outcome was never recorded resends that attempt's frozen request
		// (`raiseCycleOrder`) verbatim. The attempt applied the change scheduled for its period, priced the row and wrote
		// its adjustments before it froze the request, so none of that is done again from the subscription as it now
		// stands: a restated or repriced row would no longer be the one the order was raised for, and the cycle would
		// record a discount or a credit its order never granted.
		const replaying = !!existing && !!this.billingService.frozenAttemptOf(existing, (existing.attemptCount ?? 0) + 1);

		try {
			// A change taken from the next period (`effective = 'NEXT_PERIOD'`) takes hold here, as the period it was
			// scheduled for opens: the period is priced on the plan and lines it moved to. It used to be recorded and never
			// read, so the subscription kept renewing on the plan it was leaving. The cycle holds the period's claim, so one
			// pass applies it.
			const opened = replaying
				? null
				: await this.applyScheduledChange(subscription.id, period.start, spend, existing, plan, claim?.token);

			if (opened) {
				// Applied or refused, the cycle goes on with the subscription as the change left it: the period is priced on
				// it, and the finish reads the subscription afresh (`finishCycle`), so nothing writes back the metadata read
				// before the change.
				subscription = opened.subscription;
				items = await this.itemService.findForSubscription(subscription.id);

				if (opened.plan) {
					plan = opened.plan;
					// The period opens on the new plan's cadence. A row an earlier attempt wrote for it moved its end with the
					// change, so every later retry, which reads the period from the plan, finds the row on the same period.
					period = periodFrom(period.start, this.planService.cadenceOf(plan));
					existing = existing ? await this.billingService.findByPeriod(subscription.id, period.start) : existing;
				}
			}

			// The one computation of a cycle's amount, which the upcoming-billing preview calls as well.
			const { gross, discount, net } = priceCycle({
				items,
				currency: subscription.currency,
				plan,
				metadata: subscription.metadata
			});

			// A retry charges what it prices now (the lines as they stand, a change that took hold at this attempt), so the
			// row an earlier attempt wrote records that: the amount the cycle settles for, and that `subscription.renewed`
			// reports, is the amount its order charged.
			const pricing = { gross: gross.toStorageString(), discount: discount.toStorageString() };
			// A row the change restated on its own transaction (`applyScheduledChange`) already carries this discount, so its
			// discount rows are brought to it first: a payment recorded after that commit stops the retry below
			// (`SUBSCRIPTION_BILLING_CYCLE_SETTLED`), and the row it settled then still agrees with its ledger.
			const restated = !!existing && !!opened?.plan;

			if (restated) {
				await this.appendDiscount(existing as SubscriptionBilling, subscription, discount);
			}

			const priced = existing
				? replaying
					? existing
					: await this.billingService.repriceUnsettled(existing, net.toStorageString(), pricing, claim.token)
				: await this.billingService.createPending({
						subscriptionId: subscription.id,
						periodStart: period.start,
						periodEnd: period.end,
						amount: net.toStorageString(),
						currency: subscription.currency,
						dueAt: period.start,
						metadata: pricing
				  });

			if (!claim) {
				claim = await this.billingService.claimCharge(priced.id);

				if (!claim.token) {
					return this.unclaimedCycleOutcome(subscription, claim.billing);
				}
			}

			const billing = existing ? priced : claim.billing;
			// A row this pass did not find but `createPending` handed back was opened by another pass after the lookup, and
			// that pass may have frozen an attempt on it and stopped before recording its outcome (Copilot). The claim
			// just taken reads it as it stands: its frozen request is resent as it was (`raiseCycleOrder`), so nothing is
			// written from this pass's own pricing either.
			const resending =
				replaying ||
				(!existing && !!this.billingService.frozenAttemptOf(billing, (billing.attemptCount ?? 0) + 1));

			if (!restated && !resending) {
				await this.appendDiscount(billing, subscription, discount);
			}

			const credit = resending ? null : await this.consumePendingCredit(subscription, billing);
			const bookkeeping = this.cycleBookkeepingFor(subscription, plan, credit);

			const raised = await this.raiseCycleOrder(
				subscription,
				plan,
				items,
				billing,
				period,
				net,
				credit,
				discount,
				bookkeeping,
				claim.token,
				operationId
			);
			const failure = raised.failure;

			if (failure?.code === ORDER_ATTEMPT_IN_FLIGHT) {
				// An earlier call is still charging this attempt, and the order path still fences it. This pass records
				// nothing and keeps its claim, so the cycle stays fenced against an operator for as long as the order path
				// fences the call; that call's outcome ends the claim, or the claim goes stale and the next pass recovers it.
				stillFenced = true;

				return this.unclaimedCycleOutcome(subscription, billing);
			}

			if (failure?.code === CHARGE_CLAIM_LOST) {
				// The charge outlived its claim and another pass holds the cycle; that pass records it.
				return this.unclaimedCycleOutcome(subscription, await this.billingService.findOneScoped(billing.id));
			}

			if (failure?.code === ORDER_ATTEMPT_KEY_REUSED) {
				// An earlier call of this attempt raised its order on other terms (the cycle was repriced since), and its
				// outcome cannot be read from here. Nothing is recorded, so the attempt count and the key stay where that
				// call left them; the claim is released, so an operator can reconcile the cycle with that order. A takeover
				// resends the attempt's frozen request (`ATTEMPT_REQUEST`), so this answers an attempt made before requests
				// were frozen.
				this.logger.error(
					`Subscription ${subscription.id}: attempt ${(billing.attemptCount ?? 0) + 1} of cycle ${billing.id} ` +
						`already raised an order on other terms; the cycle is left for an operator to reconcile with it.`
				);
				// The request this pass froze is not the one the order path holds: it is dropped, so it neither stands as the
				// attempt's nor keeps an operator from reconciling the cycle.
				await this.billingService.unfreezeAttempt(billing.id, claim.token);

				return {
					subscriptionId: subscription.id,
					billingId: billing.id,
					status: billing.status,
					replayed: true,
					periodStart: billing.periodStart,
					periodEnd: billing.periodEnd,
					errorCode: ORDER_ATTEMPT_KEY_REUSED,
					message:
						'An earlier call of this attempt raised its order on other terms; nothing is recorded until the cycle is reconciled with that order.'
				};
			}

			if (failure) {
				return await this.recordFailure(subscription, billing, failure, now, spend(), claim.token, operationId);
			}

			// The bookkeeping the order was raised with is handed over as well as recorded on the row: a cycle an operator
			// settled while the charge was in flight kept the operator's record, without it.
			return await this.finishCycle(subscription.id, billing.id, raised.bookkeeping, {
				expectation: spend(),
				replayed: false
			});
		} finally {
			if (claim?.token && !stillFenced) {
				await this.endChargeClaim(claim.billing, claim.token);
			}
		}
	}

	/**
	 * Ends a cycle's charge claim once the attempt that took it is over.
	 *
	 * The write that recorded the attempt's outcome has ended it already, and the token keeps a claim another pass
	 * recovered in place. A release that fails leaves the claim to go stale, which fences the cycle a little longer
	 * and is answered by the next pass, so it does not replace the cycle's own answer.
	 *
	 * @param billing The cycle.
	 * @param token The claim's token.
	 */
	private async endChargeClaim(billing: SubscriptionBilling, token: string): Promise<void> {
		try {
			await this.billingService.releaseChargeClaim(billing.id, token);
		} catch (error) {
			// The driver's message without the statement's bound values, as the platform's database-error filter logs it.
			const redacted = redactDatabaseError(error);

			this.logger.warn(
				`Subscription ${billing.subscriptionId}: the charge claim on cycle ${billing.id} was not released ` +
					`(${redacted instanceof Error ? redacted.message : 'a database error'}); it goes stale and the next ` +
					`pass recovers it.`
			);
		}
	}

	/**
	 * What a pass answers for a period whose cycle is already raised: the row's own record of it.
	 *
	 * @param subscription The subscription being billed.
	 * @param billing The raised cycle.
	 * @returns The replayed outcome.
	 */
	private raisedCycleOutcome(subscription: Subscription, billing: SubscriptionBilling): ISubscriptionBillingOutcome {
		return {
			subscriptionId: subscription.id,
			billingId: billing.id,
			status: billing.status,
			replayed: true,
			orderId: billing.orderId,
			amount: billing.amount,
			currency: billing.currency,
			periodStart: billing.periodStart,
			periodEnd: billing.periodEnd
		};
	}

	/**
	 * What a pass answers for a cycle it could not charge: one settled since it was read, or one another pass is
	 * charging. Nothing is charged, written or told, so nothing is spent either.
	 *
	 * @param subscription The subscription being billed.
	 * @param billing The cycle as it now stands.
	 * @returns The replayed outcome.
	 */
	private unclaimedCycleOutcome(subscription: Subscription, billing: SubscriptionBilling): ISubscriptionBillingOutcome {
		if (RAISED_CYCLE_STATUSES.includes(billing.status)) {
			return this.raisedCycleOutcome(subscription, billing);
		}

		return {
			subscriptionId: subscription.id,
			billingId: billing.id,
			status: billing.status,
			replayed: true,
			periodStart: billing.periodStart,
			periodEnd: billing.periodEnd,
			message: 'Another billing pass is charging this cycle, so this pass leaves it to that one.'
		};
	}

	/**
	 * Raises the cycle's order through the ordinary order path.
	 *
	 * @param subscription The subscription being billed.
	 * @param plan The plan it is on.
	 * @param items The recurring lines.
	 * @param billing The cycle's row.
	 * @param period The period the cycle covers.
	 * @param net The recurring amount after the plan discount.
	 * @param credit The deferred proration credit, when one is owed.
	 * @param discount The plan discount granted, when one was.
	 * @param bookkeeping What the order leaves the subscription to record, written on the cycle with the charge's outcome.
	 * @param chargeClaim The token of the charge claim this pass holds on the cycle, which its payment ends.
	 * @returns A platform code and message when the charge could not be made (none once its outcome is recorded), and the
	 * bookkeeping of the request the order path was called with: a takeover of an attempt resends that attempt's.
	 * @throws Whatever recording the outcome of an order the order path raised throws, other than the refusals handled
	 * below: that is not a failed charge, since the money may have been taken.
	 */
	private async raiseCycleOrder(
		subscription: Subscription,
		plan: SubscriptionPlan,
		items: SubscriptionItem[],
		billing: SubscriptionBilling,
		period: ISubscriptionPeriod,
		net: Money,
		credit: Money | null,
		discount: Money,
		bookkeeping: ICycleBookkeeping,
		chargeClaim: string,
		operationId?: ID
	): Promise<{ failure?: { code: string; message: string }; bookkeeping: ICycleBookkeeping }> {
		if (!this.orderGateway) {
			return { failure: { ...ORDER_GATEWAY_UNAVAILABLE }, bookkeeping };
		}

		// One key per attempt, not per period. The per-period key is what the cycle's idempotency claim
		// holds, and it is deliberately left open after a failure so the dunning schedule's next
		// attempt can take it over; the order path's key has to move with the attempt, or a retry
		// would be answered with the decline it is trying to recover from. Two runs of the *same*
		// attempt still collide, which is what stops one attempt charging twice.
		const attempt = (billing.attemptCount ?? 0) + 1;
		// A pass that takes over an attempt whose outcome was never recorded — its pass died, or the write recording it
		// failed — resends the request that attempt made (`ATTEMPT_REQUEST`). The order path replays an attempt only for
		// the same request: one rebuilt from lines changed since was refused, recorded as a failed charge and charged again
		// under the next attempt's key, and a credit deferred since was recorded as consumed by an order that never carried it.
		let frozen = this.billingService.frozenAttemptOf(billing, attempt);

		if (frozen) {
			this.logger.warn(
				`Subscription ${subscription.id}: attempt ${attempt} at cycle ${billing.id} was made before and its outcome ` +
					`never recorded; resending its request so the order path answers with what it did.`
			);
		} else {
			const payer = await this.resolvePayer(subscription);

			if (payer.refusal) {
				return { failure: payer.refusal, bookkeeping };
			}

			const setupFee = this.setupFeeFor(subscription, plan);

			frozen = {
				attempt,
				request: {
					subscriptionId: subscription.id,
					billingId: billing.id,
					customerId: subscription.customerId,
					originOrderId: subscription.originOrderId,
					currency: subscription.currency,
					periodStart: period.start,
					periodEnd: period.end,
					firstCycle: subscription.billingCycleCount === 0,
					lines: items.map((item) => ({
						variantId: item.variantId,
						quantity: item.quantity,
						unitPrice: item.unitPrice
					})),
					amount: net.toStorageString(),
					...(setupFee ? { setupFee } : {}),
					...(discount.isPositive() ? { discountAmount: discount.toStorageString() } : {}),
					...(credit && !credit.isZero() ? { creditAmount: credit.toStorageString() } : {}),
					paymentAccountHolderId: payer.accountHolderId,
					paymentMethodTokenId: payer.paymentMethodTokenId,
					idempotencyKey: `${subscription.id}:${period.start.toISOString()}:${attempt}`,
					note: `Subscription cycle ${period.start.toISOString()}, attempt ${attempt}`
				},
				bookkeeping
			};

			if (!(await this.billingService.freezeAttempt(billing.id, chargeClaim, frozen))) {
				// The claim went stale before the call and another pass holds the cycle; that pass charges it.
				return {
					failure: {
						code: CHARGE_CLAIM_LOST,
						message: `${CHARGE_CLAIM_LOST}: the charge claim on billing cycle '${billing.id}' went stale before its order was raised.`
					},
					bookkeeping
				};
			}
		}

		let result: ISubscriptionOrderResult;

		try {
			result = await this.orderGateway.raiseSubscriptionOrder(frozen.request);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);

			return {
				failure: { code: /^([A-Z][A-Z0-9_]{3,}):/.exec(message)?.[1] ?? 'SUBSCRIPTION_CHARGE_FAILED', message },
				bookkeeping: frozen.bookkeeping
			};
		}

		if (!result?.orderId) {
			return {
				failure: {
					code: 'SUBSCRIPTION_ORDER_NOT_RAISED',
					message: 'The order capability did not return an order for this cycle.'
				},
				bookkeeping: frozen.bookkeeping
			};
		}

		// The order is raised, so the money may have been taken. An error recording its outcome is therefore not a failed
		// charge: recorded as one, it marked a cycle whose money was taken as failed and the dunning retry charged it
		// again, and a payment that committed but whose read-back threw was replayed as settled while the calendar never
		// moved, completing the period's key on it. It propagates instead, so nothing charges the cycle again and the key
		// stays open: a cycle still unpaid is charged by the next pass under this attempt's key, which the order path
		// answers with this order, and a paid one is finished by it (`finishCycle`).
		try {
			if (result.paid) {
				await this.billingService.markPaid(billing.id, {
					paidAt: result.paidAt ?? new Date(),
					orderId: result.orderId,
					attemptCount: billing.attemptCount ?? 0,
					chargeClaim,
					operationId,
					bookkeeping: frozen.bookkeeping
				});
			} else {
				// R4-05: nothing was paid, so the rights of the period wait for the payment. The flags are written
				// with the status, so no payment can see the cycle invoiced without them.
				// Q7-W4: the calendar waits for the payment too, so the flag that says so is written with the status.
				await this.billingService.markInvoiced(
					billing.id,
					result.orderId,
					frozen.request.amount,
					{ activation: this.convertsTrial(subscription, plan), calendar: true },
					chargeClaim,
					frozen.bookkeeping,
					operationId
				);
			}
		} catch (error) {
			const code = (error as { response?: { code?: string } })?.response?.code;

			if (code === CHARGE_CLAIM_LOST) {
				// This charge outlived its claim, and another pass recovered the cycle. That pass charges under the same
				// attempt key, so the order path hands it this charge's order to record; recording it here as well
				// would clear that pass's fence while it is still working.
				this.logger.warn(
					`Subscription ${subscription.id}: the charge of cycle ${billing.id} (order ${result.orderId}) ` +
						`outlived its claim; the pass that now holds the cycle records it.`
				);

				return { failure: { code: CHARGE_CLAIM_LOST, message: (error as Error).message }, bookkeeping: frozen.bookkeeping };
			}

			// The order was raised, and an operator settled the cycle another way (paid, waived or refunded it) once
			// this charge's claim had gone stale - the claim refuses that while it is live. That is not a failed
			// charge, and reporting it as one would schedule a retry - a second charge. The cycle keeps the
			// operator's decision and the conflict is logged for follow-up.
			if (code !== 'SUBSCRIPTION_BILLING_TRANSITION_INVALID') {
				throw error;
			}

			this.logger.warn(
				`Subscription ${subscription.id}: cycle ${billing.id} was settled by an operator while its charge ` +
					`(order ${result.orderId}, ${result.paid ? 'paid' : 'unpaid'}) was in flight; the cycle keeps ` +
					`the operator's status.`
			);
		}

		return { bookkeeping: frozen.bookkeeping };
	}

	/**
	 * Records a failed attempt and moves the subscription's dunning on by one step.
	 *
	 * @param subscription The subscription being billed.
	 * @param billing The cycle's row.
	 * @param failure The platform code and message the attempt produced.
	 * @param now The instant the attempt failed at.
	 * @param expectation The version the caller read the subscription at, carried by whichever of the
	 * two writes below records the attempt — only one of them ever runs.
	 * @param chargeClaim The token of the charge claim this pass holds on the cycle. The attempt is recorded only while
	 * the claim is still the pass's (`SubscriptionBillingService.markFailed`).
	 * @returns What the attempt did.
	 */
	private async recordFailure(
		subscription: Subscription,
		billing: SubscriptionBilling,
		failure: { code: string; message: string },
		now: Date,
		expectation: IVersionExpectation = ANY_VERSION,
		chargeClaim?: string,
		operationId?: ID
	): Promise<ISubscriptionBillingOutcome> {
		const attempts = (billing.attemptCount ?? 0) + 1;
		const exhausted = isDunningExhausted(attempts);
		const retryAt = exhausted ? null : nextRetryAt(attempts, now);
		const error = `${failure.code}: ${failure.message}`;

		const failed = await this.billingService.markFailed(billing.id, {
			attemptCount: attempts,
			error,
			nextRetryAt: retryAt,
			operationId,
			chargeClaim
		});

		if (!failed) {
			// This attempt outlived its claim and another pass recovered the cycle: that pass records the attempt it made
			// under the same order key. Nothing is recorded here — no dunning step, no `subscription.payment-failed`.
			return this.unclaimedCycleOutcome(subscription, await this.billingService.findOneScoped(billing.id));
		}

		if (exhausted) {
			// The retry policy is spent. The subscription keeps its history and its period, and stops
			// being billed automatically until an operator acts or the customer supplies an instrument.
			await commitVersionedUpdate<Subscription>(this, {
				where: currentScope(),
				id: subscription.id,
				expectation,
				patch: { status: SubscriptionStatus.FAILED, nextBillingAt: null }
			});
		} else {
			// Still active, and still owed the same period: the cycle row's own retry instant decides
			// when the next attempt happens, so the calendar does not move.
			await commitVersionedUpdate<Subscription>(this, {
				where: currentScope(),
				id: subscription.id,
				expectation,
				patch: {
					status: SubscriptionStatus.ACTIVE,
					nextBillingAt: billing.periodStart
				}
			});
		}

		await this.emit('subscription.payment-failed', subscription.id, {
			subscriptionId: subscription.id,
			billingId: failed.id,
			periodStart: failed.periodStart,
			amount: failed.amount,
			attempt: attempts,
			nextRetryAt: retryAt,
			reason: error
		});

		return {
			subscriptionId: subscription.id,
			billingId: failed.id,
			status: SubscriptionBillingStatus.FAILED,
			replayed: false,
			orderId: failed.orderId,
			amount: failed.amount,
			currency: failed.currency,
			periodStart: failed.periodStart,
			periodEnd: failed.periodEnd,
			nextRetryAt: retryAt ?? undefined,
			errorCode: failure.code,
			message: failure.message
		};
	}

	/**
	 * Finishes a cycle whose charge's outcome is recorded: applies the bookkeeping its order left on the subscription and,
	 * for a cycle the run settled, moves the calendar onto its period and tells the renewal — once, whichever pass gets
	 * there first.
	 *
	 * The billing run calls it right after recording the outcome, and a pass that meets a cycle the run charged but never
	 * finished calls it in place of a replay (`leftUnfinished`), charging nothing. The bookkeeping and the calendar used to
	 * be separate writes after the outcome, so a pass cut off between them — a crash, a failed write, a payment whose
	 * read-back threw — left the cycle paid and the subscription on its period: every later pass replayed the cycle and
	 * completed the period's key on it, and the subscription was never billed again nor its renewal told.
	 *
	 * - **One statement.** The bookkeeping (`bookkeptMetadata`: the setup fee remembered, the consumed credit subtracted
	 *   from the one still carried) and the calendar are one write of the subscription, so neither lands without the other.
	 * - **Once.** The decision is read from a subscription whose calendar still points at the cycle (`isFinishable`), and
	 *   the write is predicated on the version it was read at. Of two passes finishing one cycle — the run, and a pass that
	 *   took the period's key over once its lease ran out — the second meets the first's write, reads again, finds the
	 *   calendar past the cycle and the bookkeeping applied, and writes and tells nothing.
	 * - **Told with the write.** `subscription.activated`, `subscription.renewed` and `subscription.expired` are appended to
	 *   the outbox in the write's transaction, so they are told exactly when the calendar moves.
	 * - **The row's own period.** The calendar moves onto the period the cycle records, not one recomputed from the plan's
	 *   cadence: a customer who moved to a yearly plan before a monthly cycle was finished is billed again a month on.
	 * - **An invoiced cycle keeps the calendar for its payment** (Q7-W4), and so does a paid one that held it: only the
	 *   bookkeeping is applied here, and the payment moves the calendar and releases the rights (`payCycle`).
	 *
	 * A paused subscription stays paused, and one that ended while the cycle was charged is left as it ended.
	 *
	 * @param subscriptionId The subscription.
	 * @param billingId The cycle, its outcome recorded.
	 * @param owed What the cycle's order left the subscription to record: the run's own, or the row's (`CYCLE_BOOKKEEPING`).
	 * @param options The version the caller read the subscription at, which this write spends, and whether the pass is
	 * replaying a cycle charged before rather than finishing its own charge.
	 * @returns What the cycle did.
	 */
	private async finishCycle(
		subscriptionId: ID,
		billingId: ID,
		owed: ICycleBookkeeping,
		options: { expectation: IVersionExpectation; replayed: boolean }
	): Promise<ISubscriptionBillingOutcome> {
		for (let attempt = 1; ; attempt += 1) {
			const subscription = await this.findOneScoped(subscriptionId);
			const billing = await this.billingService.findOneScoped(billingId);

			if (!this.isFinishable(subscription, billing)) {
				if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status) && !options.replayed) {
					this.logger.warn(
						`Subscription ${subscription.id}: cycle ${billing.id} (${billing.status}) was charged while the ` +
							`subscription became ${subscription.status}; its calendar is left as it ended.`
					);
				}

				return this.finishedCycleOutcome(subscription, billing, options.replayed);
			}

			const paidFor = SETTLED_CYCLE_STATUSES.includes(billing.status);
			const movesCalendar = paidFor && !this.billingService.heldCalendar(billing);
			const bookkept = this.bookkeptMetadata(subscription, billing, owed);

			if (!movesCalendar && !bookkept) {
				return this.finishedCycleOutcome(subscription, billing, options.replayed);
			}

			// The version the decision was read at, taken now: the write must not land on a row another pass moved since.
			const predicate = this.readVersionPredicate(subscription, options.expectation);
			const plan = movesCalendar ? await this.planService.findOneScoped(subscription.planId) : null;
			const cycleCount = (subscription.billingCycleCount ?? 0) + 1;
			const ceilingReached =
				!!plan &&
				plan.maxBillingCycles !== undefined &&
				plan.maxBillingCycles !== null &&
				cycleCount >= plan.maxBillingCycles;
			const periodStart = new Date(billing.periodStart);
			const periodEnd = new Date(billing.periodEnd);
			const nextBillingAt = ceilingReached ? null : periodEnd;
			const status = ceilingReached
				? SubscriptionStatus.EXPIRED
				: subscription.status === SubscriptionStatus.PAUSED
				? SubscriptionStatus.PAUSED
				: SubscriptionStatus.ACTIVE;
			// R4-05 (interim): a cycle that held its rights back for a payment releases them through the same once-only
			// claim the payment does; one paid on the spot tells them here.
			const held = this.billingService.heldRights(billing);
			const converts = subscription.status === SubscriptionStatus.PENDING && !ceilingReached;
			const items = movesCalendar && !held ? await this.itemService.findForSubscription(subscription.id) : [];

			try {
				await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
					await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
						where: currentScope(),
						id: subscription.id,
						expectation: predicate,
						patch: {
							...(bookkept ? { metadata: bookkept } : {}),
							...(movesCalendar
								? {
										status,
										currentPeriodStart: periodStart,
										currentPeriodEnd: periodEnd,
										nextBillingAt,
										billingCycleCount: cycleCount
								  }
								: {})
						}
					});

					if (!movesCalendar) {
						return;
					}

					if (converts && !held) {
						// The trial converted. The write above is the transition, and this is what says so: a
						// subscription that leaves `PENDING` because its first paid cycle settled has become active
						// just as surely as one an operator activated by hand, and a consumer that only listens for
						// `subscription.renewed` would never learn that the trial ended.
						await this.emit(
							'subscription.activated',
							subscription.id,
							{
								subscriptionId: subscription.id,
								planId: plan.id,
								currentPeriodStart: periodStart,
								currentPeriodEnd: periodEnd
							},
							manager
						);
					}

					if (!held) {
						await this.emit(
							'subscription.renewed',
							subscription.id,
							{
								subscriptionId: subscription.id,
								billingId: billing.id,
								orderId: billing.orderId ?? null,
								periodStart,
								periodEnd,
								amount: billing.amount,
								nextBillingAt,
								planId: plan.id,
								lineCount: items.length
							},
							manager
						);
					}

					if (ceilingReached) {
						await this.emit(
							'subscription.expired',
							subscription.id,
							{
								subscriptionId: subscription.id,
								expiredAt: new Date(),
								reason: 'MAX_BILLING_CYCLES_REACHED'
							},
							manager
						);
					}
				});
			} catch (error) {
				if (options.expectation.wildcard && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					// Another writer moved the subscription since it was read — perhaps another pass finishing this cycle.
					// The decision is taken again on the row as it now stands.
					continue;
				}

				throw error;
			}

			if (movesCalendar && held) {
				await this.releaseHeldRights(billing.id);
			}

			if (options.replayed) {
				this.logger.warn(
					`Subscription ${subscription.id}: finished cycle ${billing.id} (${billing.status}, order ` +
						`${billing.orderId}), which the pass that charged it had left unfinished; nothing was charged.`
				);
			}

			return this.finishedCycleOutcome(subscription, billing, options.replayed);
		}
	}

	/**
	 * Brings a raised cycle's discount rows to the discount the row itself records (`metadata.discount`), a no-op when they
	 * already agree (`appendDiscount`).
	 *
	 * A change scheduled for the period restates the row — its amount, period end, gross and discount — on the change's own
	 * transaction, and the discount rows are appended after it. A pass cut off in between left a row whose ledger disagrees
	 * with it, and once a payment settled the row every later pass only replayed it, so nothing reconciled the two
	 * (CodeRabbit on #11602). A pass that meets the row reconciles it first. A waived cycle is left as it is: it billed
	 * nothing, and a trial's records the discount it would have granted.
	 *
	 * @param billing The raised cycle.
	 * @param subscription The subscription, whose plan the discount rows are referenced to.
	 */
	private async reconcileRecordedDiscount(billing: SubscriptionBilling, subscription: Subscription): Promise<void> {
		if (
			![SubscriptionBillingStatus.PAID, SubscriptionBillingStatus.INVOICED, SubscriptionBillingStatus.REFUNDED].includes(
				billing.status
			)
		) {
			return;
		}

		const recorded = billing.metadata?.['discount'];

		if (recorded === undefined || recorded === null || recorded === '') {
			return;
		}

		const discount = Money.of(String(recorded), billing.currency).round();
		// The ledger is read and appended to under the claim (Greptile, Copilot): a ledger appends without checking for a
		// row like the one it appends, so two passes that both read it short would both append what is missing.
		const claim = await this.idempotencyService.claim({
			scope: DISCOUNT_RECONCILE_SCOPE,
			key: String(billing.id),
			requestHash: this.hash({ billingId: billing.id, discount: discount.toStorageString() }),
			resourceType: 'subscription_billing'
		});

		if (claim.outcome === IdempotencyOutcome.IN_FLIGHT) {
			// Another pass is appending the rows now, or stopped while it was and its claim has not run out yet (Copilot).
			// Finishing the cycle here would complete the period's key on a ledger that may stay short, and no later pass
			// would reconcile it; the pass stops instead, and the next one reconciles once that claim ends or goes stale.
			throw new ConflictException(
				`SUBSCRIPTION_DISCOUNT_RECONCILE_IN_FLIGHT: another billing pass is reconciling the discount rows of cycle '${billing.id}'.`
			);
		}

		if (claim.outcome !== IdempotencyOutcome.CLAIMED) {
			return;
		}

		await this.appendDiscount(billing, subscription, discount);
		await this.idempotencyService.complete(claim.record, {
			responseStatus: 200,
			responseBody: { billingId: billing.id, discount: discount.toStorageString() },
			resourceType: 'subscription_billing',
			resourceId: billing.id
		});
	}

	/**
	 * Whether a raised cycle is one the billing run charged whose finish may not have run (`finishCycle`).
	 *
	 * The run writes `orderId` and nothing else does, so an order names a cycle the run charged. Met at the period the
	 * calendar points at, it was charged by a pass cut off before the cycle was finished. A paid cycle that never held the
	 * calendar for its payment is finished whole — refunded since, too: its period was billed and counted, and left
	 * unfinished the subscription would stay on it — and an invoiced one that holds it has its bookkeeping left (Q7-W4).
	 * A paid cycle that held the calendar is its payment's to finish (`payCycle`), and one settled without an order is
	 * the operator's.
	 *
	 * @param billing The raised cycle.
	 * @returns True when a pass finishes it.
	 */
	private leftUnfinished(billing: SubscriptionBilling): boolean {
		if (!billing?.orderId) {
			return false;
		}

		if ([SubscriptionBillingStatus.PAID, SubscriptionBillingStatus.REFUNDED].includes(billing.status)) {
			return !this.billingService.heldCalendar(billing);
		}

		return billing.status === SubscriptionBillingStatus.INVOICED && this.billingService.holdsDeferredCalendar(billing);
	}

	/**
	 * Whether a cycle is still the one its subscription's calendar points at, so its finish is still owed: the
	 * subscription has not ended, and its next billing instant is the cycle's start — or, once the dunning schedule ran
	 * out and cleared that instant, the end of its current period is, which is where a manual attempt bills from
	 * (`nextCyclePeriod`). A finished cycle moved the calendar past itself.
	 *
	 * @param subscription The subscription, as read.
	 * @param billing The cycle.
	 * @returns True when the cycle is the subscription's open one.
	 */
	private isFinishable(subscription: Subscription, billing: SubscriptionBilling): boolean {
		if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status)) {
			return false;
		}

		const at = subscription.nextBillingAt ?? subscription.currentPeriodEnd;

		return !!at && !!billing.periodStart && new Date(at).getTime() === new Date(billing.periodStart).getTime();
	}

	/**
	 * What a cycle's order leaves the subscription to record (`CYCLE_BOOKKEEPING`), decided as the order's own amounts are.
	 *
	 * @param subscription The subscription being billed.
	 * @param plan The plan it is on.
	 * @param credit The deferred credit the order carries, when it carries one.
	 * @returns The credit and the plan whose setup fee the order carries.
	 */
	private cycleBookkeepingFor(subscription: Subscription, plan: SubscriptionPlan, credit: Money | null): ICycleBookkeeping {
		return {
			...(credit && !credit.isZero() ? { credit: credit.toStorageString() } : {}),
			...(this.setupFeeFor(subscription, plan) ? { setupFeePlanId: plan.id } : {})
		};
	}

	/**
	 * What a charged cycle left the subscription to record, read from the cycle (`CYCLE_BOOKKEEPING`).
	 *
	 * A cycle whose outcome a build before this one recorded carries no such record, and that build may or may not have
	 * cleared the deferred credit before it was cut off. The credit the cycle consumed is then read back from the
	 * adjustment it was consumed under (`consumePendingCredit`), marked as inferred with the instant it was consumed: it
	 * is subtracted only from a carried credit no change has written since (`bookkeptMetadata`). One written since may be
	 * a new credit after that build cleared the consumed one, or the consumed one with more added, and nothing on the row
	 * tells the two apart, so it is left for reconciliation. The setup fee needs no such reading: one is charged only on a
	 * subscription's first cycle (`setupFeeFor`), which the finish counts.
	 *
	 * @param billing The cycle.
	 * @returns What is owed, and whether (and when) it was inferred.
	 */
	private async owedBookkeepingOf(
		billing: SubscriptionBilling
	): Promise<ICycleBookkeeping & { inferred?: boolean; consumedAt?: Date | null }> {
		const recorded = this.billingService.bookkeepingOf(billing);

		if (recorded) {
			return recorded;
		}

		const consumed = (await this.adjustmentService.findByOwner(AdjustmentOwnerType.SUBSCRIPTION_BILLING, billing.id)).filter(
			(row) => row.type === AdjustmentType.CREDIT && row.description === CONSUMED_CREDIT_DESCRIPTION
		);

		if (!consumed.length) {
			return {};
		}

		const credit = Money.sum(
			consumed.map((row) => Money.of(String(row.amount), billing.currency)),
			billing.currency
		).round();
		const instants = consumed.map((row) => (row.createdAt ? new Date(row.createdAt).getTime() : NaN));
		const consumedAt = instants.every((instant) => Number.isFinite(instant)) ? new Date(Math.max(...instants)) : null;

		return credit.isNegative() ? { credit: credit.toStorageString(), inferred: true, consumedAt } : {};
	}

	/**
	 * The subscription's metadata with a cycle's bookkeeping applied, or null when none is left to apply.
	 *
	 * The setup fee the order carried is remembered against its plan, and the deferred credit the order consumed is
	 * subtracted from the credit the subscription still carries — not cleared: a plan change that deferred another credit
	 * after the cycle consumed this one added it to the same total (`applyChange`), and that part is owed to the next
	 * cycle. A remainder that is not a credit is not carried. A consumption inferred for a cycle an older build recorded
	 * (`owedBookkeepingOf`) is subtracted only from a carried credit no change has written since the cycle consumed it;
	 * one written since is kept as it is and logged for reconciliation, since the row cannot say whether that build
	 * cleared the consumed credit first. The cycle is recorded as applied in the same metadata (`BOOKKEPT_CYCLE`), so a
	 * cycle already applied answers null; and a cycle whose credit was already taken off (listed under
	 * {@link CONSUMED_CREDIT_CYCLES}) has nothing more taken off, while one this finish takes credit off is listed there.
	 *
	 * @param subscription The subscription, as read.
	 * @param billing The cycle.
	 * @param owed What the cycle's order left to record.
	 * @returns The metadata to write, or null.
	 */
	private bookkeptMetadata(
		subscription: Subscription,
		billing: SubscriptionBilling,
		owed: ICycleBookkeeping & { inferred?: boolean; consumedAt?: Date | null }
	): Record<string, unknown> | null {
		const stored: Record<string, unknown> = subscription.metadata ?? {};

		if (String(stored[BOOKKEPT_CYCLE] ?? '') === String(billing.id)) {
			return null;
		}

		const consumed = owed.credit ? Money.of(owed.credit, subscription.currency).round() : null;
		const credits = !!consumed && consumed.isNegative();

		if (!credits && !owed.setupFeePlanId) {
			return null;
		}

		const metadata: Record<string, unknown> = { ...stored, [BOOKKEPT_CYCLE]: billing.id };

		if (owed.setupFeePlanId) {
			const charged = (stored[CHARGED_SETUP_FEES] as ID[]) ?? [];

			if (!charged.includes(owed.setupFeePlanId)) {
				metadata[CHARGED_SETUP_FEES] = [...charged, owed.setupFeePlanId];
			}
		}

		// Read as `consumePendingCredit` read it when the cycle consumed it.
		const pending = stored[PENDING_CREDIT] as { amount?: string; at?: string } | undefined;
		const consumedCycles = Array.isArray(stored[CONSUMED_CREDIT_CYCLES])
			? (stored[CONSUMED_CREDIT_CYCLES] as unknown[]).map(String)
			: [];
		// Taken off already, by a build that took it off in the billing pass (`CONSUMED_CREDIT_CYCLES`).
		const takenOff = consumedCycles.includes(String(billing.id));

		if (credits && pending?.amount && !takenOff) {
			const left = Money.of(pending.amount, subscription.currency).round().subtract(consumed).round();
			const unchangedSinceConsumed =
				!!pending.at &&
				!!owed.consumedAt &&
				new Date(pending.at).getTime() <= new Date(owed.consumedAt).getTime();

			if (owed.inferred && !unchangedSinceConsumed) {
				this.logger.error(
					`Subscription ${subscription.id}: cycle ${billing.id} was recorded by an earlier build and consumed a ` +
						`credit of ${consumed.toStorageString()}, and the credit carried now (${pending.amount}) was written ` +
						`after it; whether that build cleared the consumed credit is unknown, so the carried credit is kept ` +
						`for reconciliation.`
				);
			} else {
				if (left.isNegative()) {
					metadata[PENDING_CREDIT] = { ...pending, amount: left.toStorageString() };
				} else {
					delete metadata[PENDING_CREDIT];
				}

				metadata[CONSUMED_CREDIT_CYCLES] = [...consumedCycles, String(billing.id)].slice(-CONSUMED_CREDIT_CYCLES_KEPT);
			}
		}

		return metadata;
	}

	/**
	 * What a pass answers for a cycle it finished, or found finished.
	 *
	 * @param subscription The subscription being billed.
	 * @param billing The cycle.
	 * @param replayed Whether the pass charged nothing.
	 * @returns The outcome.
	 */
	private finishedCycleOutcome(
		subscription: Subscription,
		billing: SubscriptionBilling,
		replayed: boolean
	): ISubscriptionBillingOutcome {
		const paidFor = SETTLED_CYCLE_STATUSES.includes(billing.status);

		return {
			subscriptionId: subscription.id,
			billingId: billing.id,
			status: billing.status,
			replayed,
			orderId: billing.orderId,
			amount: billing.amount,
			currency: billing.currency,
			periodStart: billing.periodStart,
			periodEnd: billing.periodEnd,
			...(paidFor
				? {}
				: {
						message: this.billingService.holdsDeferredCalendar(billing)
							? 'The cycle is invoiced; the rights of its period are put in force when its payment is recorded, and the calendar moves on with that payment.'
							: 'The cycle is invoiced; the rights of its period are put in force when its payment is recorded.'
				  })
		};
	}

	/**
	 * Records the payment of a billing cycle, and puts in force the rights an invoiced cycle held back (R4-05).
	 *
	 * The two payment routes — `POST /subscription-billings/:id/pay` and `paySubscriptionBilling` — come here
	 * rather than to the ledger's `markPaid` alone: a cycle that was `INVOICED` when the billing run raised it
	 * extended no right, because nothing had been paid, and the payment is the moment it does. The events are
	 * the ones the run would have emitted for a cycle paid on the spot — `subscription.activated` for the
	 * trial it converted, then `subscription.renewed` for its period — built from the cycle's own row.
	 *
	 * Only a cycle the run marked as holding rights back releases them, so paying a cycle invoiced before this
	 * existed (whose rights were already extended) emits nothing twice. The release is claimed once per cycle
	 * (`releaseHeldRights`), so a second payment, or a payment racing the billing run, releases nothing again;
	 * paying an already paid cycle whose release was interrupted finishes it.
	 *
	 * @param billingId The cycle.
	 * @param options When the payment settled.
	 * @returns The paid cycle.
	 */
	public async payCycle(billingId: ID, options: { paidAt?: Date } = {}): Promise<SubscriptionBilling> {
		let paid = await this.billingService.markPaid(billingId, { paidAt: options.paidAt });

		if (paid.status !== SubscriptionBillingStatus.PAID) {
			return paid;
		}

		// Q7-W4: the calendar first, so the `subscription.renewed` the release emits names the next billing
		// instant the payment produced. Each step reads its own flag from the paid row, so a payment retried after
		// either one was interrupted finishes it, and neither runs twice.
		if (this.billingService.holdsDeferredCalendar(paid)) {
			await this.settleDeferredCalendar(paid);
			paid = await this.billingService.findOneScoped(paid.id);
		}

		// Read from the paid row, not from the status it had before: a payment retried after a release that was
		// interrupted finds the cycle already paid and its rights still held, and finishes the release.
		if (!this.billingService.holdsDeferredRights(paid)) {
			return paid;
		}

		await this.releaseHeldRights(paid.id);

		return await this.billingService.findOneScoped(paid.id);
	}

	/**
	 * Moves the subscription onto the period of the invoiced cycle that was just paid (Q7-W4).
	 *
	 * This is the calendar half of `finishCycle`, run when the money arrives rather than when the order was
	 * raised: the period is counted, a trial converts to `ACTIVE`, and the next billing instant is the period's
	 * end — or the subscription expires, when this cycle reaches the plan's ceiling. The bookkeeping the cycle's order
	 * left is applied in the same statement when the pass that invoiced the cycle was cut off before applying it
	 * (`bookkeptMetadata`, once: an applied cycle is recorded on the subscription).
	 *
	 * Only the subscription's open cycle moves it: one whose period starts at the subscription's next billing
	 * instant, on a subscription that is still billed (`ACTIVE`, a trial still `PENDING`, or `PAUSED` — which keeps
	 * its pause). A subscription that ended while the invoice was open keeps the calendar it ended on. The write is
	 * predicated on the version the decision was read at; of two payments racing, the second meets the first's
	 * write, reads again, finds the calendar already past the cycle, and moves nothing. The cycle's flag is cleared
	 * last, so a payment interrupted between the two writes is finished by its retry.
	 *
	 * An expiry is written here with the cycle that caused it (`expiredByCycle`, in the same statement) and is told
	 * by the release of the cycle's rights, after the renewal of the period it paid for (`releaseHeldRights`) — the
	 * order a cycle paid on the spot writes them in (`finishCycle`). Told here, before the renewal, the entitlement
	 * package expired the rights (closing their activations and withdrawing their keys) and the renewal then put them
	 * back in force without either (Greptile); and an expiry whose event was lost after this write was never told,
	 * because the retry finds the subscription expired and moves nothing.
	 *
	 * @param billing The paid cycle.
	 */
	private async settleDeferredCalendar(billing: SubscriptionBilling): Promise<void> {
		const owed = await this.owedBookkeepingOf(billing);

		for (let attempt = 1; ; attempt += 1) {
			const subscription = await this.findOneScoped(billing.subscriptionId);

			if (!this.isOpenCycleOf(subscription, billing)) {
				break;
			}

			const plan = await this.planService.findOneScoped(subscription.planId);
			const cycleCount = (subscription.billingCycleCount ?? 0) + 1;
			const ceilingReached =
				plan.maxBillingCycles !== undefined &&
				plan.maxBillingCycles !== null &&
				cycleCount >= plan.maxBillingCycles;
			const status = ceilingReached
				? SubscriptionStatus.EXPIRED
				: subscription.status === SubscriptionStatus.PENDING
					? SubscriptionStatus.ACTIVE
					: subscription.status;
			// The bookkeeping the cycle's order left, when the pass that invoiced it was cut off before applying it.
			const bookkept = this.bookkeptMetadata(subscription, billing, owed);

			try {
				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id: subscription.id,
					expectation: this.readVersionPredicate(subscription, ANY_VERSION),
					patch: {
						status,
						currentPeriodStart: billing.periodStart,
						currentPeriodEnd: billing.periodEnd,
						nextBillingAt: ceilingReached ? null : billing.periodEnd,
						billingCycleCount: cycleCount,
						...(ceilingReached
							? { metadata: { ...(bookkept ?? subscription.metadata ?? {}), [EXPIRED_BY_CYCLE]: billing.id } }
							: bookkept
							? { metadata: bookkept }
							: {})
					}
				});
			} catch (error) {
				if (attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}

			break;
		}

		await this.billingService.releaseDeferredCalendar(billing.id);
	}

	/**
	 * Whether a cycle is the one a subscription's calendar waits on: its period starts at the subscription's next
	 * billing instant, and the subscription is still billed.
	 *
	 * @param subscription The subscription, as read.
	 * @param billing The cycle.
	 * @returns True when paying the cycle moves the calendar.
	 */
	private isOpenCycleOf(subscription: Subscription, billing: SubscriptionBilling): boolean {
		const billed = [SubscriptionStatus.ACTIVE, SubscriptionStatus.PENDING, SubscriptionStatus.PAUSED].includes(
			subscription.status
		);

		return (
			billed &&
			!!subscription.nextBillingAt &&
			!!billing.periodStart &&
			new Date(subscription.nextBillingAt).getTime() === new Date(billing.periodStart).getTime()
		);
	}

	/**
	 * Whether the subscription's next billing instant is held by the cycle at it, so a resume keeps it there: an invoice
	 * still waiting for its payment (Q7-W4), or a charge — one a pass has started (it holds or held the cycle's charge
	 * claim), or one recorded whose cycle is not finished yet (`leftUnfinished`).
	 *
	 * The cycle's flag decides for an invoice, not its status: a payment interrupted after the cycle was recorded `PAID`
	 * and before it moved the calendar leaves the flag on, and the period must stay where the retry of that payment finds
	 * it — moved past it, the retry would find the cycle no longer open and the paid period would never be counted
	 * (Greptile). A charge holds it for the same reason: resumed past the cycle a pass is charging, the finish would find
	 * the calendar elsewhere and leave the paid period uncounted, and the next pass would bill a period over it (Copilot).
	 *
	 * @param subscription The subscription, as read.
	 * @returns True when its calendar waits on that cycle.
	 */
	private async calendarHeldByCycle(subscription: Subscription): Promise<boolean> {
		if (!subscription.nextBillingAt) {
			return false;
		}

		const at = new Date(subscription.nextBillingAt);
		const open = await this.billingService.findByPeriod(subscription.id, at);

		if (open && (this.billingService.holdsDeferredCalendar(open) || this.heldByCharge(open))) {
			return true;
		}

		if (open && !this.isUntouched(open)) {
			return false;
		}

		// A pass holds the period's billing key from before it opens or claims the cycle (Copilot): a charge that has not
		// reached the cycle yet shows only there. A failed cycle keeps the key open for its dunning attempt, and is not
		// held by it.
		const key = await this.idempotencyService.findByKey(BILLING_SCOPE, `${subscription.id}:${at.toISOString()}`);

		return key?.status === IdempotencyStatus.IN_PROGRESS;
	}

	/**
	 * Whether a charge holds a cycle's period: a pass holds or held its charge claim, an attempt was frozen for the order
	 * path and its outcome never recorded (its order may exist, and the next pass recovers it under the same key), or it
	 * was charged and not finished yet (`leftUnfinished`).
	 *
	 * @param cycle The cycle.
	 * @returns True when moving the calendar past it would bill a period over a charge.
	 */
	private heldByCharge(cycle: SubscriptionBilling): boolean {
		return (
			!!cycle.chargeClaimToken ||
			!!this.billingService.frozenAttemptOf(cycle, (cycle.attemptCount ?? 0) + 1) ||
			this.leftUnfinished(cycle)
		);
	}

	/**
	 * Releases the rights a paid cycle held back, exactly once (R4-05).
	 *
	 * The release is claimed under `RIGHTS_RELEASE_SCOPE` and the cycle's id before anything is emitted, so of
	 * two callers racing on one cycle only one emits; the other is told the release is in flight or done. The
	 * cycle is read again under the claim, and only a paid cycle that still holds its rights releases them. A
	 * release that fails half-way leaves its claim in progress: the next payment of the cycle takes it over once
	 * the lease is stale and finishes it, because the flags are cleared only after both events were written.
	 *
	 * @param billingId The cycle.
	 */
	private async releaseHeldRights(billingId: ID): Promise<void> {
		const claim = await this.idempotencyService.claim({
			scope: RIGHTS_RELEASE_SCOPE,
			key: String(billingId),
			requestHash: this.hash({ billingId }),
			resourceType: 'subscription_billing'
		});

		if (claim.outcome !== IdempotencyOutcome.CLAIMED) {
			return;
		}

		const billing = await this.billingService.findOneScoped(billingId);

		if (billing.status === SubscriptionBillingStatus.PAID && this.billingService.holdsDeferredRights(billing)) {
			const subscription = await this.findOneScoped(billing.subscriptionId);

			// A subscription that expired because this very cycle's payment reached its plan's ceiling ended with the
			// period it paid for (Q7-W4: the payment moved the calendar onto it first), so that period's rights are
			// released. The subscription records the cycle that expired it in the same statement as the expiry
			// (`expiredByCycle`); a matching period is not proof, because an opening invoice shares the subscription's
			// period before it is paid, and a subscription expired any other way while it was open keeps its rights
			// withheld (Greptile).
			const endedWithThisCycle =
				subscription.status === SubscriptionStatus.EXPIRED &&
				String(subscription.metadata?.[EXPIRED_BY_CYCLE] ?? '') === String(billing.id);

			if (RIGHTS_WITHHELD_STATUSES.includes(subscription.status) && !endedWithThisCycle) {
				await this.billingService.releaseDeferredRights(billing.id, { withheldFor: subscription.status });
				await this.idempotencyService.complete(claim.record, {
					responseStatus: 200,
					responseBody: { billingId, withheldFor: subscription.status },
					resourceType: 'subscription_billing',
					resourceId: billingId
				});

				return;
			}

			const items = await this.itemService.findForSubscription(subscription.id);

			if (this.billingService.holdsDeferredActivation(billing)) {
				await this.emit('subscription.activated', subscription.id, {
					subscriptionId: subscription.id,
					planId: subscription.planId,
					currentPeriodStart: billing.periodStart,
					currentPeriodEnd: billing.periodEnd
				});
			}

			await this.emit('subscription.renewed', subscription.id, {
				subscriptionId: subscription.id,
				billingId: billing.id,
				orderId: billing.orderId ?? null,
				periodStart: billing.periodStart,
				periodEnd: billing.periodEnd,
				amount: billing.amount,
				nextBillingAt: subscription.nextBillingAt ?? null,
				planId: subscription.planId,
				lineCount: items.length
			});

			if (endedWithThisCycle) {
				// Q7-W4: the expiry this cycle's payment wrote is told after the renewal of the period it paid for, the
				// order a cycle paid on the spot writes them in. It is told under this release's claim and before the
				// flags are cleared, so a payment interrupted after the expiry was written tells it on its retry, once.
				await this.emit('subscription.expired', subscription.id, {
					subscriptionId: subscription.id,
					expiredAt: new Date(),
					reason: 'MAX_BILLING_CYCLES_REACHED'
				});
			}

			await this.billingService.releaseDeferredRights(billing.id);
		}

		await this.idempotencyService.complete(claim.record, {
			responseStatus: 200,
			responseBody: { billingId },
			resourceType: 'subscription_billing',
			resourceId: billingId
		});
	}

	/**
	 * Whether a cycle billed now converts the subscription's trial: it is still `PENDING` and the cycle does not
	 * reach the plan's ceiling (a cycle that does expires the subscription instead).
	 *
	 * @param subscription The subscription being billed.
	 * @param plan The plan it is on.
	 * @returns True when the cycle's settlement is what activates the subscription.
	 */
	private convertsTrial(subscription: Subscription, plan: SubscriptionPlan): boolean {
		const cycleCount = (subscription.billingCycleCount ?? 0) + 1;
		const ceilingReached =
			plan.maxBillingCycles !== undefined && plan.maxBillingCycles !== null && cycleCount >= plan.maxBillingCycles;

		return subscription.status === SubscriptionStatus.PENDING && !ceilingReached;
	}

	/*
	|--------------------------------------------------------------------------
	| Proration
	|--------------------------------------------------------------------------
	*/

	/**
	 * Computes what a mid-cycle change is worth, settles it, and applies it.
	 *
	 * @param subscription The subscription being changed.
	 * @param change What is changing: the plan, the line set, or both.
	 * @param expectation The version the caller read the subscription at, carried by the first write the change
	 * makes: the scheduled change's, or the immediate change's record (`reserveChange`), which is written before
	 * anything is settled. The writes after it ride the row's own version.
	 * @returns What the change decided and what it settled.
	 */
	private async applyChange(
		subscription: Subscription,
		change: {
			planId?: ID;
			quantity?: DecimalString | number;
			discountPercentage?: string;
			before: Array<Pick<IPricedLine, 'variantId' | 'quantity' | 'unitPrice'>>;
			after: Array<{ variantId: ID; quantity: DecimalString; unitPrice: DecimalString; position: number; metadata?: Record<string, unknown> }>;
			effective: 'IMMEDIATE' | 'NEXT_PERIOD';
			description: string;
		},
		expectation: IVersionExpectation = ANY_VERSION
	): Promise<ISubscriptionPlanChangeOutcome> {
		const currency = subscription.currency;
		const zero = Money.zero(currency).round().toStorageString();
		const oldRecurring = recurringAmount(change.before, currency);
		const newRecurring = recurringAmount(change.after, currency);
		const metadata: Record<string, unknown> = { ...(subscription.metadata ?? {}) };

		const scheduled =
			change.effective === 'NEXT_PERIOD' || !subscription.currentPeriodStart || !subscription.currentPeriodEnd;

		if (scheduled) {
			// Recorded, not made: the cycle that opens the next period applies it (`applyScheduledChange`), so the plan,
			// its lines, the quantity and the discount move together at that boundary. A plan change keeps no lines here:
			// they are priced from the plan when the period opens, over the lines the subscription has then. The discount
			// is restated there too; restated now, the cycles still billed on the old plan took the new plan's discount.
			const recorded: IScheduledPlanChange = {
				...(change.planId ? { planId: change.planId } : {}),
				...(change.planId && change.quantity !== undefined
					? { quantity: normalizeDecimal(change.quantity, subscription.quantity) }
					: {}),
				...(change.planId
					? {}
					: {
							items: change.after.map((line) => ({
								variantId: line.variantId,
								quantity: line.quantity,
								unitPrice: line.unitPrice,
								position: line.position,
								...(line.metadata ? { metadata: line.metadata } : {})
							}))
						}),
				effectiveAt: subscription.currentPeriodEnd ?? null,
				description: change.description,
				decision: randomUUID()
			};

			// Signed, so the billing run can tell it from an entry a caller's metadata wrote (`scheduledChangeAt`).
			metadata[SCHEDULED_PLAN_CHANGE] = {
				...recorded,
				signature: signScheduledChange(subscription.id, recorded)
			};

			// Merged into the row as it is, not into the copy read above: a change recorded meanwhile (`reserveChange`) keeps
			// its record.
			await this.mergeMetadata(subscription.id, expectation, (current) => {
				current[SCHEDULED_PLAN_CHANGE] = metadata[SCHEDULED_PLAN_CHANGE];

				return true;
			});

			return {
				subscription: await this.findOneScoped(subscription.id),
				credit: zero,
				charge: zero,
				net: zero,
				settlement: 'SCHEDULED',
				currency
			};
		}

		const period: ISubscriptionPeriod = {
			start: new Date(subscription.currentPeriodStart),
			end: new Date(subscription.currentPeriodEnd)
		};
		const { credit, charge, net } = prorate({ oldRecurring, newRecurring, period, at: new Date() });
		const minimum = Money.of(
			String(metadata[MINIMUM_PRORATION_CHARGE] ?? DEFAULT_MINIMUM_PRORATION_CHARGE),
			currency
		);
		// Below the minimum a positive difference is waived: charging would lose money and refunding would be theatre.
		const settlement: IChangeIntent['settlement'] = net.isNegative()
			? 'DEFERRED'
			: net.isPositive() && net.greaterThan(minimum)
			? 'CHARGED'
			: 'WAIVED';
		const periodStart = period.start.toISOString();
		const quantity = change.quantity !== undefined ? normalizeDecimal(change.quantity, subscription.quantity) : null;
		// The period is left out, so a repeat after a renewal is still the same change; the key carries it.
		const identity = this.hash({
			planId: change.planId ?? null,
			quantity,
			lines: change.after.map((line) => [line.variantId, line.quantity, line.unitPrice, line.position]),
			description: change.description
		});
		const amount = net.toStorageString();
		// A quantity changed on the lines the subscription has writes those lines alone: rewriting every line from the copy
		// read here would put back a correction made to another line meanwhile (`SubscriptionItemService.update`).
		const replaceLines = !!change.planId || change.after.length !== change.before.length;

		// **The change is recorded before it is settled, and applied after.** It was settled first and written last, so a
		// write that failed — a version conflict, a refused write — left the charge or the `CREDIT` adjustment standing
		// with the subscription unchanged, and a retry appended the credit again. The record (`reserveChange`) holds the
		// target plan against a plan update meanwhile; the settlement runs outside any transaction, because the order path
		// takes connections of its own and holding one across it deadlocks a pool of one; and the apply re-reads the row
		// until it lands, while the record is still this change's (`applySettledChange`).
		const { intent: held, resumed } = await this.reserveChange(
			subscription,
			{
				// The version the change was read at too: the same change made twice in one period (120 → 60 → 120 → 60)
				// is two changes, each settled on its own account. A repeat of one still outstanding resumes its record, key
				// and all (`reserveChange`), and one repeated after it was applied nets nothing.
				key: `${subscription.id}:${this.hash({
					change: identity,
					amount,
					periodStart,
					version: parseEntityVersion((subscription as unknown as Record<string, unknown>)['version'])
				}).slice(0, 32)}`,
				change: identity,
				planId: change.planId ?? null,
				settlement,
				credit: credit.toStorageString(),
				charge: charge.toStorageString(),
				net: amount,
				currency,
				periodStart,
				description: change.description,
				at: new Date().toISOString(),
				recordedAt: new Date().toISOString(),
				quantity,
				discountPercentage: change.planId ? change.discountPercentage ?? null : null,
				replaceLines,
				replacesSchedule: change.planId ? this.scheduleIdentity(metadata[SCHEDULED_PLAN_CHANGE]) : null,
				items: replaceLines
					? change.after
					: change.after.filter((line) => {
							const current = change.before.find((row) => row.variantId === line.variantId);

							return !!current && String(current.quantity) !== String(line.quantity);
					  })
			},
			expectation
		);

		let moved: boolean;

		if (held.settledAt) {
			// Resumed after its settlement was made and its apply failed: it is applied, not settled again.
			moved = held.moved === true;
		} else {
			const progress = { started: false };

			try {
				moved = await this.settleChange(subscription, held, progress);
			} catch (error) {
				// Released only when the failure is known to come before anything was settled — the payer was refused, the
				// order capability is missing — so the target plan is free to be updated again. Once the order path or the
				// credit's row was reached, a failure there or in completing the claim after it may have left money moved:
				// the record stays, a repeat of the change resumes it under the same key (which the order path replays),
				// and a change replacing it records its settlement for reversal. A change another request is settling under
				// the same key keeps it too: the record is that request's as much as this one's. And a record this request
				// resumed rather than made is never released here: an earlier attempt may have settled it, and a refusal this
				// time (a payer revoked since) says nothing about that one.
				if (!progress.started && !resumed && !(error instanceof ProrationInFlight)) {
					await this.releaseChange(subscription.id, held);
				}

				throw error;
			}
		}

		await this.applySettledChange(subscription.id, held, moved);

		return {
			subscription: await this.findOneScoped(subscription.id),
			credit: held.credit,
			charge: held.charge,
			net: held.net,
			settlement: held.settlement,
			currency
		};
	}

	/**
	 * Records a mid-cycle change on the subscription before anything is settled, and reserves the plan it moves to.
	 *
	 * The record is a versioned write of the subscription as the change read it, so a change priced on a row that moved
	 * since is refused before any money moves. A plan change writes it under the target plan's share lock, reading the
	 * plan again under it as `createSubscription` does, in a transaction that holds nothing else: a plan update either
	 * committed first (and a plan deactivated or re-priced in another currency is refused here) or waits for this
	 * write, and then counts the reservation (`SubscriptionPlanService.hasLiveSubscriptions`) until the change is
	 * applied or released.
	 *
	 * A change recorded already is resumed when it is the same change — a retry of a request whose write was refused,
	 * or a second click — so its key, and the claim and the credit under it, are shared. It is resumed as recorded, with
	 * the period and the amounts it was settled on, also after a renewal moved the subscription on: what it charged or
	 * credited is what it settled, and it takes hold when it is applied. Another change is refused while
	 * the record is fresh; one abandoned past {@link CHANGE_INTENT_LEASE_MS} is replaced, and its settlement, when the
	 * stores that took it say it moved money or cannot tell, is recorded for reversal with the write that replaces it.
	 *
	 * @param subscription The subscription, as the change read it.
	 * @param intent The change, as priced.
	 * @param expectation The version the caller read the subscription at.
	 * @returns The record the change settles under — this one, or the one it resumes — and whether it was resumed.
	 * @throws ConflictException with `SUBSCRIPTION_CHANGE_IN_FLIGHT` while another change is being settled.
	 * @throws ApiException with `ENTITY_VERSION_CONFLICT` when the subscription moved since the change read it.
	 * @throws BadRequestException when the target plan was deactivated or re-priced in another currency meanwhile.
	 */
	private async reserveChange(
		subscription: Subscription,
		intent: IChangeIntent,
		expectation: IVersionExpectation
	): Promise<{ intent: IChangeIntent; resumed: boolean }> {
		const metadata: Record<string, unknown> = { ...(subscription.metadata ?? {}) };
		const recorded = this.changeIntentOf(metadata);
		let held = intent;
		let resumed = false;
		let replaced: { intent: IChangeIntent; state: Exclude<ISettlementState, 'UNSETTLED'> } | null = null;

		// The same change resumes its record while settling it again under its key is safe: once it is marked settled, or
		// inside the order path's replay window. Past that window an unmarked record is resolved as an abandoned one below
		// — its charge raised again under an expired key could be raised twice.
		const resumable =
			!!recorded &&
			recorded.change === intent.change &&
			(!!recorded.settledAt ||
				Date.now() - new Date(recorded.recordedAt ?? recorded.at).getTime() < CHANGE_REPLAY_WINDOW_MS);

		if (recorded) {
			if (resumable) {
				// Resumed with its own key, amounts and lines: priced again a second later, the same change would carry
				// another amount, and so another key, and be settled twice. The token is this request's from now on.
				held = { ...recorded, at: intent.at, owner: randomUUID() };
				resumed = true;
			} else if (Date.now() - new Date(recorded.at).getTime() < CHANGE_INTENT_LEASE_MS) {
				throw new ConflictException(
					'SUBSCRIPTION_CHANGE_IN_FLIGHT: another change to this subscription is being settled. Retry once it has been applied.'
				);
			} else {
				// Resolved here, before the transaction: the stores it asks and the order path take connections of their own.
				let state: 'APPLIED' | ISettlementState;

				try {
					state = await this.resolveAbandonedChange(subscription, recorded);
				} catch (error) {
					throw new ConflictException(
						error instanceof ProrationInFlight
							? 'SUBSCRIPTION_CHANGE_IN_FLIGHT: an earlier change to this subscription is still being settled. Retry once it has been applied.'
							: 'SUBSCRIPTION_CHANGE_UNRESOLVED: an earlier change to this subscription could not be resolved yet; it stays recorded. Retry later.'
					);
				}

				if (state === 'APPLIED') {
					// This change was priced on the row before the earlier one took hold, so it is read again.
					throw new ConflictException(
						'SUBSCRIPTION_CHANGE_APPLIED_FIRST: an earlier change to this subscription, already settled, was applied first. Read the subscription again and retry.'
					);
				}

				if (state !== 'UNSETTLED' && this.noteReversal(metadata, recorded, state)) {
					replaced = { intent: recorded, state };
				}

				this.logger.warn(
					`Subscription ${subscription.id}: the change recorded at ${recorded.at} (${recorded.key}) was abandoned and is replaced; its settlement is ${state}.`
				);
			}
		}

		if (held === intent) {
			held = { ...intent, owner: randomUUID() };
		}

		metadata[CHANGE_INTENT] = held;

		const predicate = this.readVersionPredicate(subscription, expectation);

		await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
			if (held.planId) {
				await lockPlanRow(manager, held.planId, 'share');

				const plan = await manager.findOne(SubscriptionPlan, { where: { id: held.planId } });

				if (!plan || plan.isActive === false) {
					throw new BadRequestException(
						'SUBSCRIPTION_PLAN_INACTIVE: the plan this change moves to is no longer active, so the subscription may not be moved onto it.'
					);
				}

				if (plan.currency && plan.currency !== subscription.currency) {
					throw new BadRequestException(
						`SUBSCRIPTION_CURRENCY_MISMATCH: the plan is priced in ${plan.currency} and the subscription is billed in ${subscription.currency}.`
					);
				}
			}

			// A change of lines reserves the plan the subscription is on, which its own live status already holds: the
			// reservation is also what a billing pass finds an abandoned change by (`recoverAbandonedChanges`).
			await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
				where: currentScope(),
				id: subscription.id,
				expectation: predicate,
				patch: { metadata, reservedPlanId: held.planId ?? subscription.planId }
			});

			if (replaced) {
				await this.emit(
					'subscription.settlement-reversal-required',
					subscription.id,
					this.reversalEvent(subscription.id, replaced.intent, replaced.state),
					manager
				);
			}
		});

		return { intent: held, resumed };
	}

	/**
	 * Settles a recorded change: charges it through the order path, writes its `CREDIT` adjustment, or does nothing
	 * for a waived one. Runs outside any transaction (`applyChange`).
	 *
	 * @param subscription The subscription, as the change read it.
	 * @param intent The record the change settles under.
	 * @param progress Set once the settlement reaches the order path or the credit's row: from there on a failure may
	 * have left money moved.
	 * @returns Whether money moved outside the subscription's own row: a charge, or a `CREDIT` adjustment written.
	 */
	private async settleChange(
		subscription: Subscription,
		intent: IChangeIntent,
		progress: { started: boolean }
	): Promise<boolean> {
		if (intent.settlement === 'CHARGED') {
			await this.chargeProration(subscription, intent, progress);

			return true;
		}

		if (intent.settlement === 'DEFERRED') {
			return await this.appendCredit(subscription, intent, progress);
		}

		return false;
	}

	/**
	 * Applies a settled change: the plan, the quantity, the metadata and the recurring lines it moves, with the record
	 * and the reservation cleared, in one short transaction — the versioned write of the subscription and the lines on
	 * the same manager, as a scheduled change is applied. Lines written after the record was cleared could fail with the
	 * settlement made and nothing left to resume.
	 *
	 * The write is built from the row as it is now, not as the change read it: a billing pass or an edit that moved the
	 * row since keeps what it wrote (the credit a pass consumed, the calendar it advanced), and the carried credit is
	 * added to what is carried now. A write that loses its race reads the row again and is made again, for as long as
	 * the record is this change's. A record that is gone was applied by a request resuming the same change — the row
	 * lists its key among those applied — or replaced, and then the settlement stands without its change and is recorded
	 * for reversal rather than lost.
	 *
	 * @param id The subscription.
	 * @param intent The record the change was settled under, which carries what it applies.
	 * @param moved Whether the settlement moved money outside the row.
	 * @throws ConflictException with `SUBSCRIPTION_CHANGE_SUPERSEDED` when the record was replaced.
	 * @throws ApiException with `ENTITY_VERSION_CONFLICT` when the row kept moving; the record stays, and repeating the
	 * change applies it without settling it again.
	 */
	private async applySettledChange(id: ID, intent: IChangeIntent, moved: boolean): Promise<void> {
		for (let attempt = 1; ; attempt += 1) {
			try {
				await this.applySettledChangeOnce(id, intent, moved);

				return;
			} catch (error) {
				if (attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				// Whatever stopped the apply — the row kept moving, it could not be read, a line could not be written — the
				// settlement stands. A record that is no longer this change's is not marked (`markSettled` checks).
				if (moved) {
					await this.markSettled(id, intent);
				}

				throw error;
			}
		}
	}

	/**
	 * One attempt of {@link applySettledChange}: read the row, and write the change onto it.
	 *
	 * @param id The subscription.
	 * @param intent The record the change was settled under.
	 * @param moved Whether the settlement moved money outside the row.
	 */
	private async applySettledChangeOnce(id: ID, intent: IChangeIntent, moved: boolean): Promise<void> {
		const current = await this.findOneScoped(id);
		const metadata: Record<string, unknown> = { ...(current.metadata ?? {}) };
		const applied = Array.isArray(metadata[APPLIED_CHANGES]) ? (metadata[APPLIED_CHANGES] as string[]) : [];

		if (this.changeIntentOf(metadata)?.key !== intent.key) {
			if (applied.includes(intent.key)) {
				return;
			}

			if (moved) {
				await this.recordReversal(id, intent, 'SETTLED');
			}

			throw new ConflictException(
				`SUBSCRIPTION_CHANGE_SUPERSEDED: another change replaced this one before it could be applied${
					moved ? '; its settlement is recorded on the subscription for reversal' : ''
				}. Read the subscription again.`
			);
		}

		if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(current.status)) {
			// The subscription ended while the change was being settled: it takes no change. What the change settled is
			// recorded for reversal and announced, and the record and the reservation go, in one write.
			const noted = moved && this.noteReversal(metadata, intent, 'SETTLED');

			delete metadata[CHANGE_INTENT];

			await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
				await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
					where: currentScope(),
					id,
					expectation: this.readVersionPredicate(current, ANY_VERSION),
					patch: { metadata, reservedPlanId: null }
				});

				if (noted) {
					await this.emit(
						'subscription.settlement-reversal-required',
						id,
						this.reversalEvent(id, intent, 'SETTLED'),
						manager
					);
				}
			});

			throw new ConflictException(
				`SUBSCRIPTION_CHANGE_NOT_APPLIED: the subscription ended while this change was being settled${
					moved ? '; its settlement is recorded on the subscription for reversal' : ''
				}.`
			);
		}

		if (intent.planId) {
			// A plan change re-states the discount: the new plan's terms replace whatever the old one
			// was sold with, and a plan that grants none must not inherit the previous one's.
			this.restateDiscount(metadata, intent.discountPercentage ?? undefined);

			// And it replaces the plan change scheduled for the next period when it was decided: the latest decision about
			// the plan holds, so an upgrade made now is not undone at the renewal by a downgrade scheduled before it. One
			// scheduled after it, while it was being settled, is the later decision, and stays.
			const scheduled = this.scheduleIdentity(metadata[SCHEDULED_PLAN_CHANGE]);

			if (!scheduled || intent.replacesSchedule === undefined || scheduled === intent.replacesSchedule) {
				delete metadata[SCHEDULED_PLAN_CHANGE];
			}
		}

		const net = Money.of(intent.net, intent.currency);

		if (intent.settlement === 'WAIVED' && net.isPositive()) {
			metadata[WAIVED_PRORATIONS] = [
				...((metadata[WAIVED_PRORATIONS] as unknown[]) ?? []),
				{ amount: intent.net, currency: intent.currency, at: intent.at, description: intent.description }
			];
		} else if (intent.settlement === 'DEFERRED') {
			// **The carried credit accumulates; it does not replace.** Assigning the new amount outright
			// meant that two downgrades inside one period left only the second one's credit on the row and
			// the first one simply stopped existing — the customer was owed 30.97 and 12.00 and was given
			// 12.00. The money itself moves when the next cycle consumes what is carried here, which is
			// what doc 11 §10.8 states: "no money moves now; a `CREDIT` adjustment is attached to the
			// **next** billing order".
			const carried = this.pendingCreditOf(metadata, intent.currency);
			const total = carried ? carried.add(net).round() : net;

			metadata[PENDING_CREDIT] = {
				amount: total.toStorageString(),
				currency: intent.currency,
				at: intent.at,
				description: intent.description
			};
		}

		delete metadata[CHANGE_INTENT];
		metadata[APPLIED_CHANGES] = [...applied.filter((key) => key !== intent.key), intent.key].slice(
			-APPLIED_CHANGES_KEPT
		);

		await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
			await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
				where: currentScope(),
				id,
				expectation: this.readVersionPredicate(current, ANY_VERSION),
				patch: {
					...(intent.planId ? { planId: intent.planId } : {}),
					...(intent.quantity !== undefined && intent.quantity !== null ? { quantity: intent.quantity } : {}),
					metadata,
					reservedPlanId: null
				}
			});

			try {
				if (intent.replaceLines) {
					await this.itemService.writePreparedItems(manager, id, intent.items ?? []);
				} else {
					await this.itemService.writeQuantities(manager, id, intent.items ?? []);
				}
			} catch (error) {
				// The lines are written on the transaction's repository, not through `CrudService`, so a refused write is
				// answered here as `transactionWriter` answers one: a 400 that carries none of the database's internals.
				// The service's own refusals (a line that is not there) pass as they are.
				if (error instanceof HttpException) {
					throw error;
				}

				const redacted = redactDatabaseError(error);

				this.logger.error(
					`The database refused a line write of subscription ${id}: ${
						redacted instanceof Error ? redacted.message : String(redacted)
					}`
				);

				throw new BadRequestException(toClientSafeError(error));
			}
		});
	}

	/**
	 * Writes on a change's record that its settlement was made, when the apply that should have followed could not be
	 * written: the record then says so itself, for as long as it stands, rather than through a claim whose retention
	 * ends. A mark that cannot be written is logged; the claim still replays the charge until its retention ends, and the
	 * order path replays its own key.
	 *
	 * @param id The subscription.
	 * @param intent The record the settlement was made under.
	 */
	private async markSettled(id: ID, intent: IChangeIntent): Promise<void> {
		for (let attempt = 1; ; attempt += 1) {
			try {
				const current = await this.findOneScoped(id);
				const metadata: Record<string, unknown> = { ...(current.metadata ?? {}) };
				const recorded = this.changeIntentOf(metadata);

				if (recorded?.key !== intent.key || recorded.settledAt) {
					return;
				}

				metadata[CHANGE_INTENT] = { ...recorded, settledAt: new Date().toISOString(), moved: true };

				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id,
					expectation: this.readVersionPredicate(current, ANY_VERSION),
					patch: { metadata }
				});

				return;
			} catch (error) {
				if (attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				this.logger.error(
					`Subscription ${id}: the change ${intent.key} was settled and not applied, and its record could not be marked settled: ${
						(error as Error)?.message ?? error
					}`
				);

				return;
			}
		}
	}

	/**
	 * Releases a change whose settlement failed: the record and the reservation go, while this request still holds the
	 * record — a request that resumed it meanwhile holds it now, and may be charging it. A release that cannot be written is logged rather than raised — the caller is answered with the
	 * settlement's own failure — and the record it leaves lapses after {@link CHANGE_INTENT_LEASE_MS}.
	 *
	 * @param id The subscription.
	 * @param intent The record the change was to settle under.
	 */
	private async releaseChange(id: ID, intent: IChangeIntent): Promise<void> {
		for (let attempt = 1; ; attempt += 1) {
			try {
				const current = await this.findOneScoped(id);
				const metadata: Record<string, unknown> = { ...(current.metadata ?? {}) };

				const recorded = this.changeIntentOf(metadata);

				if (recorded?.key !== intent.key || recorded.owner !== intent.owner) {
					return;
				}

				delete metadata[CHANGE_INTENT];

				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id,
					expectation: this.readVersionPredicate(current, ANY_VERSION),
					patch: { metadata, reservedPlanId: null }
				});

				return;
			} catch (error) {
				if (attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				this.logger.error(
					`Subscription ${id}: the change ${intent.key} was not settled and its record could not be released: ${
						(error as Error)?.message ?? error
					}`
				);

				return;
			}
		}
	}

	/**
	 * Records a settlement that stands without its change, for an operator to reverse, and announces it with
	 * `subscription.settlement-reversal-required` in the same transaction. Recorded once per change: a second record
	 * of the same key only replaces one whose settlement was unknown with one known to have moved money.
	 *
	 * @param id The subscription.
	 * @param intent The record the settlement was made under.
	 * @param state Whether it moved money, or nothing can tell.
	 */
	private async recordReversal(id: ID, intent: IChangeIntent, state: Exclude<ISettlementState, 'UNSETTLED'>): Promise<void> {
		for (let attempt = 1; ; attempt += 1) {
			const current = await this.findOneScoped(id);
			const metadata: Record<string, unknown> = { ...(current.metadata ?? {}) };

			if (!this.noteReversal(metadata, intent, state)) {
				return;
			}

			try {
				await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
					await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
						where: currentScope(),
						id,
						expectation: this.readVersionPredicate(current, ANY_VERSION),
						patch: { metadata }
					});
					await this.emit(
						'subscription.settlement-reversal-required',
						id,
						this.reversalEvent(id, intent, state),
						manager
					);
				});

				return;
			} catch (error) {
				if (attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				// The last place the settlement is written down when the subscription cannot take it.
				this.logger.error(
					`Subscription ${id}: the settlement ${intent.key} (${intent.settlement} ${intent.net} ${intent.currency}) stands without its change and could not be recorded for reversal.`
				);

				throw error;
			}
		}
	}

	/**
	 * Adds a settlement to the record of those to reverse, in place.
	 *
	 * @param metadata The subscription's metadata, edited in place.
	 * @param intent The record the settlement was made under.
	 * @param state Whether it moved money, or nothing can tell.
	 * @returns False when the record already holds the settlement as surely, and nothing changed.
	 */
	private noteReversal(
		metadata: Record<string, unknown>,
		intent: IChangeIntent,
		state: Exclude<ISettlementState, 'UNSETTLED'>
	): boolean {
		const recorded = Array.isArray(metadata[SETTLEMENT_REVERSALS])
			? [...(metadata[SETTLEMENT_REVERSALS] as Array<Record<string, unknown>>)]
			: [];
		const index = recorded.findIndex((entry) => entry?.['key'] === intent.key);

		if (index >= 0 && (recorded[index]['settled'] === 'SETTLED' || state === 'UNKNOWN')) {
			return false;
		}

		const entry = {
			key: intent.key,
			settlement: intent.settlement,
			amount: intent.net,
			currency: intent.currency,
			planId: intent.planId,
			periodStart: intent.periodStart,
			description: intent.description,
			settled: state,
			at: new Date().toISOString()
		};

		if (index >= 0) {
			recorded[index] = entry;
		} else {
			recorded.push(entry);
		}

		metadata[SETTLEMENT_REVERSALS] = recorded;

		return true;
	}

	/**
	 * @param id The subscription.
	 * @param intent The record the settlement was made under.
	 * @param state Whether it moved money, or nothing can tell.
	 * @returns What `subscription.settlement-reversal-required` carries.
	 */
	private reversalEvent(id: ID, intent: IChangeIntent, state: Exclude<ISettlementState, 'UNSETTLED'>): Record<string, unknown> {
		return {
			subscriptionId: id,
			key: intent.key,
			settlement: intent.settlement,
			amount: intent.net,
			currency: intent.currency,
			planId: intent.planId,
			periodStart: intent.periodStart,
			settled: state
		};
	}

	/**
	 * Resolves a change abandoned past {@link CHANGE_INTENT_LEASE_MS}, for a change meeting it (`reserveChange`) and for
	 * the billing pass (`recoverAbandonedChange`).
	 *
	 * - Its settlement is known to have moved money: the customer paid for the change, so it takes hold, applied from its
	 *   record, rather than being reversed for having waited. A repeat of it afterwards nets nothing.
	 * - Nothing can tell whether it did — a charge whose claim is still held or gone, a credit whose claim is held — and the
	 *   change was recorded inside {@link CHANGE_REPLAY_WINDOW_MS}: its settlement is made again under its own key, which
	 *   the order path answers with the order already made, or by making the one never made, and the credit's row is found
	 *   by its key or written once; then it is applied. Replacing it instead let a second charge be raised under another
	 *   key while the first might stand. A claim another request still holds stops this with `ProrationInFlight`.
	 * - Past that window raising it again could charge twice, so it is `UNKNOWN`: the caller records it for reversal, and an
	 *   operator settles it from that record.
	 * - It moved nothing: `UNSETTLED`, and the caller clears or replaces it.
	 * - The subscription ended meanwhile: nothing is applied or raised again; what moved (`SETTLED`) or may have
	 *   (`UNKNOWN`) is recorded for reversal by the caller.
	 *
	 * @param subscription The subscription, as read.
	 * @param recorded The abandoned record.
	 * @returns `APPLIED`, or the state the caller clears or replaces the record in.
	 * @throws ProrationInFlight when the settlement is still held by another request; another failure of the settlement
	 * made again is raised as it is, and the record stays.
	 */
	private async resolveAbandonedChange(
		subscription: Subscription,
		recorded: IChangeIntent
	): Promise<'APPLIED' | ISettlementState> {
		const state = await this.settlementOf(subscription, recorded);

		if (state === 'UNSETTLED') {
			return 'UNSETTLED';
		}

		// A subscription that ended since takes no change and is charged nothing more: what the change settled is recorded
		// for reversal as it stands, and nothing is raised again for it.
		if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status)) {
			return state;
		}

		let moved = true;

		if (state === 'UNKNOWN') {
			if (Date.now() - new Date(recorded.recordedAt ?? recorded.at).getTime() >= CHANGE_REPLAY_WINDOW_MS) {
				return 'UNKNOWN';
			}

			moved = await this.settleChange(subscription, recorded, { started: false });
		}

		await this.applySettledChange(subscription.id, recorded, moved);

		return 'APPLIED';
	}

	/**
	 * Whether an abandoned change's settlement moved money: as its record says when it was marked settled
	 * (`markSettled`), otherwise as the stores that took it tell. A charge is known settled only by its completed claim;
	 * a claim still held, or none at all, proves nothing — a completed claim is deleted once its retention ends — so the
	 * charge is unknown. A credit is known by its `CREDIT` row, which carries the change's key and is never deleted.
	 *
	 * @param subscription The subscription.
	 * @param intent The abandoned record.
	 * @returns `SETTLED`, `UNKNOWN`, or `UNSETTLED` when nothing moved.
	 */
	private async settlementOf(subscription: Subscription, intent: IChangeIntent): Promise<ISettlementState> {
		if (intent.settledAt) {
			return intent.moved ? 'SETTLED' : 'UNSETTLED';
		}

		if (intent.settlement === 'CHARGED') {
			const claim = await this.idempotencyService.findByKey(PRORATION_SCOPE, intent.key);

			return claim?.status === IdempotencyStatus.COMPLETED ? 'SETTLED' : 'UNKNOWN';
		}

		if (intent.settlement === 'DEFERRED') {
			const owner = await this.currentPeriodBilling(subscription, intent.periodStart);
			const rows = owner
				? await this.adjustmentService.findByOwner(AdjustmentOwnerType.SUBSCRIPTION_BILLING, owner.id)
				: [];

			if (rows.some((row) => row.metadata?.['changeKey'] === intent.key)) {
				return 'SETTLED';
			}

			const claim = await this.idempotencyService.findByKey(PRORATION_CREDIT_SCOPE, intent.key);

			return claim?.status === IdempotencyStatus.IN_PROGRESS ? 'UNKNOWN' : 'UNSETTLED';
		}

		return 'UNSETTLED';
	}

	/**
	 * @param scheduled The change scheduled for the next period, as stored, or nothing.
	 * @returns What tells that entry from any other — the hash of its members in a fixed order, so the same entry read
	 * twice gives the same answer whichever order its JSON column hands the members back in, signed or not — or null
	 * when there is none.
	 */
	private scheduleIdentity(scheduled: unknown): string | null {
		if (!scheduled || typeof scheduled !== 'object') {
			return null;
		}

		const canonical = (value: unknown): unknown =>
			Array.isArray(value)
				? value.map(canonical)
				: value && typeof value === 'object' && !(value instanceof Date)
				? Object.fromEntries(
						Object.keys(value as Record<string, unknown>)
							.sort()
							.map((key) => [key, canonical((value as Record<string, unknown>)[key])])
				  )
				: value instanceof Date
				? value.toISOString()
				: value;

		return this.hash({ scheduled: canonical(scheduled) });
	}

	/**
	 * @param metadata A subscription's metadata.
	 * @returns The change recorded on it, or null when none is.
	 */
	private changeIntentOf(metadata: Record<string, unknown> | undefined): IChangeIntent | null {
		const recorded = metadata?.[CHANGE_INTENT] as IChangeIntent | undefined;

		return recorded && typeof recorded === 'object' && typeof recorded.key === 'string' ? recorded : null;
	}

	/**
	 * The lines a change of lines builds on.
	 *
	 * The lines the subscription has, unless it has no current period and a change of lines is already recorded: with
	 * no period a change of lines is recorded rather than made (`applyChange`), and a second one built on the lines the
	 * subscription has replaced the first, which was then missing from the first bill. It builds on the recorded lines.
	 *
	 * @param subscription The subscription being changed.
	 * @returns The lines, in position order.
	 */
	private async linesToEdit(
		subscription: Subscription
	): Promise<Array<Omit<IPricedLine, 'position'> & { position?: number }>> {
		const pending = subscription.metadata?.[SCHEDULED_PLAN_CHANGE] as IScheduledPlanChange | undefined;
		const recordsLines = !subscription.currentPeriodStart || !subscription.currentPeriodEnd;

		if (
			recordsLines &&
			!!pending &&
			verifyScheduledChange(subscription.id, pending) &&
			!pending.planId &&
			Array.isArray(pending.items) &&
			pending.items.length
		) {
			return pending.items.map((line) => ({ ...line }));
		}

		return (await this.itemService.findForSubscription(subscription.id)).map((row) => ({
			variantId: row.variantId,
			quantity: row.quantity,
			unitPrice: row.unitPrice,
			position: row.position
		}));
	}

	/**
	 * Restates the discount a plan change carries: the new plan's terms replace whatever the old one was sold with,
	 * and a plan that grants none leaves none behind.
	 *
	 * @param metadata The subscription's metadata, edited in place.
	 * @param discountPercentage The new plan's discount, when it grants one.
	 */
	private restateDiscount(metadata: Record<string, unknown>, discountPercentage?: string): void {
		if (discountPercentage === undefined) {
			delete metadata[DISCOUNT_OVERRIDE];
		} else {
			metadata[DISCOUNT_OVERRIDE] = discountPercentage;
		}
	}

	/**
	 * What the change scheduled for a period makes of the subscription when the cycle opening that period applies it.
	 * Reads only: the cycle applies the answer (`applyScheduledChange`) and the upcoming-billing preview prices it.
	 *
	 * A change is due once the period it was recorded for opens: its `effectiveAt`, the end of the period it was
	 * recorded in, is at or before the start of the period being billed. A plan change is checked again against the
	 * plan as it stands then, as `changePlan` checks it: a plan that may no longer be taken up (deactivated, gone, its
	 * target no longer sellable) or that is priced in another currency now refuses the change, and the period opens on
	 * the plan the subscription is on. Its lines are priced from the plan then, over the lines the subscription has then.
	 *
	 * @param subscription The subscription being billed.
	 * @param periodStart The start of the period the cycle bills.
	 * @returns Null when no change is due; otherwise the metadata without the change, and either why the change is
	 * refused or the lines (and, for a plan change, the plan) the period opens on.
	 */
	private async scheduledChangeAt(
		subscription: Subscription,
		periodStart: Date
	): Promise<{
		change: IScheduledPlanChange;
		metadata: Record<string, unknown>;
		refused?: string;
		plan?: SubscriptionPlan;
		quantity?: DecimalString;
		items?: IPricedLine[];
	} | null> {
		const change = subscription.metadata?.[SCHEDULED_PLAN_CHANGE] as IScheduledPlanChange | undefined;

		if (!change || typeof change !== 'object') {
			return null;
		}

		if (change.effectiveAt && new Date(change.effectiveAt).getTime() > periodStart.getTime()) {
			return null;
		}

		const metadata: Record<string, unknown> = { ...(subscription.metadata ?? {}) };

		delete metadata[SCHEDULED_PLAN_CHANGE];

		// Only what this service recorded and signed is applied (`verifyScheduledChange`): an entry a caller's metadata
		// wrote before the key was reserved, or through an instance that does not reserve it yet, may still be on the row,
		// and its lines or quantity were never checked by anything. A plan alone, the shape the service wrote before it
		// signed anything, still takes hold: the plan is checked again below and the lines are priced from it.
		const trusted = verifyScheduledChange(subscription.id, change);

		// A signature that is there and does not verify is refused outright, rather than read as the unsigned shape: the
		// change was recorded with lines or a quantity it can no longer prove (an edited entry, a key since removed), and
		// applying its plan without them would bill terms nobody asked for. The refusal is told, so it is not silent.
		if (!trusted && change.signature !== undefined) {
			return {
				change,
				metadata,
				refused:
					'SUBSCRIPTION_SCHEDULED_CHANGE_UNTRUSTED: the scheduled change carries a signature that does not verify.'
			};
		}

		if (!change.planId) {
			if (!trusted || !Array.isArray(change.items) || !change.items.length) {
				return {
					change,
					metadata,
					refused:
						'SUBSCRIPTION_SCHEDULED_CHANGE_UNTRUSTED: the scheduled change names no plan and no recurring lines this service recorded.'
				};
			}

			try {
				// Checked again as a change of lines made now is checked: the variants still sellable and the set well formed.
				const items = await this.itemService.prepareItems(
					change.items.map((line) => ({
						variantId: line.variantId,
						quantity: line.quantity,
						unitPrice: line.unitPrice,
						position: line.position,
						...(line.metadata ? { metadata: line.metadata } : {})
					})),
					subscription.currency,
					subscription.customerId
				);

				return { change, metadata, items };
			} catch (error) {
				if (error instanceof BadRequestException || error instanceof NotFoundException) {
					return { change, metadata, refused: error.message };
				}

				throw error;
			}
		}

		const quantity = trusted ? change.quantity : undefined;

		try {
			const plan = await this.planService.assertSubscribable(change.planId);

			if (plan.currency && plan.currency !== subscription.currency) {
				return {
					change,
					metadata,
					refused: `SUBSCRIPTION_CURRENCY_MISMATCH: the plan is priced in ${plan.currency} and the subscription is billed in ${subscription.currency}.`
				};
			}

			// The cycle's ceiling was checked against the plan the subscription is leaving (`billCycle`), so the plan it
			// moves to is checked here: a plan that bills at most N cycles, already used, does not bill this one.
			if (
				plan.maxBillingCycles !== undefined &&
				plan.maxBillingCycles !== null &&
				(subscription.billingCycleCount ?? 0) >= plan.maxBillingCycles
			) {
				return {
					change,
					metadata,
					refused: `SUBSCRIPTION_CYCLE_CEILING_REACHED: the plan bills at most ${plan.maxBillingCycles} cycles, which the subscription has already used.`
				};
			}

			const existing = await this.itemService.findForSubscription(subscription.id);
			const items = await this.planLines(subscription, plan, existing, quantity);

			this.restateDiscount(
				metadata,
				plan.discountPercentage !== undefined && plan.discountPercentage !== null
					? String(plan.discountPercentage)
					: undefined
			);

			return { change, metadata, plan, quantity, items };
		} catch (error) {
			// The plan's own answer (inactive, gone, its target or a line no longer sellable) refuses the change; anything
			// else fails the cycle, which is retried, rather than dropping a change the customer asked for.
			if (error instanceof BadRequestException || error instanceof NotFoundException) {
				return { change, metadata, refused: error.message };
			}

			throw error;
		}
	}

	/**
	 * Applies the change scheduled for the period a cycle opens, before the period is priced (`executeCycle`).
	 *
	 * One transaction, the claim first: the plan, the quantity, the restated discount and the cleared change are one
	 * write predicated on the version the change was read at, and the lines follow it on the same transaction. A change
	 * made meanwhile (a plan change made now, a change recorded again) moves the version, so the claim matches nothing
	 * before any line is written and the change is read again rather than overwritten; a failure after the claim rolls
	 * both back. A refused change is cleared and told (`subscription.scheduled-change-refused`) in one transaction too,
	 * so a retry cannot find it cleared and its notice never written, and the period opens on the plan the subscription
	 * is on. A cycle row an earlier attempt wrote for the period (a retry of a failed charge) is restated on the same
	 * transaction (`restateUnsettled`): its end moves to the new plan's cadence and its amount to what the period is now
	 * priced at, so a payment recorded meanwhile cannot leave the new period on the old amount.
	 *
	 * The plan the change moves to is read again under its row lock, as `createSubscription` reads it, and has to be the
	 * plan the change was priced on; a plan changed meanwhile has the change read again (`ScheduledPlanMoved`). A claim
	 * lost to a write that took the change away (a plan change made now clears it) stops the cycle: it read the plan,
	 * the lines and the metadata before that write, and the next pass bills the subscription as the write left it.
	 *
	 * @param id The subscription being billed.
	 * @param periodStart The start of the period the cycle bills.
	 * @param spend The reader the cycle's subscription writes take their expectation from.
	 * @param cycle The row an earlier attempt wrote for the period, when there is one.
	 * @param current The plan the subscription is on, which a change of lines alone opens the period on.
	 * @param chargeClaim The token of the charge claim the cycle holds on that row, which its restatement names.
	 * @returns Null when no change was due; otherwise the subscription as the change left it, with the plan the period
	 * opens on when the change was applied, and without one when it was refused.
	 */
	private async applyScheduledChange(
		id: ID,
		periodStart: Date,
		spend: () => IVersionExpectation,
		cycle: SubscriptionBilling | null,
		current: SubscriptionPlan,
		chargeClaim?: string
	): Promise<{ subscription: Subscription; plan?: SubscriptionPlan } | null> {
		for (let attempt = 1; ; attempt += 1) {
			const subscription = await this.findOneScoped(id);
			const due = await this.scheduledChangeAt(subscription, periodStart);

			if (!due) {
				if (attempt > 1) {
					throw new ConflictException(
						'SUBSCRIPTION_CHANGED_DURING_CYCLE: the subscription changed while its billing cycle was opening; the next billing pass bills it as it now stands.'
					);
				}

				return null;
			}

			const stated = spend();
			const lines = due.refused ? undefined : due.items;

			try {
				await this.typeOrmSubscriptionRepository.manager.transaction(async (manager) => {
					if (lines && due.plan) {
						// A plan update holds this lock while it counts the plan's live subscriptions, so it either committed
						// before (and the plan is read here as it left it) or waits for this change to commit (and counts it).
						await lockPlanRow(manager, due.plan.id, 'share');

						const current = await manager.findOne(SubscriptionPlan, { where: { id: due.plan.id } });

						if (scheduledPlanTerms(current) !== scheduledPlanTerms(due.plan)) {
							throw new ScheduledPlanMoved();
						}
					}

					await commitVersionedUpdate<Subscription>(this.transactionWriter(manager), {
						where: currentScope(),
						id,
						expectation: this.readVersionPredicate(subscription, stated),
						patch: lines
							? {
									...(due.plan ? { planId: due.plan.id } : {}),
									...(due.quantity !== undefined ? { quantity: due.quantity } : {}),
									metadata: due.metadata
							  }
							: { metadata: due.metadata }
					});

					if (lines) {
						await this.itemService.writePreparedItems(manager, id, lines);

						if (cycle) {
							// Priced as `executeCycle` prices the period (`priceCycle`), on the lines, plan and metadata the
							// change opens it on, so the reprice that follows the commit finds nothing left to restate.
							const opensOn = due.plan ?? current;
							const { gross, discount, net } = priceCycle({
								items: lines,
								currency: subscription.currency,
								plan: opensOn,
								metadata: due.metadata
							});
							const end = due.plan
								? periodFrom(periodStart, this.planService.cadenceOf(due.plan)).end
								: null;

							await this.billingService.restateUnsettled(
								cycle.id,
								{
									...(end && new Date(cycle.periodEnd).getTime() !== end.getTime()
										? { periodEnd: end }
										: {}),
									amount: net.toStorageString(),
									pricing: { gross: gross.toStorageString(), discount: discount.toStorageString() }
								},
								manager,
								chargeClaim
							);
						}
					} else {
						await this.emit(
							'subscription.scheduled-change-refused',
							id,
							{
								subscriptionId: id,
								planId: due.change.planId ?? null,
								periodStart,
								reason: due.refused ?? null
							},
							manager
						);
					}
				});
			} catch (error) {
				if (
					stated.wildcard &&
					attempt < METADATA_EDIT_ATTEMPTS &&
					(isVersionConflict(error) || error instanceof ScheduledPlanMoved)
				) {
					continue;
				}

				throw error;
			}

			const opened = await this.findOneScoped(id);

			if (!lines) {
				this.logger.warn(
					`Subscription ${id}: the change scheduled for the period from ${periodStart.toISOString()} was refused: ${due.refused}`
				);

				return { subscription: opened };
			}

			return { subscription: opened, plan: await this.planService.findOneScoped(opened.planId) };
		}
	}

	/**
	 * Charges the difference a change produced, through the ordinary order path.
	 *
	 * The charge is claimed under a key derived from the change itself — the subscription, the amount
	 * and the period it belongs to — rather than from the moment the request arrived, so repeating the
	 * identical change inside one period settles it once and a *different* change in the same period
	 * still settles on its own account.
	 *
	 * @param subscription The subscription that changed.
	 * @param intent The recorded change (`reserveChange`): what is owed, positive, the period it was priced in, and the
	 * key the charge is claimed and raised under.
	 * @param progress Set just before the order path is called: from there on a failure may have left a charge raised.
	 * @throws BadRequestException when the order capability is not registered, or when the remembered
	 * payer may not be charged.
	 * @throws ProrationInFlight when the identical change is already being settled.
	 */
	private async chargeProration(
		subscription: Subscription,
		intent: IChangeIntent,
		progress: { started: boolean }
	): Promise<void> {
		// The record's own amount and period, so a change resumed after a renewal is claimed as it was first claimed.
		const amount = intent.net;
		const periodStart = intent.periodStart;
		const key = intent.key;
		const requestHash = this.hash({ subscriptionId: subscription.id, amount, periodStart });
		// A charge already made is recognised before the order capability or the payer is asked again: a resumed change
		// whose payer was revoked since would otherwise be refused, and its charge taken for one never made. Read only; a
		// missing claim is taken below, after the checks, so a refused request leaves none behind.
		const made = await this.idempotencyService.findByKey(PRORATION_SCOPE, key);

		if (made?.status === IdempotencyStatus.COMPLETED && made.requestHash === requestHash) {
			return;
		}

		if (!this.orderGateway) {
			throw new BadRequestException(
				'SUBSCRIPTION_ORDER_GATEWAY_UNAVAILABLE: the order capability is not registered, so the difference this change produced cannot be charged.'
			);
		}

		const payer = await this.resolvePayer(subscription);

		if (payer.refusal) {
			throw new BadRequestException(`${payer.refusal.code}: ${payer.refusal.message}`);
		}

		const claim = await this.idempotencyService.claim({ scope: PRORATION_SCOPE, key, requestHash });

		if (claim.outcome === IdempotencyOutcome.REPLAYED) {
			// This exact change was already charged for this period. The caller gets the same answer
			// rather than a second charge, which is the whole point of settling under a derived key.
			return;
		}

		if (claim.outcome === IdempotencyOutcome.IN_FLIGHT || claim.outcome === IdempotencyOutcome.REUSED_KEY) {
			throw new ProrationInFlight();
		}

		progress.started = true;

		const result = await this.orderGateway.raiseProrationOrder({
			subscriptionId: subscription.id,
			customerId: subscription.customerId,
			currency: subscription.currency,
			amount,
			description: intent.description,
			paymentAccountHolderId: payer.accountHolderId,
			paymentMethodTokenId: payer.paymentMethodTokenId,
			idempotencyKey: key
		});

		await this.idempotencyService.complete(claim.record, {
			responseStatus: 200,
			resourceType: 'order',
			resourceId: result?.orderId
		});
	}

	/**
	 * Writes a proration credit against the cycle it will reduce.
	 *
	 * A credit is an adjustment on a billing row rather than a smaller amount, so the decision stays
	 * visible in the ledger at the moment it was taken. The period this attaches to has already settled,
	 * so this row moves no money: the money moves when the next cycle consumes the amount the change
	 * carried on the subscription (`consumePendingCredit`). When the current period has no row at all —
	 * which happens when a change lands after the period settled and before the next cycle opened —
	 * there is nothing to attach the record to and the carried amount is the whole of it.
	 *
	 * **Once per change.** The row carries the change's key, and is written under a claim of that key: a retry of a
	 * change whose apply failed resumes its record (`reserveChange`) and finds the row rather than appending a second
	 * one, two requests resuming one change at once are serialized by the claim, and a claim taken over from an attempt
	 * that stopped after writing the row finds it too.
	 *
	 * @param subscription The subscription that changed.
	 * @param intent The recorded change (`reserveChange`): the negative difference it produced, the period it was priced
	 * in (whose cycle the row is written against, also when it is resumed after a renewal) and its key.
	 * @param progress Set once the row may be written: from there on a failure may have left it written.
	 * @returns Whether the cycle carries the change's `CREDIT` row: false when the period has no cycle to attach it to.
	 * @throws ProrationInFlight when another request is writing the same change's row.
	 */
	private async appendCredit(
		subscription: Subscription,
		intent: IChangeIntent,
		progress: { started: boolean }
	): Promise<boolean> {
		const owner = await this.currentPeriodBilling(subscription, intent.periodStart);

		if (!owner) {
			return false;
		}

		const amount = intent.net;
		const key = intent.key;
		const claim = await this.idempotencyService.claim({
			scope: PRORATION_CREDIT_SCOPE,
			key,
			requestHash: this.hash({ subscriptionId: subscription.id, billingId: owner.id, amount })
		});

		if (claim.outcome === IdempotencyOutcome.REPLAYED) {
			return true;
		}

		if (claim.outcome === IdempotencyOutcome.IN_FLIGHT || claim.outcome === IdempotencyOutcome.REUSED_KEY) {
			throw new ProrationInFlight();
		}

		progress.started = true;

		const written = (await this.adjustmentService.findByOwner(AdjustmentOwnerType.SUBSCRIPTION_BILLING, owner.id)).find(
			(row) => row.metadata?.['changeKey'] === key
		);
		const row =
			written ??
			(await this.adjustmentService.append({
				ownerType: AdjustmentOwnerType.SUBSCRIPTION_BILLING,
				ownerId: owner.id,
				type: AdjustmentType.CREDIT,
				amount,
				currency: subscription.currency,
				referenceType: 'subscription',
				referenceId: subscription.id,
				description: intent.description,
				metadata: { changeKey: key }
			}));

		await this.idempotencyService.complete(claim.record, {
			responseStatus: 200,
			resourceType: 'adjustment',
			resourceId: row?.id
		});

		if (!written) {
			// The lookup and the insert are two statements; a writer that stalled between them past the claim's lock while
			// another took the claim over writes a second row. Such a row moves no money — the credit is carried by the
			// apply, once — but an operator is told, since the ledger is append-only and only a reversing row corrects it.
			const rows = (await this.adjustmentService.findByOwner(AdjustmentOwnerType.SUBSCRIPTION_BILLING, owner.id)).filter(
				(candidate) => candidate.metadata?.['changeKey'] === key
			);

			if (rows.length > 1) {
				this.logger.error(
					`Subscription ${subscription.id}: cycle ${owner.id} carries ${rows.length} CREDIT rows for the change ${key}; all but the first need a reversing row.`
				);
			}
		}

		return true;
	}

	/**
	 * @param metadata The subscription's metadata, as the change is building it.
	 * @param currency The subscription's currency.
	 * @returns The credit an earlier change already deferred, or null when none is carried. A deferred
	 * credit stated in another currency is not carried forward: converting it would need an exchange
	 * rate this service does not own, and adding it as if the currencies matched would be wrong by
	 * whatever the rate is.
	 */
	private pendingCreditOf(metadata: Record<string, unknown>, currency: CurrencyCode): Money | null {
		const pending = metadata?.[PENDING_CREDIT] as { amount?: string; currency?: string } | undefined;

		if (!pending?.amount || (pending.currency && pending.currency !== currency)) {
			return null;
		}

		return Money.of(pending.amount, currency).round();
	}

	/**
	 * Grants the plan's recurring discount on a cycle, once.
	 *
	 * The discount is an adjustment rather than a smaller `amount`, which is what keeps it auditable
	 * and what stops a later price change from rewriting what a cycle was worth. Appending it twice
	 * would double it, so an existing row of the same type on the same cycle is left alone.
	 *
	 * @param billing The cycle.
	 * @param subscription The subscription being billed.
	 * @param discount The discount granted.
	 */
	private async appendDiscount(billing: SubscriptionBilling, subscription: Subscription, discount: Money): Promise<void> {
		const currency = subscription.currency;
		// What the cycle's rows grant of the plan's discount so far: its plan promotions, and the corrections that gave
		// part of them back. A promotion with another reference is another discount's, which this one does not restate.
		const granted = (
			await this.adjustmentService.findByOwner(AdjustmentOwnerType.SUBSCRIPTION_BILLING, billing.id)
		).filter(
			(row) =>
				row.referenceType === 'subscription-plan' &&
				(row.type === AdjustmentType.PROMOTION ||
					(row.type === AdjustmentType.MANUAL && row.reasonCode === DISCOUNT_RESTATED_REASON))
		);
		const total = Money.sum(
			granted.map((row) => Money.of(row.amount, currency)),
			currency
		).round();
		const owed = discount.negate().round();

		if (total.equals(owed)) {
			return;
		}

		// The ledger is append-only, and its rows add up to the discount the order carries: a retry priced on other terms
		// (a change that took hold at this attempt, lines changed since the first) adds the difference. A larger discount
		// is a further `PROMOTION`. A smaller one, or none, gives part of an earlier grant back, which a `PROMOTION` (only
		// ever negative) cannot say: it is a governed `MANUAL` correction under the service's own reason.
		const difference = owed.subtract(total).round();

		if (difference.isNegative()) {
			await this.adjustmentService.append({
				ownerType: AdjustmentOwnerType.SUBSCRIPTION_BILLING,
				ownerId: billing.id,
				type: AdjustmentType.PROMOTION,
				amount: difference.toStorageString(),
				currency,
				referenceType: 'subscription-plan',
				referenceId: subscription.planId,
				description: granted.length ? 'Recurring plan discount, raised on a retry.' : 'Recurring plan discount.'
			});

			return;
		}

		await this.adjustmentService.ensureReason({
			code: DISCOUNT_RESTATED_REASON,
			label: 'Subscription discount restated on a retry',
			appliesTo: AdjustmentType.MANUAL
		});
		await this.adjustmentService.append({
			ownerType: AdjustmentOwnerType.SUBSCRIPTION_BILLING,
			ownerId: billing.id,
			type: AdjustmentType.MANUAL,
			amount: difference.toStorageString(),
			currency,
			referenceType: 'subscription-plan',
			referenceId: subscription.planId,
			reasonCode: DISCOUNT_RESTATED_REASON,
			description: 'Recurring plan discount lowered on a retry priced on other terms.'
		});
	}

	/**
	 * Applies a credit an earlier change deferred, and returns it so the cycle can be reduced by it.
	 *
	 * @param subscription The subscription being billed.
	 * @param billing The cycle the credit reduces.
	 * @returns The credit, or null when none is owed.
	 */
	private async consumePendingCredit(subscription: Subscription, billing: SubscriptionBilling): Promise<Money | null> {
		const pending = subscription.metadata?.[PENDING_CREDIT] as { amount?: string; currency?: string } | undefined;

		if (!pending?.amount) {
			return null;
		}

		const credit = Money.of(pending.amount, pending.currency ?? subscription.currency).round();

		if (credit.isZero()) {
			return null;
		}

		const existing = await this.adjustmentService.findByOwner(AdjustmentOwnerType.SUBSCRIPTION_BILLING, billing.id);

		if (!existing.some((row) => row.type === AdjustmentType.CREDIT)) {
			await this.adjustmentService.append({
				ownerType: AdjustmentOwnerType.SUBSCRIPTION_BILLING,
				ownerId: billing.id,
				type: AdjustmentType.CREDIT,
				amount: credit.toStorageString(),
				currency: subscription.currency,
				referenceType: 'subscription',
				referenceId: subscription.id,
				description: CONSUMED_CREDIT_DESCRIPTION
			});
		}

		return credit;
	}

	/*
	|--------------------------------------------------------------------------
	| Helpers
	|--------------------------------------------------------------------------
	*/

	/**
	 * @param subscription The subscription being billed.
	 * @returns The account and instrument the charge may use, or the platform code that refuses it.
	 */
	private async resolvePayer(subscription: Subscription): Promise<{
		accountHolderId?: ID;
		paymentMethodTokenId?: ID;
		refusal?: { code: string; message: string };
	}> {
		const remembered = {
			accountHolderId: subscription.paymentAccountHolderId,
			paymentMethodTokenId: subscription.paymentMethodTokenId
		};

		// Nothing is remembered, so there is nothing for a capability to resolve and nothing to charge.
		// The cycle fails with the code the dunning path and the "update your payment method"
		// notification both point at, and this is asked **before** the capability is: a registered
		// instrument capability cannot resolve a payer the subscription never named, and the answer it
		// would give — "no such account holder" — is a refusal about a row rather than about this
		// subscription, which is not what the customer is told and not what the dunning schedule keys on.
		if (!remembered.accountHolderId && !remembered.paymentMethodTokenId) {
			return {
				...remembered,
				refusal: {
					code: 'SUBSCRIPTION_PAYMENT_METHOD_MISSING',
					message: 'No payment instrument is remembered for this subscription, so the cycle cannot be charged.'
				}
			};
		}

		// A tenant that registers no instrument capability still has the identifiers the subscription
		// carries, so the cycle is attempted with them and the provider answers for them.
		if (!this.instruments) {
			return remembered;
		}

		const resolved = await this.instruments.resolveChargeableInstrument({
			accountHolderId: remembered.accountHolderId,
			paymentMethodTokenId: remembered.paymentMethodTokenId,
			currency: subscription.currency
		});

		if (!resolved?.chargeable) {
			return {
				...remembered,
				refusal: {
					code: this.cycleCodeOf(resolved?.reasonCode),
					message: resolved?.reason ?? 'The remembered payer may not be charged.'
				}
			};
		}

		return {
			accountHolderId: resolved.accountHolderId ?? remembered.accountHolderId,
			paymentMethodTokenId: resolved.paymentMethodTokenId ?? remembered.paymentMethodTokenId
		};
	}

	/**
	 * @param reasonCode The code the stored-instrument capability refused with, when it refused.
	 * @returns The code the cycle carries: this domain's own when the instrument itself is unusable,
	 * and the capability's own for every other refusal.
	 */
	private cycleCodeOf(reasonCode?: string): string {
		return reasonCode && !UNUSABLE_INSTRUMENT_CODES.includes(reasonCode)
			? reasonCode
			: 'SUBSCRIPTION_PAYMENT_METHOD_MISSING';
	}

	/**
	 * @param subscription The subscription being billed.
	 * @param plan The plan it is on.
	 * @returns The setup fee to charge with this cycle, or undefined when it is not owed.
	 */
	private setupFeeFor(subscription: Subscription, plan: SubscriptionPlan): DecimalString | undefined {
		if (subscription.billingCycleCount > 0 || !plan.setupFee) {
			return undefined;
		}

		const charged = (subscription.metadata?.[CHARGED_SETUP_FEES] as ID[]) ?? [];

		if (charged.includes(plan.id)) {
			return undefined;
		}

		const fee = Money.of(String(plan.setupFee), subscription.currency).round();

		return fee.isPositive() ? fee.toStorageString() : undefined;
	}

	/**
	 * Edits a subscription's metadata on the row as it is: read, edited, and written under the version read, again on a
	 * conflict while the caller conditioned on none.
	 *
	 * @param id The subscription.
	 * @param expectation The version the write is predicated on.
	 * @param edit Edits the metadata in place; false when there is nothing to write.
	 */
	private async mergeMetadata(
		id: ID,
		expectation: IVersionExpectation,
		edit: (metadata: Record<string, unknown>) => boolean
	): Promise<void> {
		for (let attempt = 1; ; attempt += 1) {
			const current = await this.findOneScoped(id);
			const metadata: Record<string, unknown> = { ...(current.metadata ?? {}) };

			if (!edit(metadata)) {
				return;
			}

			try {
				await commitVersionedUpdate<Subscription>(this, {
					where: currentScope(),
					id,
					expectation: this.readVersionPredicate(current, expectation),
					patch: { metadata }
				});

				return;
			} catch (error) {
				if (expectation.wildcard && attempt < METADATA_EDIT_ATTEMPTS && isVersionConflict(error)) {
					continue;
				}

				throw error;
			}
		}
	}

	/**
	 * @param subscription The subscription to read a period's cycle of.
	 * @param periodStart The start of the period; by default the current one.
	 * @returns The cycle covering the period, or null when it has none.
	 */
	private async currentPeriodBilling(
		subscription: Subscription,
		periodStart: Date | string | undefined = subscription.currentPeriodStart
	): Promise<SubscriptionBilling | null> {
		if (!periodStart) {
			return null;
		}

		return await this.billingService.findByPeriod(subscription.id, new Date(periodStart));
	}

	/**
	 * @param subscription The subscription being billed.
	 * @param plan The plan it is on.
	 * @param override A discount the caller stated for this subscription alone.
	 * @returns The discount fraction to apply.
	 */
	private discountOf(plan: SubscriptionPlan, override?: string | number): string | undefined {
		return cycleDiscountOf(plan, override);
	}

	/**
	 * @param subscription The subscription being read.
	 * @returns The end of its trial, when it is inside one.
	 */
	private trialEndOf(subscription: Subscription): Date | null {
		const trialEndsAt = subscription.metadata?.[TRIAL_ENDS_AT];

		return typeof trialEndsAt === 'string' ? new Date(trialEndsAt) : null;
	}

	/**
	 * Moves the cycle written at creation onto the period an activation starts.
	 *
	 * Only a subscription that was never billed has one, and only a cycle that records no money billed
	 * moves (`SubscriptionBillingService.reschedulePending`): a trial's waived cycle stays where it is,
	 * as the record of the trial.
	 *
	 * @param subscription The subscription, as read before it is activated (or resumed).
	 * @param opening Its opening cycle, as read on the transaction before the claim (`openingCycleOn`).
	 * @param period The period the activation starts.
	 * @param manager The activation's transaction.
	 */
	private async moveOpeningCycle(
		subscription: Subscription,
		opening: SubscriptionBilling | null,
		period: ISubscriptionPeriod,
		manager: EntityManager
	): Promise<void> {
		if ((subscription.billingCycleCount ?? 0) > 0) {
			return;
		}

		if (
			opening &&
			(!!this.billingService.frozenAttemptOf(opening, (opening.attemptCount ?? 0) + 1) || this.leftUnfinished(opening)) &&
			new Date(opening.periodStart).getTime() !== period.start.getTime()
		) {
			// The opening cycle was sent to the order path and its outcome never recorded, or it was charged and not
			// finished (a manual bill of a pending subscription, say): it cannot move, and committing the subscription onto
			// another period would leave the charge's finish with a calendar that no longer points at it — the paid period
			// uncounted and a later one billed over it (Copilot). The whole write is refused, as for a cycle charged since
			// it was read. A charge still before the order path holds a live claim, which `reschedulePending` refuses.
			throw new ConflictException(
				'SUBSCRIPTION_OPENING_CYCLE_CHANGED: the opening billing cycle is being charged. Read the subscription again once its charge is recorded and retry.'
			);
		}

		if (!opening || !this.isUntouched(opening) || new Date(opening.periodStart).getTime() === period.start.getTime()) {
			return;
		}

		const moved = await this.billingService.reschedulePending(opening.id, period, manager);

		// The move is predicated on the cycle still billing nothing. A cycle another writer charged after it
		// was read stays where it is, and committing the subscription onto a period its cycle is not on
		// would strand that charge: the whole write is refused (the caller's transaction rolls back).
		if (new Date(moved.periodStart).getTime() !== period.start.getTime()) {
			throw new ConflictException(
				'SUBSCRIPTION_OPENING_CYCLE_CHANGED: the opening billing cycle was charged while this change was being made. Read the subscription again and retry.'
			);
		}
	}

	/**
	 * The cycle written for the subscription's current period — at creation, the opening one — read on the
	 * caller's transaction (a second connection may be one the transaction is holding). It is found by its
	 * period, not as "the newest pending cycle": a later cycle written through the billing-cycle route is
	 * not the opening one.
	 *
	 * @param subscription The subscription, as read before the write.
	 * @param manager The caller's transaction.
	 * @returns The cycle, or null when the period has none.
	 */
	private async openingCycleOn(subscription: Subscription, manager: EntityManager): Promise<SubscriptionBilling | null> {
		return subscription.currentPeriodStart
			? await this.billingService.findByPeriod(subscription.id, new Date(subscription.currentPeriodStart), manager)
			: null;
	}

	/**
	 * Whether a billing pass holds the claim on the subscription's current period and has not completed it — a charge
	 * of that period may be running. A claim past the stale-lock window counts too: a pass does not refresh its claim
	 * or stop when the window passes, so its age cannot show that the pass stopped, and a slow charge that returns
	 * after the cycle moved would settle it on another period. Keeping the period costs at most the paused days of an
	 * opening period; moving it under a running charge would put the order, the cycle and the subscription on
	 * different dates.
	 *
	 * @param subscription The subscription, as read.
	 * @returns True when the period's billing claim is in progress.
	 */
	private async chargeInFlight(subscription: Subscription): Promise<boolean> {
		if (!subscription.currentPeriodStart) {
			return false;
		}

		const claim = await this.idempotencyService.findByKey(
			BILLING_SCOPE,
			`${subscription.id}:${new Date(subscription.currentPeriodStart).toISOString()}`
		);

		return claim?.status === IdempotencyStatus.IN_PROGRESS;
	}

	/**
	 * @param cycle A cycle.
	 * @returns Whether it records no money billed and no attempt: `PENDING`, with no order and no attempt.
	 */
	private isUntouched(cycle: SubscriptionBilling): boolean {
		return (
			cycle.status === SubscriptionBillingStatus.PENDING &&
			!cycle.orderId &&
			!cycle.attemptCount &&
			// An attempt frozen for the order path, whose outcome was never recorded, may have an order.
			!this.billingService.frozenAttemptOf(cycle, 1)
		);
	}

	/**
	 * The subscription's versioned writer inside a caller's TypeORM transaction.
	 *
	 * The two members `commitVersionedUpdate` uses, run on the transaction's manager: an update by the
	 * criteria the kernel builds, and a read by id inside the caller's scope that answers
	 * `NotFoundException` for a subscription that is not there.
	 *
	 * @param manager The transaction.
	 * @returns The writer.
	 */
	private transactionWriter(manager: EntityManager): IVersionedWriter<Subscription> {
		const subscriptions = manager.getRepository(Subscription);

		return {
			update: async (criteria, partial) => {
				try {
					return await subscriptions.update(criteria as never, partial as never);
				} catch (error) {
					// Logged as the platform's database-error filter logs one (the driver's code, its masked message and
					// the statement, without the bound values), because the answer below no longer carries any of it.
					const redacted = redactDatabaseError(error);
					let detail: string;
					try {
						detail = redacted instanceof Error ? redacted.message : JSON.stringify(redacted);
					} catch {
						detail = 'the error could not be converted to JSON';
					}
					this.logger.error(
						`The database refused a write of subscription ${String((criteria as { id?: unknown })?.id ?? '')}: ${detail}`
					);

					// Answered as `CrudService.update` answers a failed write: a 400 that carries none of the database's
					// internals (the statement, its parameters, the driver's detail). A version conflict is not an error
					// of this statement — `commitVersionedUpdate` raises it from the affected-row count — so it is unchanged.
					throw new BadRequestException(toClientSafeError(error));
				}
			},
			findOneByIdString: async (id) => {
				const subscription = await subscriptions.findOne({ where: { id, ...currentScope() } } as never);

				if (!subscription) {
					throw new NotFoundException('The subscription was not found.');
				}

				return subscription;
			}
		} as IVersionedWriter<Subscription>;
	}

	/**
	 * @param subscription The subscription a read-only outcome is reported for.
	 * @param outcome What the cycle decided.
	 * @returns The outcome, carrying the subscription's identity and currency.
	 */
	private outcome(
		subscription: Subscription,
		outcome: Partial<ISubscriptionBillingOutcome> & Pick<ISubscriptionBillingOutcome, 'status' | 'replayed'>
	): ISubscriptionBillingOutcome {
		return { subscriptionId: subscription.id, currency: subscription.currency, ...outcome };
	}

	/**
	 * Writes one `subscription.*` event to the platform outbox.
	 *
	 * The event is the hand-over: the entitlement context, the notification triggers and any webhook
	 * subscriber learn about the change from it, so this domain never has to know who consumes it.
	 *
	 * @param name The event name.
	 * @param subscriptionId The aggregate the event is about.
	 * @param data The projection a consumer receives.
	 * @param manager The transaction the event commits with, when the write it reports is made on one.
	 */
	private async emit(
		name: string,
		subscriptionId: ID,
		data: Record<string, unknown>,
		manager: EntityManager = this.typeOrmSubscriptionRepository.manager
	): Promise<void> {
		await this.outbox.append(manager, {
			name,
			aggregateType: 'SUBSCRIPTION',
			aggregateId: subscriptionId,
			data,
			tenantId: RequestContext.currentTenantId(),
			organizationId: RequestContext.currentOrganizationId()
		} as any);
	}

	/**
	 * @param subscription The subscription a transition is attempted on.
	 * @throws BadRequestException when it is cancelled or expired.
	 */
	private assertLive(subscription: Subscription): void {
		if ([SubscriptionStatus.CANCELED, SubscriptionStatus.EXPIRED].includes(subscription.status)) {
			throw new BadRequestException(
				`A subscription in status "${subscription.status}" cannot be changed; reactivate it as a new subscription instead.`
			);
		}
	}

	/**
	 * @param subscription The subscription a transition is attempted on.
	 * @param allowed The statuses it may be attempted from.
	 * @param action The action being attempted, named in the error.
	 * @throws BadRequestException when the subscription is not in one of the allowed statuses.
	 */
	private assertStatus(subscription: Subscription, allowed: SubscriptionStatus[], action: string): void {
		if (!allowed.includes(subscription.status)) {
			throw new BadRequestException(
				`A subscription in status "${subscription.status}" cannot ${action}; expected ${allowed.join(' or ')}.`
			);
		}
	}

	/**
	 * @param value What to hash.
	 * @returns The SHA-256 of its canonical JSON form, which is what an idempotency key carries.
	 */
	private hash(value: Record<string, unknown>): string {
		return createHash('sha256').update(JSON.stringify(value)).digest('hex');
	}
}
