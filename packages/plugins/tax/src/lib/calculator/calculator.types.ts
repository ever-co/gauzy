import { CurrencyCode, DecimalString, TaxCalculationBasisEnum, TaxCostTreatmentEnum } from '@gauzy/contracts';

/**
 * Where a computed tax is rounded: each line on its own, or once per rate over the whole document.
 */
export type TaxRoundingLevel = 'LINE' | 'DOCUMENT';

/** What a rate charged per unit counts on a line. */
export type TaxUnitMeasure = 'QUANTITY' | 'WEIGHT' | 'VOLUME';

/** What a lump sum is spread over the taxable lines by. */
export type TaxDistributionKey = 'NET' | 'QUANTITY' | 'WEIGHT';

interface ITaxCalculatorRateBase {
	/** Identifies the rate in the document; lines name their rates by it and results repeat it. */
	key: string;
	/** The rate's code: the second sort key, and what a rate on named earlier taxes names. */
	code?: string;
	/** Rates are applied from the lowest priority to the highest. */
	priority: number;
	/** Whether the line's price already contains the tax. */
	isInclusive: boolean;
	/** Where the amount goes, with the document total when omitted. */
	costTreatment?: TaxCostTreatmentEnum;
}

/**
 * One rate as the calculation applies it.
 *
 * The basis is stated by the caller. A stored rate's `calculationBasis` may still disagree with its `isCompound` and
 * `amountType`, so a caller that reads rates from the database takes it from those two until the column is re-derived.
 */
export type ITaxCalculatorRate = ITaxCalculatorRateBase &
	(
		| {
				basis: TaxCalculationBasisEnum.NET | TaxCalculationBasisEnum.RUNNING_TOTAL;
				/** The rate as a fraction: `0.19` is nineteen percent. A negative rate deducts. */
				rate: DecimalString;
		  }
		| {
				basis: TaxCalculationBasisEnum.PRIOR_TAX;
				/** The rate as a fraction. */
				rate: DecimalString;
				/** The codes of the earlier taxes the rate is applied to. */
				basisRateCodes: string[];
		  }
		| {
				basis: TaxCalculationBasisEnum.PER_UNIT;
				/** The amount per unit. */
				amount: DecimalString;
				amountCurrency: CurrencyCode;
				/** The quantity when omitted. */
				perUnitMeasure?: TaxUnitMeasure;
		  }
		| {
				basis: TaxCalculationBasisEnum.LUMP_SUM;
				/** The amount per document; below zero on a credit, whose lines are below zero too. */
				amount: DecimalString;
				amountCurrency: CurrencyCode;
				/** The net when omitted. */
				distributionKey?: TaxDistributionKey;
		  }
	);

/** One line of a document, or one charge taxed like a line. */
export interface ITaxCalculatorLine {
	key: string;
	/**
	 * What the line is taxed on, after its discounts: the price including tax when its rates are included. It is
	 * rounded to the currency's scale before anything is computed from it.
	 */
	amount: DecimalString;
	/**
	 * How many units the amount is for, with the sign of the amount: below zero on a credit, or a rate charged per unit
	 * would add tax to it. One unit when omitted.
	 */
	quantity?: DecimalString;
	/**
	 * The weight of all the units, with the sign of the quantity. Needed by a rate that counts or spreads by weight; `0`
	 * for a line that weighs nothing.
	 */
	weight?: DecimalString;
	/**
	 * The volume of all the units, with the sign of the quantity. Needed by a rate that counts volume; `0` for a line
	 * that has none.
	 */
	volume?: DecimalString;
	/** The rates that apply to the line, in any order. None: the line is not taxed. */
	rateKeys: string[];
}

export interface ITaxCalculatorDocument {
	currency: CurrencyCode;
	/** The currency's decimal places, read from the precision table when omitted. */
	decimals?: number;
	/** Per line when omitted. */
	rounding?: TaxRoundingLevel;
	/** Every rate a line of the document names, in any order. */
	rates: ITaxCalculatorRate[];
	lines: ITaxCalculatorLine[];
}

/** One rate's tax on one line. Amounts are exact at the currency's scale. */
export interface ICalculatedTax {
	rateKey: string;
	/** What the rate was applied to: the line's net for a rate charged per unit or as a lump sum. */
	baseAmount: DecimalString;
	amount: DecimalString;
	costTreatment: TaxCostTreatmentEnum;
}

export interface ICalculatedTaxLine {
	key: string;
	netAmount: DecimalString;
	/** The taxes that are owed with the document total. */
	taxAmount: DecimalString;
	/** The taxes that are added to the item's cost; those that are also payable are in `taxAmount` too. */
	costAmount: DecimalString;
	/** The net plus the payable taxes: the entered price when the rates are included in it. */
	grossAmount: DecimalString;
	/** One entry per rate, in the order the rates were applied. */
	taxes: ICalculatedTax[];
}

export interface ICalculatedDocumentTax {
	currency: CurrencyCode;
	decimals: number;
	netTotal: DecimalString;
	taxTotal: DecimalString;
	costTotal: DecimalString;
	grossTotal: DecimalString;
	/** One entry per line, in the order the lines were given. */
	lines: ICalculatedTaxLine[];
	/** One entry per rate that a line names, in the order the rates were applied: the sums over the lines. */
	rates: ICalculatedTax[];
}
