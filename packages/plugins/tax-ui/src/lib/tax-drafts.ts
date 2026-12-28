import { ID } from '@gauzy/contracts';
import { TaxInput } from './services/tax-api.service';
import { decimalsOf, fractionOf, numberOf, percentOf, sumOf } from './tax-numbers';
import { TAX_LIMITS } from './tax-ui.constants';
import {
	DateValue,
	ITaxCategory,
	ITaxRate,
	ITaxRatePart,
	ITaxRegime,
	ITaxZone,
	TaxAmountType,
	TaxDirection,
	TaxPartType
} from './tax-ui.models';

/** The texts and numbers a form holds: an empty input is an empty text or a null number. */

export interface ITaxZoneDraft {
	countryCode: string | null;
	provinceCode: string;
	postalCodePattern: string;
}

/** Dates as `yyyy-mm-dd`, or empty for an open end. */
export interface ITaxWindowDraft {
	startsOn: string;
	endsOn: string;
}

export interface ITaxCategoryDraft {
	id: ID | null;
	name: string;
	code: string;
	description: string;
	isDefault: boolean;
}

/** Whether prices include the tax: as the region of the document says, always or never. */
export type TaxInclusion = 'REGION' | 'INCLUDED' | 'EXCLUDED';

export interface ITaxPartDraft {
	partType: TaxPartType;
	/** The signed share of the rate, as a percentage. */
	share: number | null;
	/** The share of the amount the part is computed on, as a percentage. */
	base: number | null;
	amountType: TaxAmountType;
	fixedAmount: number | null;
	fixedCurrency: string | null;
	postingKey: string;
	label: string;
	/** Carried through a save unchanged. */
	metadata: Record<string, unknown> | null;
}

export interface ITaxRateDraft extends ITaxZoneDraft, ITaxWindowDraft {
	id: ID | null;
	name: string;
	code: string;
	taxCategoryId: ID | null;
	amountType: TaxAmountType;
	/** The rate as a percentage. */
	percent: number | null;
	direction: TaxDirection;
	isCompound: boolean;
	inclusion: TaxInclusion;
	isDefault: boolean;
	priority: number | null;
	/** Shown, never edited: the API has no list of regions to choose from. */
	regionId: ID | null;
	parts: ITaxPartDraft[];
}

export interface ITaxRegimeDraft extends ITaxZoneDraft, ITaxWindowDraft {
	id: ID | null;
	name: string;
	code: string;
	description: string;
	requiresPartyTaxRegistration: boolean;
	priority: number | null;
	regionId: ID | null;
	rateIds: ID[];
}

/** A field of a form with the translation key of what is wrong with it. */
export type TaxFieldErrors<K extends string = string> = Partial<Record<K, string>>;

/*
|--------------------------------------------------------------------------
| Members the forms share
|--------------------------------------------------------------------------
*/

/** The day an instant falls on in UTC, which is how the tax windows are written. */
export function dayOf(value: DateValue | null | undefined): string {
	if (!value) return '';
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

/** The start of a day in UTC, or null for an empty date. */
export function startOfDay(day: string): string | null {
	return day ? `${day}T00:00:00.000Z` : null;
}

function textOrNull(value: string): string | null {
	return value.trim() || null;
}

function zoneDraft(zone?: ITaxZone): ITaxZoneDraft {
	return {
		countryCode: zone?.countryCode || null,
		provinceCode: zone?.provinceCode ?? '',
		postalCodePattern: zone?.postalCodePattern ?? ''
	};
}

function zoneInput(draft: ITaxZoneDraft) {
	return {
		countryCode: draft.countryCode || null,
		provinceCode: textOrNull(draft.provinceCode),
		postalCodePattern: textOrNull(draft.postalCodePattern)
	};
}

/**
 * Whether a destination can match the zone at all. The API matches country with province and postal code, country with
 * province, the country alone, or a region; a province without its country, or a postal code without its province, is
 * none of them.
 */
export function zoneIsReachable(draft: ITaxZoneDraft & { regionId: ID | null }): boolean {
	if (!draft.countryCode) return !!draft.regionId;
	return !draft.postalCodePattern.trim() || !!draft.provinceCode.trim();
}

function isPattern(text: string): boolean {
	try {
		return !!new RegExp(text);
	} catch {
		return false;
	}
}

type SharedField = 'name' | 'priority' | 'endsOn' | 'postalCodePattern';

function sharedErrors(
	draft: ITaxZoneDraft & ITaxWindowDraft & { name: string; priority: number | null }
): TaxFieldErrors<SharedField> {
	const errors: TaxFieldErrors<SharedField> = {};
	if (!draft.name.trim()) errors.name = 'TAX_ENGINE.ERRORS.REQUIRED';
	if (draft.priority === null || !Number.isInteger(draft.priority) || draft.priority < 0) {
		errors.priority = 'TAX_ENGINE.ERRORS.PRIORITY';
	}
	if (draft.startsOn && draft.endsOn && draft.endsOn <= draft.startsOn) errors.endsOn = 'TAX_ENGINE.ERRORS.WINDOW';
	if (!isPattern(draft.postalCodePattern.trim())) errors.postalCodePattern = 'TAX_ENGINE.ERRORS.PATTERN';
	return errors;
}

/** The members an edit changed. An update states only those, so what the form does not show keeps its value. */
export function changedMembers<T extends object>(before: T, after: T): Partial<T> {
	const changed = (Object.keys(after) as Array<keyof T>).filter((key) => before[key] !== after[key]);
	return Object.fromEntries(changed.map((key) => [key, after[key]])) as Partial<T>;
}

/** The members a new record states: an empty one is left to the API's default. */
export function statedMembers<T extends object>(input: T): Partial<T> {
	return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null)) as Partial<T>;
}

