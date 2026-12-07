import { ID } from '@gauzy/contracts';
import { ISubscriptionBillingOutcome, SubscriptionBillingStatus } from '../subscription.types';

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
