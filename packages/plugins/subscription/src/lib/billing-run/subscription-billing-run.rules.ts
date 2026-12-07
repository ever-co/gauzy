import { BadRequestException } from '@nestjs/common';
import { CurrencyCode, ID } from '@gauzy/contracts';
import { Money } from '@gauzy/core';
import { addDays } from '../subscription.cycle';
import {
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunLine,
	ISubscriptionBillingRunTotal,
	SubscriptionBillingRunDecision,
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
 * The outcome of a subscription whose cycle threw. One subscription that cannot be billed must not abandon the run:
 * the failure is reported as that subscription's outcome rather than as the run's.
 *
 * @param subscriptionId The subscription.
 * @param error What the cycle threw.
 * @returns A failed outcome carrying the refusal's code, or `SUBSCRIPTION_BILL_FAILED` when it states none.
 */
export function failedBillingOutcomeOf(subscriptionId: ID, error: unknown): ISubscriptionBillingOutcome {
	const refusal = error as Error;

	return {
		subscriptionId,
		status: SubscriptionBillingStatus.FAILED,
		replayed: false,
		errorCode: ERROR_CODE_PREFIX.exec(refusal.message)?.[1] ?? 'SUBSCRIPTION_BILL_FAILED',
		message: refusal.message
	};
}
