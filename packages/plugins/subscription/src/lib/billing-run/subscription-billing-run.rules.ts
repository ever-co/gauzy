import { BadRequestException } from '@nestjs/common';
import { CurrencyCode, ID } from '@gauzy/contracts';
import { Money } from '@gauzy/core';
import { addDays } from '../subscription.cycle';
import {
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunAsk,
	ISubscriptionBillingRunFailure,
	ISubscriptionBillingRunLine,
	ISubscriptionBillingRunRequest,
	ISubscriptionBillingRunResult,
	ISubscriptionBillingRunTotal,
	SubscriptionBillingRunDecision,
	SubscriptionBillingRunMode,
	SubscriptionBillingStatus,
	SubscriptionStatus
} from '../subscription.types';

/** How many subscriptions one run may name: as many as a run takes by default when it scans for due ones. */
export const SUBSCRIPTION_BILLING_RUN_MAX_NAMED = 200;

/** Why a run refuses a subscription (FR-59). */
export interface ISubscriptionBillingRunRefusal {
	reason: string;
	message: string;
}

/** When a subscription starts and when the cycle a run would bill is due. */
export interface ISubscriptionBillingRunTiming {
	/** The instant the subscription starts; null when it is not known. */
	startsAt?: Date | null;
	/** The day the cycle is due; null when it has none. */
	billingDate?: Date | null;
}

/** What a run reads to tell when a subscription is due. */
export interface ISubscriptionDueCalendar {
	status: SubscriptionStatus;
	nextBillingAt?: Date | null;
	pausedUntil?: Date | null;
}

/** Which of the due subscriptions a run takes. */
export interface ISubscriptionBillingRunFilters {
	planId?: ID;
	customerId?: ID;
}

/**
 * The instant a run bills at (FR-57): the one the caller stated, or now. A later instant is refused, because a run
 * as of a moment that has not come would bill cycles before their date.
 *
 * @param asOf The instant the caller stated.
 * @param now The moment the run is asked for.
 * @returns The instant to bill at.
 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_FUTURE_DATE` when the stated instant is later than now.
 */
export function billingRunInstantOf(asOf: Date | undefined, now: Date): Date {
	if (!asOf) {
		return now;
	}

	if (asOf.getTime() > now.getTime()) {
		throw new BadRequestException(
			`SUBSCRIPTION_BILLING_RUN_FUTURE_DATE: a run bills as of a moment that has come; ${asOf.toISOString()} is later than now (${now.toISOString()}).`
		);
	}

	return asOf;
}

/**
 * The day a cycle is due (FR-26, FR-59): the start of the period it covers, or that many days before it when the
 * cycle is billed in advance. A cycle billed in advance is processed from that day, before its period starts.
 *
 * @param periodStart The start of the period the cycle covers.
 * @param billDaysBefore How many days before the period starts the cycle is billed.
 * @returns The day the cycle is due.
 */
export function cycleBillingDate(periodStart: Date, billDaysBefore = 0): Date {
	return addDays(periodStart, -billDaysBefore);
}

/**
 * The instant a run takes a subscription from: the end of its pause when it is paused, its next billing instant
 * otherwise.
 *
 * @param subscription The subscription, as read.
 * @returns The instant, or null when it has none (an indefinite pause, a subscription never activated).
 */
export function subscriptionDueAt(subscription: ISubscriptionDueCalendar): Date | null {
	let due = subscription.nextBillingAt;

	if (subscription.status === SubscriptionStatus.PAUSED) {
		due = subscription.pausedUntil;
	}

	if (!due) {
		return null;
	}

	return new Date(due);
}

/**
 * Why a run refuses a subscription (FR-59): it starts after the run's instant, or the cycle it would bill is due
 * after it. A cycle due at the run's instant is processed.
 *
 * @param timing When the subscription starts and when its cycle is due.
 * @param asOf The instant the run bills at.
 * @returns The refusal, or null when the run may process the subscription.
 */
