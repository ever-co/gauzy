import { IBasePerTenantAndOrganizationEntityModel, ID } from '@gauzy/contracts';

/**
 * The tax records as the API's JSON carries them (`/tax-categories`, `/tax-rates`, `/tax-regimes`). The server's own
 * types live in the API plugin and are not shared with a browser.
 */

/** A decimal column: a number, or its text on a database that answers numerics as text. */
export type DecimalValue = number | string;

/** An instant, as JSON carries it. */
export type DateValue = string | Date;

export type TaxAmountType = 'PERCENT' | 'FIXED';
export type TaxDirection = 'SALE' | 'PURCHASE' | 'BOTH';
export type TaxPartType = 'BASE' | 'TAX';

/** Where a rate or a regime applies. An empty member narrows nothing. */
export interface ITaxZone {
	regionId?: ID | null;
	countryCode?: string | null;
	provinceCode?: string | null;
	postalCodePattern?: string | null;
}

/** What the three kinds of record have in common. */
export interface ITaxRecord extends Omit<IBasePerTenantAndOrganizationEntityModel, 'deletedAt'> {
	id?: ID;
	name: string;
	code?: string | null;
	deletedAt?: DateValue | null;
}

export interface ITaxCategory extends ITaxRecord {
	code: string;
	description?: string | null;
	isDefault: boolean;
}

export interface ITaxRate extends ITaxRecord, ITaxZone {
	taxCategoryId: ID;
	/** A fraction: `0.2` is twenty percent. */
	rate: DecimalValue;
	amountType: TaxAmountType;
	direction: TaxDirection;
	isCompound: boolean;
	/** Whether prices include the tax; null leaves it to the region of the document. */
	isInclusive?: boolean | null;
	isDefault: boolean;
	priority: number;
	startsAt?: DateValue | null;
	endsAt?: DateValue | null;
	/** The regimes the rate is limited to. A rate with none applies to every document. */
	regimeMemberships?: ITaxRegimeRate[];
}

export interface ITaxRatePart {
	id?: ID;
	sequence: number;
	partType: TaxPartType;
	/** The signed share of the rate, as a percentage. */
	factorPercent: DecimalValue;
	/** The share of the amount the part is computed on, as a fraction. */
	baseFactor: DecimalValue;
	amountType: TaxAmountType;
	fixedAmount?: DecimalValue | null;
	fixedCurrency?: string | null;
	postingKey?: string | null;
	label?: string | null;
	metadata?: Record<string, unknown> | null;
}

export interface ITaxRegime extends ITaxRecord, ITaxZone {
	code: string;
	description?: string | null;
	priority: number;
	requiresPartyTaxRegistration: boolean;
	startsAt?: DateValue | null;
	endsAt?: DateValue | null;
}

/** One rate of a regime. */
export interface ITaxRegimeRate {
	id?: ID;
	taxRegimeId: ID;
	taxRateId: ID;
}

/** What the test bench asks about: a category, a destination and the terms of the document. */
export interface ITaxResolveRequest {
	taxCategoryId?: ID;
	taxRegimeId?: ID;
	partyTaxRegistrationPresent?: boolean;
	documentDirection?: TaxDirection;
	countryCode?: string;
	provinceCode?: string;
	postalCode?: string;
	regionTaxInclusive?: boolean;
	at?: string;
}

/** The same question with an amount: one line of the category. */
export interface ITaxCalculateRequest extends Omit<ITaxResolveRequest, 'taxCategoryId'> {
	currency: string;
	lines: Array<{ taxCategoryId?: ID; amount: string; quantity?: string }>;
}

export interface IResolvedTaxRate {
	taxRateId: ID;
	code?: string | null;
	name: string;
	rate: string;
	amountType: TaxAmountType;
	isCompound: boolean;
	isInclusive: boolean;
	matchLevel: string;
	isWinner: boolean;
}

export interface IResolvedTaxRegime {
	taxRegimeId: ID;
	code: string;
	name: string;
	matchLevel: string;
}

export interface ITaxLineDraft {
	taxRateId?: ID;
	taxRatePartId?: ID;
	postingKey?: string | null;
	code?: string | null;
	name: string;
	rate: string;
	isCompound: boolean;
	isInclusive: boolean;
	baseAmount: string;
	amount: string;
	/** What the API notes about the part that produced the line. */
	metadata?: { amountType?: TaxAmountType };
}

export interface ITaxCalculation {
	currency: string;
	netTotal: string;
	taxTotal: string;
	grossTotal: string;
	lines: Array<{ taxRegimeId?: ID | null; taxLines: ITaxLineDraft[] }>;
}
