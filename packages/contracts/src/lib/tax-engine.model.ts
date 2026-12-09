import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IRule, IRuleEvaluationResult, RuleOwnerType } from './rule.model';
import { ITaxLine, ITaxSummaryLine, TaxLineOwnerType } from './tax-line.model';

/**
 * How a document is taxed. A document takes its organization's mode when it is created and keeps it for life, so
 * changing the organization's mode never re-taxes an existing document.
 */
export enum TaxModeEnum {
	/** The rates typed on the document, today's two invoice taxes, are the rates of the calculation. The default. */
	MANUAL = 'MANUAL',
	/** The regime, each line's category and its rates are resolved from the tax configuration. */
	DETERMINED = 'DETERMINED'
}

/**
 * What a rate is applied to.
 */
export enum TaxCalculationBasisEnum {
	/** The line's net after its discounts. The default. */
	NET = 'NET',
	/** The line's net plus every earlier tax of the line: what a compound rate is applied to. */
	RUNNING_TOTAL = 'RUNNING_TOTAL',
	/** Only the earlier taxes the rate names. */
	PRIOR_TAX = 'PRIOR_TAX',
	/** A fixed amount per unit of quantity, weight or volume. */
	PER_UNIT = 'PER_UNIT',
	/** One amount per document, distributed over its taxable lines. */
	LUMP_SUM = 'LUMP_SUM'
}

/**
 * Where the amount of a purchase-side rate goes.
 */
export enum TaxCostTreatmentEnum {
	/** Owed with the document total. The default. */
	PAYABLE = 'PAYABLE',
	/** Added to the item's cost for stock valuation, never to the document total. */
	COST_ONLY = 'COST_ONLY',
	/** Owed with the document total and added to the item's cost. */
	PAYABLE_AND_COST = 'PAYABLE_AND_COST'
}

/**
 * Why a tax result is zero. Each kind is printed with its reason and reported on its own.
 */
export enum TaxZeroKindEnum {
	ZERO_RATED = 'ZERO_RATED',
	EXEMPT = 'EXEMPT',
	OUT_OF_SCOPE = 'OUT_OF_SCOPE',
	/** The buyer accounts for the tax: zero on the sale, a payable and a deductible leg on the purchase. */
	BUYER_ACCOUNTED = 'BUYER_ACCOUNTED'
}

/**
 * What kind of rate set a regime is.
 */
export enum TaxRegimeKindEnum {
	/** The default. */
	STANDARD = 'STANDARD',
	/** The buyer accounts for the tax; the regime's legal mention is printed on every document taxed under it. */
	BUYER_ACCOUNTED = 'BUYER_ACCOUNTED',
	/** Taxed at the destination's rates, selected by the regime's destination trigger. */
	DESTINATION = 'DESTINATION'
}

/**
 * Which date makes a document's tax reportable.
 */
export enum TaxPointBasisEnum {
	/** The default. */
	DOCUMENT_DATE = 'DOCUMENT_DATE',
	DELIVERY_DATE = 'DELIVERY_DATE',
	/** The tax becomes reportable in proportion as payments are allocated to the document. */
	PAYMENT_DATE = 'PAYMENT_DATE'
}

/**
 * The tax state of one commercial document. Its totals belong to the business document engine; this record keeps
 * only what the tax calculation decided.
 */
export interface ITaxDocument extends IBasePerTenantAndOrganizationEntityModel {
	/** The type the business document engine registered the document under, for example `invoice`. */
	documentType: string;
	documentId: ID;
	mode: TaxModeEnum;
	direction: 'SALE' | 'PURCHASE';
	priceIncludesTax: boolean;
	/** None: the document is taxed at the general rate set. */
	taxRegimeId?: ID | null;
	/**
	 * Where the regime came from, in the order they are tried: chosen on the document, assigned to the party, a
	 * determination rule, a regime's destination trigger, the organization's default for the direction.
	 */
	regimeSource?: 'DOCUMENT' | 'PARTY' | 'RULE' | 'DESTINATION' | 'DEFAULT' | null;
	/** The address the document was taxed by, after the fallbacks from the configured one. */
	addressBasisUsed?: 'DELIVERY' | 'BILLING' | 'PARTY_MAIN' | 'ORGANIZATION' | null;
	/** `YYYY-MM-DD`. */
	taxPointDate?: string | null;
	/** Whether the payable total is rounded to the currency's cash increment. */
	roundTotal: boolean;
	/** The tax total a supplier's bill states, compared with the computed tax within the tolerance. */
	statedTaxTotal?: DecimalString | null;
	/** The configuration the draft was taxed with has changed since. */
	isOutOfDate: boolean;
	/** Raised on every recalculation, so a save made on an older one is told the document changed. */
	calculationVersion: number;
}