export function billingRunRefusalOf(
	timing: ISubscriptionBillingRunTiming,
	asOf: Date
): ISubscriptionBillingRunRefusal | null {
	const startsLater = !!timing.startsAt && timing.startsAt.getTime() > asOf.getTime();

	if (startsLater) {
		return {
			reason: 'SUBSCRIPTION_NOT_STARTED',
			message: `SUBSCRIPTION_NOT_STARTED: the subscription starts on ${timing.startsAt?.toISOString()}, after the run's date ${asOf.toISOString()}.`
		};
	}

	const dueLater = !!timing.billingDate && timing.billingDate.getTime() > asOf.getTime();

	if (dueLater) {
		return {
			reason: 'SUBSCRIPTION_NOT_DUE',
			message: `SUBSCRIPTION_NOT_DUE: the cycle is due on ${timing.billingDate?.toISOString()}, after the run's date ${asOf.toISOString()}.`
		};
	}

	return null;
}

/**
 * What a run bills, per currency: the amounts of the lines it bills, summed exactly.
 *
 * @param lines The run's lines.
 * @returns One total per currency, in the order the currencies first appear.
 */
export function billingRunTotalsOf(lines: readonly ISubscriptionBillingRunLine[]): ISubscriptionBillingRunTotal[] {
	const totals = new Map<CurrencyCode, { amount: Money; cycles: number }>();

	for (const line of lines) {
		const priced = line.decision === SubscriptionBillingRunDecision.BILL && !!line.amount && !!line.currency;

		if (!priced) {
			continue;
		}

		const currency = line.currency as CurrencyCode;
		const current = totals.get(currency) ?? { amount: Money.zero(currency), cycles: 0 };

		totals.set(currency, {
			amount: current.amount.add(Money.of(line.amount as string, currency)),
			cycles: current.cycles + 1
		});
	}

	return Array.from(totals.entries()).map(([currency, total]) => ({
		currency,
		amount: total.amount.toStorageString(),
		cycles: total.cycles
	}));
}

/** Where a run counts one subscription's outcome. */
export type SubscriptionBillingRunTally = 'billed' | 'failed' | 'skipped';

/** The code a refusal message starts with, as `SUBSCRIPTION_ITEMS_REQUIRED: ...` does. */
const ERROR_CODE_PREFIX = /^([A-Z][A-Z0-9_]{3,}):/;

/**
 * Where a run counts what one cycle did: a replay, or a cycle that wrote no row, was skipped; a paid or invoiced
 * cycle was billed; a failed one entered dunning; anything else was skipped.
 *
 * @param outcome What the cycle did.
 * @returns The count it belongs to.
 */
export function billingRunTallyOf(outcome: ISubscriptionBillingOutcome): SubscriptionBillingRunTally {
	const wroteNothing = outcome.replayed || !outcome.billingId;

	if (wroteNothing) {
		return 'skipped';
	}

	const settled = outcome.status === SubscriptionBillingStatus.PAID || outcome.status === SubscriptionBillingStatus.INVOICED;

	if (settled) {
		return 'billed';
	}

	if (outcome.status === SubscriptionBillingStatus.FAILED) {
		return 'failed';
	}

	return 'skipped';
}

/**
 * @param error What a cycle threw.
 * @returns Its message, or the thrown value written out when it carries none, so a thrown `null` or string cannot
 * throw again while the failure is reported.
 */
function thrownMessageOf(error: unknown): string {
	const message = (error as { message?: unknown } | null | undefined)?.message;

	if (typeof message === 'string') {
		return message;
	}

	return String(error);
}

/**
 * The outcome of a subscription whose cycle threw. One subscription that cannot be billed must not abandon the run:
 * the failure is reported as that subscription's outcome rather than as the run's.
 *
 * @param subscriptionId The subscription.
 * @param error What the cycle threw.
 * @returns A failed outcome carrying the refusal's code, or `SUBSCRIPTION_BILL_FAILED` when it states none.
 */
export function failedBillingOutcomeOf(subscriptionId: ID, error: unknown): ISubscriptionBillingOutcome {
	const message = thrownMessageOf(error);

	return {
		subscriptionId,
		status: SubscriptionBillingStatus.FAILED,
		replayed: false,
		errorCode: ERROR_CODE_PREFIX.exec(message)?.[1] ?? 'SUBSCRIPTION_BILL_FAILED',
		message
	};
}

/** How many due subscriptions a run takes when the caller states none. */
const DEFAULT_RUN_LIMIT = 200;

/**
 * How many due subscriptions a run takes: the number stated, whole and at least one, so a run that took none never
 * reports a success while billing nobody.
 *
 * @param limit The number the caller stated.
 * @returns The number to take.
 */
