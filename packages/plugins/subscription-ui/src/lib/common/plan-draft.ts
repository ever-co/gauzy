import { targetValue } from '../services/subscription-lookup.service';
import { BillingPeriod, IPlanBody, ISubscriptionPlan } from '../models/subscription.model';
import { percentOf, typeable, typedAmount, typedPercent, typedWhole } from './decimal';

/** A plan as it is typed: every number still a text. */
export interface IPlanDraft {
	name: string;
	code: string;
	description: string;
	/** What is sold, as the picker names it: `product:<id>`, `variant:<id>`, or nothing. */
	target: string | null;
	billingPeriod: BillingPeriod;
	billingInterval: string;
	maxBillingCycles: string;
	trialDays: string;
	currency: string | null;
	setupFee: string;
	discount: string;
	isActive: boolean;
}

/** The fields that can be wrong. */
export type PlanField =
	'name' | 'code' | 'billingInterval' | 'maxBillingCycles' | 'trialDays' | 'currency' | 'setupFee' | 'discount';

export function newPlan(currency: string | null): IPlanDraft {
	return {
		name: '',
		code: '',
		description: '',
		target: null,
		billingPeriod: 'MONTHLY',
		billingInterval: '1',
		maxBillingCycles: '',
		trialDays: '',
		currency,
		setupFee: '',
		discount: '',
		isActive: true
	};
}

export function draftOf(plan: ISubscriptionPlan): IPlanDraft {
	const { productId, variantId, discountPercentage } = plan;
	return {
		name: plan.name,
		code: plan.code,
		description: plan.description ?? '',
		target: variantId ? targetValue.variant(variantId) : productId ? targetValue.product(productId) : null,
		billingPeriod: plan.billingPeriod,
		billingInterval: typeable(plan.billingInterval),
		maxBillingCycles: typeable(plan.maxBillingCycles),
		trialDays: typeable(plan.trialDays),
		currency: plan.currency,
		setupFee: typeable(plan.setupFee),
		discount: discountPercentage ? percentOf(discountPercentage) : '',
		isActive: plan.isActive
	};
}

/**
 * What a changed plan is sent as: only the fields that differ from the plan as it was read. Plans have no version, so a
 * field sent back unchanged would undo what somebody else did to it meanwhile. What a plan sells is one choice in two
 * fields, so both are sent once either differs.
 */
export function planChanges(read: ISubscriptionPlan, body: IPlanBody): Partial<IPlanBody> {
	const before = planOf(draftOf(read)).body;
	const differs = (field: keyof IPlanBody) => body[field] !== before[field];
	const isTarget = (field: keyof IPlanBody) => field === 'productId' || field === 'variantId';
	const targetDiffers = differs('productId') || differs('variantId');
	const fields = Object.keys(body) as (keyof IPlanBody)[];
	return Object.fromEntries(
		fields
			.filter((field) => (isTarget(field) ? targetDiffers : differs(field)))
			.map((field) => [field, body[field]])
	);
}

/** What was typed as the API takes it, and the fields it cannot take. A field that may be empty is sent as nothing. */
export function planOf(draft: IPlanDraft): { body: IPlanBody; wrong: PlanField[] } {
	const wrong: PlanField[] = [];
	const optional = <T>(field: PlanField, text: string, typed: (text: string) => T | null): T | null => {
		if (!text.trim()) return null;
		const value = typed(text);
		if (value === null) wrong.push(field);
		return value;
	};
	const currency = draft.currency ?? '';
	const billingInterval = typedWhole(draft.billingInterval, 1);
	if (!draft.name.trim()) wrong.push('name');
	if (!draft.code.trim()) wrong.push('code');
	if (billingInterval === null) wrong.push('billingInterval');
	const maxBillingCycles = optional('maxBillingCycles', draft.maxBillingCycles, (text) => typedWhole(text, 1));
	const trialDays = optional('trialDays', draft.trialDays, (text) => typedWhole(text, 0));
	if (!currency) wrong.push('currency');
	const setupFee = optional('setupFee', draft.setupFee, (text) => typedAmount(text, currency));
	const discountPercentage = optional('discount', draft.discount, typedPercent);
	const [kind, id] = draft.target?.split(':') ?? [];
	return {
		wrong,
		body: {
			name: draft.name.trim(),
			code: draft.code.trim(),
			description: draft.description.trim() || null,
			productId: kind === 'product' ? id : null,
			variantId: kind === 'variant' ? id : null,
			billingPeriod: draft.billingPeriod,
			billingInterval: billingInterval ?? 1,
			maxBillingCycles,
			trialDays,
			setupFee,
			discountPercentage,
			currency,
			isActive: draft.isActive
		}
	};
}