/**
 * A document's tax as the API, the document forms, the portal and print templates show it.
 */
export interface ITaxDocumentBreakdown {
	document: ITaxDocument;
	/** One tax line per rate part of every document line and charge. */
	lines: ITaxLine[];
	/** The lines grouped by rate. */
	summary: ITaxSummaryLine[];
	currency: CurrencyCode;
	baseAmount: DecimalString;
	taxAmount: DecimalString;
	/** The sum of the lines of negative rate parts, already counted in `taxAmount`, that lowers the payable. */
	withheldAmount: DecimalString;
}

/**
 * The stored reasons behind one tax line of a document line or charge, read back as "Why this tax?".
 */
export interface ITaxDeterminationTrace {
	/** None for a line that resolved no rate. */
	taxLineId?: ID | null;
	ownerType: TaxLineOwnerType;
	ownerId: ID;
	taxRegimeId?: ID | null;
	regimeSource?: ITaxDocument['regimeSource'];
	addressBasisUsed?: ITaxDocument['addressBasisUsed'];
	taxCategoryId?: ID | null;
	/** Where the category came from, the first of these that exists. */
	categorySource?:
		| 'LINE_OVERRIDE'
		| 'ITEM_OVERRIDE'
		| 'VARIANT'
		| 'PRODUCT'
		| 'PRODUCT_CATEGORY'
		| 'PARTY'
		| 'ORGANIZATION'
		| null;
	taxItemOverrideId?: ID | null;
	taxRateId?: ID | null;
	/** How specific the rate's zone was, as the rate resolver names its levels. */
	rateMatchLevel?: string | null;
	/** Every rule set that was evaluated, with its outcome. */
	rules: Array<IRuleEvaluationResult & { ownerType: RuleOwnerType; ownerId: ID }>;
	zeroKind?: TaxZeroKindEnum | null;
	zeroReasonCode?: string | null;
	/** A person corrected the line by hand, which stops its re-resolution. */
	isManual: boolean;
	overriddenById?: ID | null;
	overrideReason?: string | null;
	/** What the calculation noted, for example a line taxed at zero because the organization allows untaxed lines. */
	notices: string[];
}

/**
 * Another category, a specific rate, or "not taxable" for a product, a variant or a product category.
 */
export interface ITaxItemOverride extends IBasePerTenantAndOrganizationEntityModel {
	targetType: 'PRODUCT' | 'VARIANT' | 'PRODUCT_CATEGORY';
	targetId: ID;
	priority: number;
	startsAt?: Date | null;
	endsAt?: Date | null;
	action: 'CATEGORY' | 'RATE' | 'NOT_TAXABLE';
	/** With the `CATEGORY` action. */
	taxCategoryId?: ID | null;
	/** With the `RATE` action. */
	taxRateId?: ID | null;
	/** Why the item is not taxable, printed on the document. */
	reasonCode?: string | null;
	/** The regime, country and province conditions, as rule rows of owner type `TAX_ITEM_OVERRIDE`. */
	conditions?: IRule[];
}

/**
 * Which ledger account one kind of tax amount goes to: the platform's only tax-to-account map.
 */
export interface ITaxAccountMapping extends IBasePerTenantAndOrganizationEntityModel {
	/** A lookup takes the most specific level that has a row. */
	level: 'ORGANIZATION' | 'CATEGORY' | 'RATE' | 'PART';
	taxCategoryId?: ID | null;
	taxRateId?: ID | null;
	taxRatePartId?: ID | null;
	role:
		| 'COLLECTED'
		| 'DEDUCTIBLE'
		| 'NON_RECOVERABLE'
		| 'BUYER_ACCOUNTED_PAYABLE'
		| 'BUYER_ACCOUNTED_DEDUCTIBLE'
		| 'AWAITING_PAYMENT'
		| 'WITHHOLDING_PAYABLE'
		| 'WITHHOLDING_RECEIVABLE'
		| 'ROUNDING';
	withholdingCategoryId?: ID | null;
	/** An account of the accounting plugin, referenced without a foreign key. */
	ledgerAccountId: ID;
	dimensionSetId?: ID | null;
	sourcePackKey?: string | null;
	sourcePackVersion?: string | null;
}