export function billingRunLimitOf(limit?: number): number {
	return Math.max(1, Math.trunc(limit ?? DEFAULT_RUN_LIMIT));
}

/**
 * The subscriptions a run was named: the one the route has always taken and the list, each once, in that order.
 *
 * @param request The run's request.
 * @returns Their ids; empty when the run scans for due subscriptions.
 */
export function namedSubscriptionsOf(
	request: Pick<ISubscriptionBillingRunRequest, 'subscriptionId' | 'subscriptionIds'>
): ID[] {
	const named: ID[] = [];

	if (request.subscriptionId) {
		named.push(request.subscriptionId);
	}

	named.push(...(request.subscriptionIds ?? []));

	return Array.from(new Set(named));
}

/**
 * Refuses a list of subscriptions a GraphQL run cannot take: an empty one would read as no list and bill every due
 * subscription, and a run looks each named subscription up one by one. The route's body takes an empty list as no
 * list, as it did before it declared the member; GraphQL never took the member, so refusing it removes nothing.
 *
 * @param subscriptionIds The subscriptions a caller named, when it named a list.
 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_NAMED_INVALID` when it names none, or more than a run takes.
 */
export function assertBillingRunNamedList(subscriptionIds: readonly ID[] | null | undefined): void {
	if (!subscriptionIds) {
		return;
	}

	const empty = subscriptionIds.length === 0;
	const tooMany = subscriptionIds.length > SUBSCRIPTION_BILLING_RUN_MAX_NAMED;

	if (empty || tooMany) {
		throw new BadRequestException(
			`SUBSCRIPTION_BILLING_RUN_NAMED_INVALID: a run names 1 to ${SUBSCRIPTION_BILLING_RUN_MAX_NAMED} subscriptions.`
		);
	}
}

/**
 * @param subscription A subscription a run was named.
 * @param filters The plan and the customer the run is narrowed to.
 * @returns True when it is on that plan and of that customer, each one that is stated.
 */
export function matchesRunFilters(
	subscription: { planId: ID; customerId: ID },
	filters: ISubscriptionBillingRunFilters
): boolean {
	const onPlan = !filters.planId || subscription.planId === filters.planId;
	const ofCustomer = !filters.customerId || subscription.customerId === filters.customerId;

	return onPlan && ofCustomer;
}

/**
 * What a run did, as its operation records it: one count per subscription it examined, and each failure with its
 * reason. A cycle that failed now counts as failed whether its charge was declined or it could not be raised at all
 * (no row written), so every failure listed is counted; a replay of an earlier failure is skipped, as the pass skips
 * it, except one still waiting for the dunning schedule's next attempt, which is held as the run's preview holds it.
 *
 * @param asOf The instant the run billed at, as an ISO string.
 * @param reported The subscriptions the run held and refused without billing.
 * @param outcomes What each cycle it billed did.
 * @returns The run's result.
 */
export function billingRunResultOf(
	asOf: string,
	reported: { held: ISubscriptionBillingRunLine[]; refusals: ISubscriptionBillingRunLine[] },
	outcomes: readonly ISubscriptionBillingOutcome[]
): ISubscriptionBillingRunResult {
	const failures: ISubscriptionBillingRunFailure[] = [];
	const billedAt = new Date(asOf);
	let billed = 0;
	let skipped = 0;
	let waiting = 0;

	for (const outcome of outcomes) {
		const failedNow = outcome.status === SubscriptionBillingStatus.FAILED && !outcome.replayed;

		if (failedNow) {
			failures.push({
				subscriptionId: outcome.subscriptionId,
				billingId: outcome.billingId,
				errorCode: outcome.errorCode ?? 'SUBSCRIPTION_BILL_FAILED',
				message: outcome.message
			});
			continue;
		}

		if (waitsForRetry(outcome, billedAt)) {
			waiting++;
			continue;
		}

		if (billingRunTallyOf(outcome) === 'billed') {
			billed++;
		} else {
			skipped++;
		}
	}

	return {
		asOf,
		examined: outcomes.length + reported.held.length + reported.refusals.length,
		billed,
		failed: failures.length,
		skipped,
		held: reported.held.length + waiting,
		refused: reported.refusals.length,
		failures,
		refusals: reported.refusals
	};
}

