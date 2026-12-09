import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString, RoundingMode } from './money.model';
import { ITaxRegisterEntry } from './tax-engine.model';

/**
 * A rule for tax the payer withholds from what it pays and owes to the authority instead.
 */
export interface IWithholdingCategory extends IBasePerTenantAndOrganizationEntityModel {
	code: string;
	name: string;
	/** `PURCHASE`: the organization withholds from what it pays a supplier. `SALE`: a customer withholds from what it pays the organization. */
	side: 'PURCHASE' | 'SALE';
	/** Whether the withheld rate applies to the amount without tax or with it. */
	basis: 'NET' | 'GROSS';
	/**
	 * `DOCUMENT`: recorded from the document's tax line of the negative rate part `taxRatePartId` names. `BILL` and
	 * `PAYMENT`: computed by the withholding service when the bill is confirmed or the payment allocated.
	 */
	moment: 'DOCUMENT' | 'BILL' | 'PAYMENT';
	taxRatePartId?: ID | null;
	/** The year cumulative thresholds count over. */
	yearBasis: 'FISCAL' | 'CALENDAR';
	thresholdPerDocument?: DecimalString | null;
	/** Per party and tax year. */
	thresholdCumulative?: DecimalString | null;
	thresholdCurrency?: CurrencyCode | null;
	/** Once a threshold is crossed, withhold on the excess only or on the whole year's base. */
	thresholdMode: 'EXCESS_ONLY' | 'WHOLE_BASE';
	roundingRule: RoundingMode;
	/** The supplier record of the authority the withheld amounts are remitted to. */
	authorityVendorId?: ID | null;
	sourcePackKey?: string | null;
	sourcePackVersion?: string | null;
	isLocallyModified?: boolean;
}

/**
 * A party's right to be withheld at a reduced rate in one category, within its validity and up to its limit.
 */
export interface IWithholdingCertificate extends IBasePerTenantAndOrganizationEntityModel {
	partyType: NonNullable<ITaxRegisterEntry['partyType']>;
	partyId: ID;
	categoryId: ID;
	number: string;
	rate: DecimalString;
	/** `YYYY-MM-DD`. */
	validFrom: string;
	/** `YYYY-MM-DD`. */
	validTo?: string | null;
	/** The base the reduced rate covers; a base beyond it is withheld at the category's rate. */
	limitAmount?: DecimalString | null;
	limitCurrency?: CurrencyCode | null;
	consumedAmount: DecimalString;
	fileId?: ID | null;
}

/**
 * One withholding on one document version and category. Recorded entries are never edited: a correction is an
 * adjusting entry, a cancellation a reversal.
 */
export interface IWithholdingEntry extends IBasePerTenantAndOrganizationEntityModel {
	side: IWithholdingCategory['side'];
	documentType: string;
	documentId: ID;
	/**
	 * The version of the event that wrote the entry: the document's version for moments `DOCUMENT` and `BILL`, the
	 * allocation's sequence on the payment for moment `PAYMENT`, 1 for the first.
	 */
	documentVersion: number;
	taxLineId?: ID | null;
	/** The `taxLineId`, or `*` for an entry without a tax line, so the entry's unique key holds on every dialect. */
	taxLineKey: string;
	partyType: NonNullable<ITaxRegisterEntry['partyType']>;
	partyId: ID;
	categoryId: ID;
	certificateId?: ID | null;
	baseAmount: DecimalString;
	rate: DecimalString;
	amount: DecimalString;
	/** What should have been withheld, when it differs from `amount`. */
	expectedAmount?: DecimalString | null;
	currency: CurrencyCode;
	organizationCurrency: CurrencyCode;
	organizationBaseAmount: DecimalString;
	organizationAmount: DecimalString;
	/** Which threshold made the withholding due. */
	thresholdBasis?: 'NONE' | 'PER_DOCUMENT' | 'CUMULATIVE' | null;
	/** The party's base in the category over the tax year, this entry included. */
	yearToDateBase?: DecimalString | null;
	taxYear: number;
	state: 'IN_BALANCE' | 'SHORT' | 'EXCESS' | 'DUPLICATE' | 'REVERSED' | 'REMITTED';
	isAdjustment: boolean;
	adjustsEntryId?: ID | null;
	/** The `adjustsEntryId`, or `*` for an entry that adjusts none. */
	adjustsKey: string;
	/** Why the withholding was forced, waived or adjusted. */
	reason?: string | null;
	remittanceId?: ID | null;
	/** What a customer withheld from a receipt: the certificate it handed over. */
	receivedCertificateNumber?: string | null;
	/** `YYYY-MM-DD`. */
	receivedCertificateDate?: string | null;
	receivedFileId?: ID | null;
}

/**
 * The payment of open withholding entries to one authority for one period.
 */
export interface IWithholdingRemittance extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	authorityVendorId: ID;
	/** `YYYY-MM-DD`. */
	periodStart: string;
	/** `YYYY-MM-DD`. */
	periodEnd: string;
	status: 'DRAFT' | 'PAID' | 'CANCELLED';
	totalAmount: DecimalString;
	/** The reversals of entries remitted earlier, carried to this remittance as a credit. */
	creditsApplied: DecimalString;
	currency: CurrencyCode;
	paymentId?: ID | null;
}

/**
 * The numbered proof of what was withheld from one party over a period or a year.
 */
export interface IWithholdingStatement extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	partyType: NonNullable<ITaxRegisterEntry['partyType']>;
	partyId: ID;
	kind: 'PERIOD' | 'ANNUAL';
	/** `YYYY-MM-DD`. */
	periodStart: string;
	/** `YYYY-MM-DD`. */
	periodEnd: string;
	/** In the organization's currency. */
	totalBase: DecimalString;
	/** In the organization's currency. */
	totalWithheld: DecimalString;
	fileId?: ID | null;
	sentAt?: Date | null;
}