/**
 * A tax number of the organization or of a party, with its validity and its verification evidence.
 */
export interface ITaxRegistration extends IBasePerTenantAndOrganizationEntityModel {
	ownerType: 'ORGANIZATION' | 'CONTACT' | 'VENDOR' | 'SELLER';
	ownerId: ID;
	countryCode: string;
	/** A tax scheme, or the electronic-address scheme of a delivery network. */
	scheme: string;
	number: string;
	/** The number without separators, the form checks and uniqueness use. */
	normalizedNumber: string;
	/** The registration the owner's existing tax number field is kept in step with. */
	isPrimary: boolean;
	/** `YYYY-MM-DD`. */
	validFrom?: string | null;
	/** `YYYY-MM-DD`. */
	validTo?: string | null;
	/** The offline check of the number's structure and check digits. */
	structureStatus?: 'UNCHECKED' | 'VALID' | 'INVALID' | null;
	/** The official register's answer; an unreachable register is `UNAVAILABLE`, never `INVALID`. */
	verificationStatus?: 'UNVERIFIED' | 'VALID' | 'INVALID' | 'UNAVAILABLE' | null;
	verifiedAt?: Date | null;
	verifiedName?: string | null;
	verifiedAddress?: string | null;
	verificationReference?: string | null;
	verifierKey?: string | null;
	nextCheckAt?: Date | null;
}

/**
 * The immutable record of the tax of one confirmed document line, the source of every tax report. A cancellation
 * or a credit appends a reversal; nothing is ever updated.
 */
export interface ITaxRegisterEntry extends IBasePerTenantAndOrganizationEntityModel {
	documentType: string;
	documentId: ID;
	documentNumber?: string | null;
	/** The document's version in the business document engine when the entry was written. */
	documentVersion: number;
	ownerType: TaxLineOwnerType;
	ownerId: ID;
	taxLineId: ID;
	partyType?: Exclude<ITaxRegistration['ownerType'], 'ORGANIZATION'> | null;
	partyId?: ID | null;
	direction: ITaxDocument['direction'];
	taxRegimeId?: ID | null;
	taxCategoryId?: ID | null;
	taxRateId?: ID | null;
	taxRatePartId?: ID | null;
	code?: string | null;
	zeroKind?: TaxZeroKindEnum | null;
	rate: DecimalString;
	baseAmount: DecimalString;
	taxAmount: DecimalString;
	currency: CurrencyCode;
	organizationCurrency: CurrencyCode;
	organizationBaseAmount: DecimalString;
	organizationTaxAmount: DecimalString;
	exchangeRate: DecimalString;
	/** `YYYY-MM-DD`; the entry belongs to the period this date falls in. */
	taxPointDate: string;
	taxPeriodId?: ID | null;
	/** For a late entry, the filed period its tax point date falls in. */
	originalTaxPeriodId?: ID | null;
	isLate: boolean;
	isReversal: boolean;
	reversesEntryId?: ID | null;
	ledgerAccountId?: ID | null;
	registrationId?: ID | null;
	destinationCountry?: string | null;
	isManual: boolean;
	/** Under a payment-date tax point, the share of the tax the payments allocated so far make reportable. */
	reportableAmount: DecimalString;
}

/**
 * One period of a registration's tax calendar.
 */
export interface ITaxPeriod extends IBasePerTenantAndOrganizationEntityModel {
	calendarId: ID;
	/** `YYYY-MM-DD`. */
	startDate: string;
	/** `YYYY-MM-DD`. */
	endDate: string;
	/** `YYYY-MM-DD`. */
	dueDate: string;
	status: 'OPEN' | 'PREPARED' | 'FILED';
	preparedAt?: Date | null;
	/** The frozen report-builder schedule run that holds the period's pack. */
	packRunId?: ID | null;
	filedAt?: Date | null;
	filedById?: ID | null;
	filingReference?: string | null;
	/** The general-ledger lock filing set while accounting is enabled, lifted on reopening. */
	ledgerLockId?: ID | null;
	/** Why a filed period was reopened; it cannot be reopened without one. */
	reopenReason?: string | null;
}

/**
 * A what-if run of a configuration change against open and upcoming documents.
 */
