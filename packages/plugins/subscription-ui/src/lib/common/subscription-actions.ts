import { CycleStatus, ISubscription, ISubscriptionCycle, SubscriptionStatus } from '../models/subscription.model';

export const SUBSCRIPTION_ACTIONS = [
	'activate',
	'resume',
	'undoCancellation',
	'changePlan',
	'pause',
	'cancel',
	'expire'
] as const;
export type SubscriptionAction = (typeof SUBSCRIPTION_ACTIONS)[number];

export const CYCLE_ACTIONS = ['pay', 'waive', 'refund'] as const;
export type CycleAction = (typeof CYCLE_ACTIONS)[number];

/** A subscription that still bills, or may again. */
const LIVE: readonly SubscriptionStatus[] = ['PENDING', 'ACTIVE', 'PAUSED', 'FAILED'];

/** The states the API makes each change from. */
const FROM: Readonly<Record<SubscriptionAction, readonly SubscriptionStatus[]>> = {
	activate: ['PENDING'],
	resume: ['PAUSED'],
	undoCancellation: LIVE,
	changePlan: LIVE,
	pause: ['ACTIVE'],
	cancel: LIVE,
	expire: LIVE
};

const CYCLE_FROM: Readonly<Record<CycleAction, readonly CycleStatus[]>> = {
	pay: ['PENDING', 'INVOICED', 'FAILED'],
	waive: ['PENDING', 'FAILED'],
	refund: ['PAID']
};

/** Whether the subscription ends when the period it paid for is over. */
export function endsWithPeriod(subscription: Pick<ISubscription, 'metadata'>): boolean {
	return subscription.metadata?.cancelAtPeriodEnd === true;
}

/** What may be done with a subscription next, by a person who may change subscriptions. */
export function subscriptionActions(
	subscription: Pick<ISubscription, 'status' | 'metadata'>,
	mayEdit: boolean
): SubscriptionAction[] {
	if (!mayEdit) return [];
	return SUBSCRIPTION_ACTIONS.filter(
		(action) =>
			FROM[action].includes(subscription.status) &&
			(action !== 'undoCancellation' || endsWithPeriod(subscription))
	);
}

/** What may be done with one billing period, by a person who may bill. */
export function cycleActions(cycle: Pick<ISubscriptionCycle, 'status'>, mayBill: boolean): CycleAction[] {
	return mayBill ? CYCLE_ACTIONS.filter((action) => CYCLE_FROM[action].includes(cycle.status)) : [];
}