/*
|--------------------------------------------------------------------------
| Categories
|--------------------------------------------------------------------------
*/

export function categoryDraft(category?: ITaxCategory): ITaxCategoryDraft {
	return {
		id: category?.id ?? null,
		name: category?.name ?? '',
		code: category?.code ?? '',
		description: category?.description ?? '',
		isDefault: category?.isDefault ?? false
	};
}

export function categoryInput(draft: ITaxCategoryDraft): TaxInput<ITaxCategory> {
	return {
		name: draft.name.trim(),
		code: draft.code.trim(),
		description: textOrNull(draft.description),
		isDefault: draft.isDefault
	};
}

export function categoryErrors(draft: ITaxCategoryDraft): TaxFieldErrors<'name' | 'code'> {
	const errors: TaxFieldErrors<'name' | 'code'> = {};
	if (!draft.name.trim()) errors.name = 'TAX_ENGINE.ERRORS.REQUIRED';
	if (!draft.code.trim()) errors.code = 'TAX_ENGINE.ERRORS.REQUIRED';
	return errors;
}

/*
|--------------------------------------------------------------------------
| Rates and their parts
|--------------------------------------------------------------------------
*/

/** A new part: the whole rate on the whole amount, which is what a rate without parts is. */
export function newPart(share: number | null = 100, amountType: TaxAmountType = 'PERCENT'): ITaxPartDraft {
	return {
		partType: 'TAX',
		share,
		base: 100,
		amountType,
		fixedAmount: null,
		fixedCurrency: null,
		postingKey: '',
		label: '',
		metadata: null
	};
}

export function partDraft(part: ITaxRatePart): ITaxPartDraft {
	return {
		partType: part.partType ?? 'TAX',
		share: numberOf(part.factorPercent),
		base: numberOf(percentOf(part.baseFactor ?? 1)),
		amountType: part.amountType ?? 'PERCENT',
		fixedAmount: numberOf(part.fixedAmount),
		fixedCurrency: part.fixedCurrency ?? null,
		postingKey: part.postingKey ?? '',
		label: part.label ?? '',
		metadata: part.metadata ?? null
	};
}

/** The parts as the API takes them, applied in the order of the list. */
export function partsInput(parts: readonly ITaxPartDraft[]): ITaxRatePart[] {
	return parts.map((part, index) => {
		const fixed = part.amountType === 'FIXED';
		return {
			sequence: index + 1,
			partType: part.partType,
			factorPercent: part.share ?? 0,
			baseFactor: fractionOf(part.base) ?? 1,
			amountType: part.amountType,
			fixedAmount: fixed ? part.fixedAmount : null,
			fixedCurrency: fixed ? part.fixedCurrency : null,
			postingKey: textOrNull(part.postingKey),
			label: textOrNull(part.label),
			metadata: part.metadata
		};
	});
}

export function samePartsInput(before: readonly ITaxPartDraft[], after: readonly ITaxPartDraft[]): boolean {
	return JSON.stringify(partsInput(before)) === JSON.stringify(partsInput(after));
}

const INCLUSION_VALUES: Record<TaxInclusion, boolean | null> = { REGION: null, INCLUDED: true, EXCLUDED: false };

