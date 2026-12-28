import { ID } from '@gauzy/contracts';
import { fractionToPercent, isPositive, percentToFraction, plainDecimal, toDecimal } from '../purchasing-ui.helpers';
import { VendorProductTerm, VendorProductTermInput, VendorTermStatus } from '../purchasing-ui.types';

/** What the API gives a term that states no priority of its own. */
export const DEFAULT_TERM_PRIORITY = '100';

/** One vendor price as the user types it. Numbers are kept as typed until they are sent. */
export interface TermValues {
	vendorId: ID | null;
	variantId: ID | null;
	currency: string | null;
	price: string;
	/** Whether `price` is what one unit costs, or what the vendor charges for one pack. */
	pricePer: 'UNIT' | 'PACK';
	minQuantity: string;
	packSize: string;
	packLabel: string;
	discountPercent: string;
	leadTimeDays: string;
	tolerancePercent: string;
	priority: string;
	code: string;
	name: string;
	status: VendorTermStatus;
}

export type TermProblem =
	'required' | 'price' | 'minQuantity' | 'packSize' | 'discount' | 'leadTime' | 'tolerance' | 'priority';

export function emptyTerm(): TermValues {
	return {
		vendorId: null,
		variantId: null,
		currency: null,
		price: '',
		pricePer: 'UNIT',
		minQuantity: '',
		packSize: '',
		packLabel: '',
		discountPercent: '',
		leadTimeDays: '',
		tolerancePercent: '',
		priority: DEFAULT_TERM_PRIORITY,
		code: '',
		name: '',
		status: 'ACTIVE'
	};
}

export function valuesOf(term: VendorProductTerm): TermValues {
	return {
		vendorId: term.vendorId ?? null,
		variantId: term.variantId ?? null,
		currency: term.currency,
		price: plainDecimal(term.unitCost),
		pricePer: 'UNIT',
		minQuantity: isPositive(term.minQuantity) ? plainDecimal(term.minQuantity) : '',
		packSize: term.packSize ? plainDecimal(term.packSize) : '',
		packLabel: term.packLabel ?? '',
		discountPercent: term.discountPercent ? fractionToPercent(term.discountPercent) : '',
		leadTimeDays: typeof term.leadTimeDays === 'number' ? String(term.leadTimeDays) : '',
		tolerancePercent: term.overReceiptTolerancePercent ? fractionToPercent(term.overReceiptTolerancePercent) : '',
		priority: String(term.priority ?? DEFAULT_TERM_PRIORITY),
		code: term.vendorProductCode ?? '',
		name: term.vendorProductName ?? '',
		status: term.status
	};
}

export function termProblems(values: TermValues): Set<TermProblem> {
	const problems = new Set<TermProblem>();
	const check = (problem: TermProblem, wrong: boolean) => wrong && problems.add(problem);
	const optional = (value: string, read: (text: string) => string | null) => !!value.trim() && read(value) === null;

	check('required', !values.vendorId || !values.variantId || !values.currency);
	check('price', toDecimal(values.price) === null);
	check('minQuantity', optional(values.minQuantity, toDecimal));
	// The price of a pack says nothing without the units it holds.
	check('packSize', values.packSize.trim() ? !isPositive(values.packSize) : values.pricePer === 'PACK');
	const discount = percentToFraction(values.discountPercent);
	check('discount', !!values.discountPercent.trim() && (discount === null || Number(discount) > 1));
	check('leadTime', !!values.leadTimeDays.trim() && !/^\d{1,4}$/.test(values.leadTimeDays.trim()));
	check('tolerance', optional(values.tolerancePercent, percentToFraction));
	check('priority', !/^\d{1,6}$/.test(values.priority.trim()));
	return problems;
}

/** The body of a new price: what was left empty is left out, and the API fills in its defaults. */
export function newTermInput(values: TermValues): VendorProductTermInput {
	const price = toDecimal(values.price) as string;
	return withoutEmpty({
		vendorId: values.vendorId ?? undefined,
		variantId: values.variantId ?? undefined,
		currency: values.currency ?? undefined,
		...(values.pricePer === 'PACK' ? { packPrice: price } : { unitCost: price }),
		...sharedInput(values)
	});
}

/**
 * The body of a change: a field that was emptied is sent as null, which clears it. Only what the user changed is sent, so
 * a price someone else wrote in the meantime is not put back.
 */
export function changedTermInput(values: TermValues, term: VendorProductTerm): VendorProductTermInput {
	const inputOf = (from: TermValues): VendorProductTermInput => ({
		unitCost: toDecimal(from.price) as string,
		...sharedInput(from)
	});
	const before = new Map<string, unknown>(Object.entries(inputOf(valuesOf(term))));
	return Object.fromEntries(Object.entries(inputOf(values)).filter(([field, value]) => value !== before.get(field)));
}

function sharedInput(values: TermValues): VendorProductTermInput {
	const days = values.leadTimeDays.trim();
	return {
		minQuantity: toDecimal(values.minQuantity.trim() || '0') as string,
		packSize: toDecimal(values.packSize),
		packLabel: values.packLabel.trim() || null,
		discountPercent: percentToFraction(values.discountPercent),
		leadTimeDays: days ? Number(days) : null,
		overReceiptTolerancePercent: percentToFraction(values.tolerancePercent),
		priority: Number(values.priority),
		vendorProductCode: values.code.trim() || null,
		vendorProductName: values.name.trim() || null,
		status: values.status
	};
}

function withoutEmpty(input: VendorProductTermInput): VendorProductTermInput {
	return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null && value !== undefined));
}
