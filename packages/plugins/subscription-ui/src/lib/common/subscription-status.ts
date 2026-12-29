import { OperationStatus } from '@gauzy/contracts';
import { CycleStatus, ISubscription, SubscriptionStatus } from '../models/subscription.model';
import { endsWithPeriod } from './subscription-actions';

/** What the dot before a state says; the word beside it says it too. */
export type StatusTone = 'good' | 'warn' | 'bad' | 'quiet';

/** What a state is the state of; each has words of its own. */
export type StatusKind = 'subscription' | 'cycle' | 'run';

export const STATUS_KEYS: Readonly<Record<StatusKind, string>> = {
	subscription: 'SUBSCRIPTIONS.STATUS.',
	cycle: 'SUBSCRIPTIONS.CYCLE_STATUS.',
	run: 'SUBSCRIPTIONS.RUN_STATUS.'
};

/** What works is green, what waits is amber, what went wrong is red, and what is over is gray. */
const TONES: Readonly<{
	subscription: Record<SubscriptionStatus, StatusTone>;
	cycle: Record<CycleStatus, StatusTone>;
	run: Record<OperationStatus, StatusTone>;
}> = {
	subscription: {
		PENDING: 'warn',
		ACTIVE: 'good',
		PAUSED: 'warn',
		FAILED: 'bad',
		CANCELED: 'quiet',
		EXPIRED: 'quiet'
	},
	cycle: {
		PAID: 'good',
		INVOICED: 'warn',
		PENDING: 'warn',
		FAILED: 'bad',
		WAIVED: 'quiet',
		REFUNDED: 'quiet'
	},
	run: {
		[OperationStatus.PENDING]: 'warn',
		[OperationStatus.RUNNING]: 'warn',
		[OperationStatus.COMPLETED]: 'good',
		[OperationStatus.FAILED]: 'bad',
		[OperationStatus.COMPENSATING]: 'warn',
		[OperationStatus.COMPENSATED]: 'quiet',
		[OperationStatus.CANCELED]: 'quiet'
	}
};

export function statusTone(kind: StatusKind, status: string): StatusTone {
	return (TONES[kind] as Record<string, StatusTone>)[status] ?? 'quiet';
}

/**
 * The day of the next bill as far as the subscription itself tells it. The API keeps a day also for one that is paused,
 * waits to be activated or ends before it: a run then does something else on that day, or nothing.
 */
export function nextBillOf(
	subscription: Pick<ISubscription, 'status' | 'metadata' | 'currentPeriodEnd' | 'nextBillingAt'>
): string | null {
	const { status, metadata, currentPeriodEnd, nextBillingAt } = subscription;
	if (!nextBillingAt) return null;
	if (status !== 'ACTIVE' && !(status === 'PENDING' && metadata?.trialEndsAt)) return null;
	const end = new Date(currentPeriodEnd ?? nextBillingAt).getTime();
	return endsWithPeriod(subscription) && end <= new Date(nextBillingAt).getTime() ? null : nextBillingAt;
}

/** The date that says more about a state than its word: when it ends, when a pause or a trial is over. */
export function stateNote(
	subscription: Pick<ISubscription, 'status' | 'metadata' | 'currentPeriodEnd' | 'pausedUntil'>,
	now = new Date()
): { key: string; date: string } | null {
	const { status, metadata, currentPeriodEnd, pausedUntil } = subscription;
	if (status === 'CANCELED' || status === 'EXPIRED') return null;
	if (endsWithPeriod(subscription) && currentPeriodEnd) {
		return { key: 'SUBSCRIPTIONS.NOTE.ENDS_ON', date: currentPeriodEnd };
	}
	if (status === 'PAUSED' && pausedUntil) return { key: 'SUBSCRIPTIONS.NOTE.RESUMES_ON', date: pausedUntil };
	const trialEndsAt = metadata?.trialEndsAt;
	if (typeof trialEndsAt === 'string' && new Date(trialEndsAt).getTime() > now.getTime()) {
		return { key: 'SUBSCRIPTIONS.NOTE.TRIAL_UNTIL', date: trialEndsAt };
	}
	return null;
}
