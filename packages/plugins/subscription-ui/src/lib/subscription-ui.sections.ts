import { PLANS_PATH, RUNS_PATH } from './subscription-ui.constants';

/** A page of the subscriptions desk: its path under the desk's link and its name. */
export interface ISubscriptionSection {
	key: 'subscriptions' | 'plans' | 'runs';
	path: string;
	titleKey: string;
	/** Shown only to a person who may bill, where recurring billing is on. */
	billing?: boolean;
}

export const SUBSCRIPTION_SECTIONS: readonly ISubscriptionSection[] = [
	{ key: 'subscriptions', path: '', titleKey: 'SUBSCRIPTIONS.TITLE' },
	{ key: 'plans', path: PLANS_PATH, titleKey: 'SUBSCRIPTIONS.PLANS.TITLE' },
	{ key: 'runs', path: RUNS_PATH, titleKey: 'SUBSCRIPTIONS.RUNS.TITLE', billing: true }
];