function inclusionOf(isInclusive?: boolean | null): TaxInclusion {
	if (isInclusive === true) return 'INCLUDED';
	return isInclusive === false ? 'EXCLUDED' : 'REGION';
}

export function rateDraft(rate?: ITaxRate, parts: readonly ITaxRatePart[] = []): ITaxRateDraft {
	return {
		id: rate?.id ?? null,
		name: rate?.name ?? '',
		code: rate?.code ?? '',
		taxCategoryId: rate?.taxCategoryId ?? null,
		amountType: rate?.amountType ?? 'PERCENT',
		percent: rate ? numberOf(percentOf(rate.rate)) : null,
		direction: rate?.direction ?? 'SALE',
		isCompound: rate?.isCompound ?? false,
		inclusion: inclusionOf(rate?.isInclusive),
		isDefault: rate?.isDefault ?? false,
		priority: rate?.priority ?? 0,
		regionId: rate?.regionId ?? null,
		...zoneDraft(rate),
		startsOn: dayOf(rate?.startsAt),
		endsOn: dayOf(rate?.endsAt),
		parts: [...parts].sort((left, right) => left.sequence - right.sequence).map(partDraft)
	};
}

export function rateInput(draft: ITaxRateDraft): TaxInput<ITaxRate> {
	return {
		name: draft.name.trim(),
		code: textOrNull(draft.code),
		taxCategoryId: draft.taxCategoryId,
		amountType: draft.amountType,
		// A fixed rate states its amount in its parts; the percentage it still has to name takes nothing.
		rate: draft.amountType === 'FIXED' ? 0 : fractionOf(draft.percent),
		direction: draft.direction,
		isCompound: draft.isCompound,
		isInclusive: INCLUSION_VALUES[draft.inclusion],
		isDefault: draft.isDefault,
		priority: draft.priority,
		...zoneInput(draft),
		startsAt: startOfDay(draft.startsOn),
		endsAt: startOfDay(draft.endsOn)
	};
}

/**
 * The members of a rate an edit starts from. The form reads a fixed rate as one of 0 %, whatever percentage the API
 * still holds for it, so an edit that changes the kind of a rate starts from what the API holds.
 */
export function rateInputBefore(stored: ITaxRateDraft, draft: ITaxRateDraft): TaxInput<ITaxRate> {
	const input = rateInput(stored);
	return stored.amountType === draft.amountType ? input : { ...input, rate: fractionOf(stored.percent) };
}

/** A rate as the API holds it once a draft was written as a new kind: a fixed one has no percentage. */
export function asStored(draft: ITaxRateDraft): ITaxRateDraft {
	return draft.amountType === 'FIXED' ? { ...draft, percent: 0 } : draft;
}

export type TaxRateField = SharedField | 'taxCategoryId' | 'percent' | 'parts';

export function rateErrors(draft: ITaxRateDraft): TaxFieldErrors<TaxRateField> {
	const errors: TaxFieldErrors<TaxRateField> = sharedErrors(draft);
	if (!draft.taxCategoryId) errors.taxCategoryId = 'TAX_ENGINE.ERRORS.REQUIRED';
	const { percent } = draft;
	const maxDecimals = TAX_LIMITS.fractionDecimals - 2;
	if (draft.amountType === 'PERCENT' && (percent === null || percent < 0 || decimalsOf(percent) > maxDecimals)) {
		errors.percent = 'TAX_ENGINE.ERRORS.PERCENT';
	}
	const parts = partListError(draft.parts, draft.amountType);
	if (parts || draft.parts.some((part) => Object.keys(partErrors(part)).length)) {
		errors.parts = parts ?? 'TAX_ENGINE.ERRORS.PARTS';
	}
	return errors;
}

export type TaxPartField = 'share' | 'base' | 'fixedAmount' | 'fixedCurrency';

export function partErrors(part: ITaxPartDraft): TaxFieldErrors<TaxPartField> {
	const errors: TaxFieldErrors<TaxPartField> = {};
	if (!part.share || decimalsOf(part.share) > TAX_LIMITS.fractionDecimals) errors.share = 'TAX_ENGINE.ERRORS.SHARE';
	if (!part.base || part.base < 0 || decimalsOf(part.base) > TAX_LIMITS.fractionDecimals - 2) {
		errors.base = 'TAX_ENGINE.ERRORS.BASE';
	}
	if (part.amountType === 'FIXED') {
		if (part.fixedAmount === null || decimalsOf(part.fixedAmount) > TAX_LIMITS.fractionDecimals) {
			errors.fixedAmount = 'TAX_ENGINE.ERRORS.FIXED_AMOUNT';
		}
		if (!part.fixedCurrency) errors.fixedCurrency = 'TAX_ENGINE.ERRORS.CURRENCY';
	}
	return errors;
}