export interface ITaxSimulation extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** The proposed rate, regime, override or rule, as it would be saved. */
	change: Record<string, unknown>;
	/** How many days ahead recurring documents are included. */
	horizonDays: number;
	/** When the simulated change would take effect. */
	activatesAt?: Date | null;
	/** The core operation that runs the simulation and holds its progress, status and summary. */
	operationId?: ID | null;
}

/**
 * The tax stage of the business document engine's totals pipeline, `DOCUMENT_TAX_STAGE`: declared by the engine,
 * answered by the tax plugin.
 *
 * Each call that writes runs on the engine's open transaction, so the tax lines it replaces commit or roll back with
 * the document.
 *
 * @typeParam TInput The engine's totals input for the document, with the nets of the stages before tax.
 * @typeParam TTransaction The transaction the engine runs on.
 */
export interface IDocumentTaxStage<TInput, TTransaction = unknown> {
	/**
	 * Recomputes a draft's tax, replaces its tax lines and answers the amounts for the document's totals.
	 */
	calculate(document: ITaxDocument, input: TInput, transaction: TTransaction): Promise<ITaxDocumentBreakdown>;
	/**
	 * What refuses the document's confirmation, for example a taxable line without a rate, a tax amount without an
	 * account while accounting is enabled, or a stated tax total beyond the tolerance. None: confirmation may go on.
	 */
	validate(
		document: ITaxDocument,
		transaction: TTransaction
	): Promise<Array<{ code: string; ownerType?: TaxLineOwnerType; ownerId?: ID; message: string }>>;
	/**
	 * The document's breakdown as last calculated; none for a document the tax stage never saw.
	 */
	breakdown(document: Pick<ITaxDocument, 'documentType' | 'documentId'>): Promise<ITaxDocumentBreakdown | null>;
}

/**
 * The tax amounts of a document per account and dimension, `LEDGER_TAX_AMOUNTS`: declared by accounting, answered
 * by the tax plugin. It is the only way the ledger resolves the account of a tax amount.
 */
export interface ILedgerTaxAmounts {
	amounts(
		documentType: string,
		documentId: ID
	): Promise<
		Array<{
			role: ITaxAccountMapping['role'];
			ledgerAccountId: ID;
			dimensionSetId?: ID | null;
			taxRatePartId?: ID | null;
			amount: DecimalString;
			currency: CurrencyCode;
			organizationAmount: DecimalString;
		}>
	>;
}

/**
 * A lookup of tax numbers in an official register or a delivery-network directory, `TAX_REGISTRATION_VERIFIER`:
 * declared by the tax plugin, answered by the verifier plugins of country packs.
 */
export interface ITaxRegistrationVerifier {
	/** Stored on the registration and on each of its checks. */
	readonly key: string;
	supports(countryCode: string, scheme: string): boolean;
	/**
	 * A verifier receives the number, its country and its scheme, never the party's name or address. An
	 * unreachable register answers `UNAVAILABLE`, so the save it was asked for is never blocked.
	 */
	verify(input: { countryCode: string; scheme: string; number: string }): Promise<{
		status: Exclude<NonNullable<ITaxRegistration['verificationStatus']>, 'UNVERIFIED'>;
		name?: string;
		address?: string;
		reference?: string;
		/** The register's raw answer, kept as evidence. */
		response?: string;
	}>;
}

/**
 * The return layouts of the shared statement layout model, `TAX_RETURN_LAYOUTS`: declared by the tax plugin,
 * answered by the financial reports layout service. Unbound, a period's pack holds no return and the rest of the
 * tax area is unchanged.
 */
export interface ITaxReturnLayouts {
	/** The organization's layouts of kind `TAX_RETURN`. */
	list(organizationId: ID): Promise<Array<{ id: ID; code: string; name: string }>>;
	/** The boxes of one layout for one period, in the organization's currency, each with its drill-down key. */
	evaluate(
		layoutId: ID,
		period: ITaxPeriod
	): Promise<Array<{ code: string; label: string; value: DecimalString; drillDownKey?: string }>>;
	/** Installs the return layouts a country pack ships, keeping the organization's own edits; answers their ids. */
	registerPackLayouts(
		organizationId: ID,
		sourcePackKey: string,
		sourcePackVersion: string,
		layouts: Record<string, unknown>[]
	): Promise<ID[]>;
}