/**
 * @param outcome What a cycle did.
 * @param asOf The instant the run billed at.
 * @returns True when the pass left a failed charge for the dunning schedule's next attempt, still ahead of the run.
 */
function waitsForRetry(outcome: ISubscriptionBillingOutcome, asOf: Date): boolean {
	if (!outcome.replayed || !outcome.nextRetryAt) {
		return false;
	}

	return new Date(outcome.nextRetryAt).getTime() > asOf.getTime();
}

/** A due subscription whose calendar waits on an open invoice (Q7-W4): no run bills it until the invoice is paid. */
export const INVOICE_OPEN_HOLD: Readonly<Pick<ISubscriptionBillingRunLine, 'decision' | 'reason' | 'message'>> = {
	decision: SubscriptionBillingRunDecision.HOLD,
	reason: 'SUBSCRIPTION_INVOICE_OPEN',
	message: 'The period is invoiced and waits on its payment, which moves the subscription on.'
};

/** How long a caller's retry key may be: as long as the platform's `Idempotency-Key` on any other route. */
const RUN_KEY_LENGTH = { min: 8, max: 255 };

/**
 * The key a run is started under: the caller's `Idempotency-Key`, trimmed.
 *
 * @param value The header as the request carried it.
 * @returns The key, or undefined when the caller sent none.
 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_KEY_INVALID` when it is too short or too long to be found again.
 */
export function billingRunKeyOf(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}

	const key = value.trim();

	if (!key) {
		return undefined;
	}

	const usable = key.length >= RUN_KEY_LENGTH.min && key.length <= RUN_KEY_LENGTH.max;

	if (!usable) {
		throw new BadRequestException(
			`SUBSCRIPTION_BILLING_RUN_KEY_INVALID: an Idempotency-Key is ${RUN_KEY_LENGTH.min} to ${RUN_KEY_LENGTH.max} characters long.`
		);
	}

	return key;
}

/**
 * @param ask What the caller asked of the run.
 * @returns True when it narrows the run in a way only a recorded run reads: a list of subscriptions, a plan, a customer.
 */
function isNarrowedRun(ask: ISubscriptionBillingRunAsk): boolean {
	const namesMany = (ask.subscriptionIds ?? []).length > 0;
	const onPlan = !!ask.planId;
	const ofCustomer = !!ask.customerId;

	return namesMany || onPlan || ofCustomer;
}

/**
 * How a run answers. A caller that sends what the route has always taken gets the pass it has always run; a list of
 * subscriptions, a plan, a customer or `async` records the run as an operation, and `preview` writes nothing.
 *
 * @param ask What the caller asked of the run.
 * @returns The way the run answers.
 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC` when both a preview and an operation are asked.
 */
export function billingRunModeOf(ask: ISubscriptionBillingRunAsk): SubscriptionBillingRunMode {
	const previews = ask.preview === true;
	const detached = ask.async === true;

	if (previews && detached) {
		throw new BadRequestException(
			'SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC: a preview answers at once and starts no operation; send it without async.'
		);
	}

	if (previews) {
		return SubscriptionBillingRunMode.PREVIEW;
	}

	if (detached) {
		return SubscriptionBillingRunMode.START;
	}

	if (isNarrowedRun(ask)) {
		return SubscriptionBillingRunMode.RUN;
	}

	return SubscriptionBillingRunMode.PASS;
}

/**
 * Refuses, on the route that only previews (`POST /subscriptions/billing-run/preview`), a body that asks for something
 * else: `async` asks for a run's operation, `preview: false` for the run itself. That route reaches nothing that
 * bills, so it would preview either way; it says so instead of answering a preview to a caller that asked for a run.
 *
 * @param ask What the caller asked of the run.
 * @throws BadRequestException `SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC` when an operation is asked,
 * `SUBSCRIPTION_BILLING_RUN_PREVIEW_ONLY` when a run is.
 */
export function assertBillingRunPreviewOnly(ask: Pick<ISubscriptionBillingRunAsk, 'preview' | 'async'>): void {
	if (ask.async === true) {
		throw new BadRequestException(
			'SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC: a preview answers at once and starts no operation; send it without async.'
		);
	}

	if (ask.preview === false) {
		throw new BadRequestException(
			'SUBSCRIPTION_BILLING_RUN_PREVIEW_ONLY: this route only previews a run and bills nothing; a run is sent to POST /subscriptions/billing-run.'
		);
	}
}