/** What the shares of the parts that post tax come to, on each side. */
export function shareTotals(parts: readonly ITaxPartDraft[]): { positive: number; negative: number } {
	const shares = parts.filter((part) => part.partType === 'TAX').map((part) => part.share ?? 0);
	return {
		positive: sumOf(shares.filter((share) => share > 0)),
		negative: sumOf(shares.filter((share) => share < 0))
	};
}

/**
 * Whether a fixed rate has a tax line that charges nothing: a share of its percentage, which the form writes as 0. A rate
 * the API already holds as a fixed one with a percentage keeps that percentage, and its shares charge it.
 */
export function hasIdleShare(draft: ITaxRateDraft, stored: ITaxRateDraft): boolean {
	if (draft.amountType !== 'FIXED' || (stored.amountType === 'FIXED' && !!stored.percent)) return false;
	return draft.parts.some(({ partType, amountType }) => partType === 'TAX' && amountType === 'PERCENT');
}

/** What keeps the API from taking the list as a whole, as a translation key. */
export function partListError(parts: readonly ITaxPartDraft[], rateAmountType: TaxAmountType): string | null {
	const { positive, negative } = shareTotals(parts);
	if (positive !== 0 && positive !== 100) return 'TAX_ENGINE.ERRORS.POSITIVE_SHARES';
	if (negative !== 0 && negative !== -100) return 'TAX_ENGINE.ERRORS.NEGATIVE_SHARES';
	const hasFixedTax = parts.some(
		(part) => part.amountType === 'FIXED' && part.partType === 'TAX' && !!part.fixedAmount
	);
	return rateAmountType === 'FIXED' && !hasFixedTax ? 'TAX_ENGINE.ERRORS.FIXED_PART' : null;
}

/*
|--------------------------------------------------------------------------
| Regimes
|--------------------------------------------------------------------------
*/

export function regimeDraft(regime?: ITaxRegime, rateIds: readonly ID[] = []): ITaxRegimeDraft {
	return {
		id: regime?.id ?? null,
		name: regime?.name ?? '',
		code: regime?.code ?? '',
		description: regime?.description ?? '',
		requiresPartyTaxRegistration: regime?.requiresPartyTaxRegistration ?? false,
		priority: regime?.priority ?? 0,
		regionId: regime?.regionId ?? null,
		...zoneDraft(regime),
		startsOn: dayOf(regime?.startsAt),
		endsOn: dayOf(regime?.endsAt),
		rateIds: [...rateIds]
	};
}

export function regimeInput(draft: ITaxRegimeDraft): TaxInput<ITaxRegime> {
	return {
		name: draft.name.trim(),
		code: draft.code.trim(),
		description: textOrNull(draft.description),
		requiresPartyTaxRegistration: draft.requiresPartyTaxRegistration,
		priority: draft.priority,
		...zoneInput(draft),
		startsAt: startOfDay(draft.startsOn),
		endsAt: startOfDay(draft.endsOn)
	};
}

export type TaxRegimeField = SharedField | 'code' | 'rateIds';

export function regimeErrors(draft: ITaxRegimeDraft): TaxFieldErrors<TaxRegimeField> {
	const errors: TaxFieldErrors<TaxRegimeField> = sharedErrors(draft);
	if (!draft.code.trim()) errors.code = 'TAX_ENGINE.ERRORS.REQUIRED';
	if (!draft.rateIds.length) errors.rateIds = 'TAX_ENGINE.ERRORS.REGIME_RATES';
	return errors;
}

export function sameIds(before: readonly ID[], after: readonly ID[]): boolean {
	return before.length === after.length && before.every((id) => after.includes(id));
}

/**
 * Whether two rates would mean different things under one code on the same day: the same code, a direction in common
 * and windows that meet. The API refuses that on a save; a restored rate is not checked there.
 */
export function clashes(left: ITaxRate, right: ITaxRate): boolean {
	if (!left.code || left.code !== right.code) return false;
	const sameSide = left.direction === right.direction || left.direction === 'BOTH' || right.direction === 'BOTH';
	const startsBeforeEnd = (from: ITaxRate, to: ITaxRate) =>
		!from.startsAt || !to.endsAt || new Date(from.startsAt).getTime() < new Date(to.endsAt).getTime();
	return sameSide && startsBeforeEnd(left, right) && startsBeforeEnd(right, left);
}
