import { IBasePerTenantAndOrganizationEntityModel, IBasePerTenantEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IRule } from './rule.model';

/**
 * Accounting: the master data an organization keeps its books on. The accounting profile, the chart of accounts with
 * its types, designations, categories and templates, the fiscal calendar, the ledger books, the analytic dimensions
 * with their rules, defaults and splits, the seasonal distributions and the opening balances.
 *
 * The organization record keeps its currency and its fiscal dates, and the identifiers handed to an outside
 * accounting system stay where they are: these shapes add to them and replace none.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings and the last day of a validity is part of it; amounts, rates and
 * percentages travel as exact decimals.
 */

// ------------------------------------------------------------------ profile

/** Where an organization stands with its books. */
export enum AccountingProfileState {
	NOT_STARTED = 'NOT_STARTED',
	IN_SETUP = 'IN_SETUP',
	/** Documents dated on or after the go-live date are posted. */
	LIVE = 'LIVE'
}

/** Where the chart of accounts of an organization comes from. */
export enum AccountingChartSource {
	TEMPLATE = 'TEMPLATE',
	/** The chart of another organization of the tenant. */
	COPY = 'COPY',
	IMPORT = 'IMPORT',
	/** The five class roots and nothing under them. */
	EMPTY = 'EMPTY'
}

/** A step of the accounting setup, in the order the setup offers them. */
export enum AccountingSetupStep {
	CHART = 'CHART',
	FISCAL_YEAR = 'FISCAL_YEAR',
	LEDGER_BOOKS = 'LEDGER_BOOKS',
	DIMENSIONS = 'DIMENSIONS',
	DESIGNATIONS = 'DESIGNATIONS'
}

/** What the setup has done so far, so that it resumes where it stopped. */
export interface IAccountingSetupState {
	chartSource?: AccountingChartSource | null;
	completedSteps: AccountingSetupStep[];
}

/** The accounting state of one organization: one row per organization. */
export interface IAccountingProfile extends IBasePerTenantAndOrganizationEntityModel {
	state: AccountingProfileState;
	/** `YYYY-MM-DD`; the first date documents are posted from. */
	goLiveDate?: string | null;
	wentLiveAt?: Date | null;
	wentLiveByUserId?: ID | null;
	/** The template the chart came from, with the version that was applied. */
	chartTemplateKey?: string | null;
	chartTemplateVersion?: string | null;
	/** The organization whose chart this one follows. */
	followsChartOfId?: ID | null;
	/** The organization whose fiscal calendar this one follows. */
	followsCalendarOfId?: ID | null;
	/**
	 * The currency the books are kept in, taken from the organization's at setup. The organization's own currency can
	 * change afterwards and this one stays.
	 */
	ledgerCurrency?: CurrencyCode | null;
	setupState: IAccountingSetupState;
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}

/** Whether a finding stops what it was found on. */
export enum AccountingFindingSeverity {
	BLOCKING = 'BLOCKING',
	ADVISORY = 'ADVISORY'
}

/** What the readiness check of an organization finds. */
export enum AccountingReadinessCode {
	/** One of the five class roots is missing. */
	CLASS_ROOT_MISSING = 'CLASS_ROOT_MISSING',
	/** A default role that postings need has no account. */
	DESIGNATION_MISSING = 'DESIGNATION_MISSING',
	NO_OPEN_FISCAL_YEAR = 'NO_OPEN_FISCAL_YEAR',
	/** A dimension some account requires has no value to choose. */
	REQUIRED_DIMENSION_EMPTY = 'REQUIRED_DIMENSION_EMPTY',
	ORGANIZATION_CURRENCY_MISSING = 'ORGANIZATION_CURRENCY_MISSING',
	/** The chart has control accounts and no feature keeps open items. */
	OPEN_ITEM_REGISTER_MISSING = 'OPEN_ITEM_REGISTER_MISSING',
	/** The organization's currency is no longer the one its books are kept in. */
	ORGANIZATION_CURRENCY_DIFFERS = 'ORGANIZATION_CURRENCY_DIFFERS',
	/** The organization's fiscal dates are not those of the current fiscal year. */
	ORGANIZATION_FISCAL_DATES_DIFFER = 'ORGANIZATION_FISCAL_DATES_DIFFER',
	/** A change of the followed chart could not be applied here. */
	CHART_FOLLOW_CONFLICT = 'CHART_FOLLOW_CONFLICT'
}

/** One result of the readiness check. An organization goes live only without a blocking one. */
export interface IAccountingReadinessFinding {
	code: AccountingReadinessCode;
	severity: AccountingFindingSeverity;
	message: string;
	/** The record the finding is about: an account, a dimension, a fiscal year. */
	recordId?: ID | null;
	/** What the message names, for example the class, the role or the two currencies. */
	details?: Record<string, string>;
	/** The page of the web app where it is put right. */
	fixLink?: string | null;
}

// ------------------------------------------------------------------ chart of accounts

/** The class of an account. Its statement and its natural balance side follow from it. */
export enum LedgerAccountClass {
	ASSET = 'ASSET',
	LIABILITY = 'LIABILITY',
	EQUITY = 'EQUITY',
	INCOME = 'INCOME',
	EXPENSE = 'EXPENSE'
}

export enum LedgerAccountKind {
	/** Holds other accounts and is never posted to. */
	GROUP = 'GROUP',
	/** Takes ledger lines and holds no other account. */
	POSTING = 'POSTING'
}

export enum LedgerBalanceSide {
	DEBIT = 'DEBIT',
	CREDIT = 'CREDIT'
}

/** What happens to a posting that turns the balance of an account to the side it is not expected on. */
export enum LedgerExpectedSideAction {
	WARN = 'WARN',
	BLOCK = 'BLOCK'
}

/** What an account type makes of its accounts. */
export enum LedgerAccountTrait {
	/** Offered as a bank or cash account. */
	MONEY = 'MONEY',
	/** Every line needs a party and becomes an open item. */
	CONTROL = 'CONTROL',
	/** Offered to the tax engine for its amounts. */
	TAX = 'TAX',
	/** Takes the postings of the feature that owns it and refuses manual lines. */
	SYSTEM_POSTED = 'SYSTEM_POSTED',
	/** Expected to return to zero. */
	CLEARING = 'CLEARING',
	/** Receives the result of the year when it is closed. */
	CARRY_FORWARD = 'CARRY_FORWARD',
	ROUNDING = 'ROUNDING',
	EXCHANGE_DIFFERENCE = 'EXCHANGE_DIFFERENCE',
	DEFERRAL = 'DEFERRAL'
}

/** The part a party plays on the lines of a control account. */
export enum LedgerPartyRole {
	CUSTOMER = 'CUSTOMER',
	SUPPLIER = 'SUPPLIER',
	EMPLOYEE = 'EMPLOYEE'
}

/** The kind of record a party is. */
export enum LedgerPartyType {
	CONTACT = 'CONTACT',
	VENDOR = 'VENDOR',
	EMPLOYEE = 'EMPLOYEE'
}

/** An entry of the account type catalogue: the core types, and those other plugins contribute. */
export interface ILedgerAccountType {
	/** What an account stores; unique in the catalogue. */
	key: string;
	name: string;
	description?: string | null;
	allowedClasses: LedgerAccountClass[];
	traits: LedgerAccountTrait[];
	/** With the `CONTROL` trait: the one role the party of a line plays. */
	partyRole?: LedgerPartyRole | null;
	/** The plugin that contributes the type is no longer loaded: accounts keep it and no other account can take it. */
	isUnavailable?: boolean;
}

/** An account of an organization's chart. */
export interface ILedgerAccount extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the organization whatever its case. */
	code?: string | null;
	/** Unique among the accounts of one parent. */
	name: string;
	/** The name in other languages, by language code. */
	nameTranslations?: Record<string, string> | null;
	class: LedgerAccountClass;
	kind: LedgerAccountKind;
	/** One of the five class roots, which are never moved, archived or deleted. */
	isRoot: boolean;
	/** None: a class root. */
	parentId?: ID | null;
	parent?: ILedgerAccount | null;
	/** The ids from the class root down to the account, joined by `/`. */
	path: string;
	depth: number;
	position: number;
	/** The account type of a posting account. */
	typeKey?: string | null;
	categoryId?: ID | null;
	category?: ILedgerAccountCategory | null;
	/** Only lines in this currency are accepted. None: every currency. */
	currency?: CurrencyCode | null;
	/** The side the balance is expected on, with what a posting that turns it meets. */
	expectedSide?: LedgerBalanceSide | null;
	expectedSideAction?: LedgerExpectedSideAction | null;
	/** Only users who may post to restricted accounts, and system procedures, post to it. */
	isRestricted: boolean;
	/** The account of the followed chart this one was created from. */
	sourceAccountId?: ID | null;
	/** The account this one was merged into; its own ledger lines stay as they are. */
	mergedIntoId?: ID | null;
	description?: string | null;
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}

/** The default roles an organization designates one account each for. Other features add roles of their own. */
export enum LedgerDesignationRole {
	DEFAULT_RECEIVABLE = 'DEFAULT_RECEIVABLE',
	DEFAULT_PAYABLE = 'DEFAULT_PAYABLE',
	ROUNDING = 'ROUNDING',
	/** The difference of an opening balance within the rounding tolerance. */
	OPENING_ROUNDING = 'OPENING_ROUNDING',
	/** The remainder of an opening balance a user assigned on purpose. */
	OPENING_OFFSET = 'OPENING_OFFSET',
	RETAINED_EARNINGS = 'RETAINED_EARNINGS',
	/** The exchange differences: an organization that keeps gains and losses together names one account for both. */
	REALIZED_EXCHANGE_GAIN = 'REALIZED_EXCHANGE_GAIN',
	REALIZED_EXCHANGE_LOSS = 'REALIZED_EXCHANGE_LOSS',
	UNREALIZED_EXCHANGE_GAIN = 'UNREALIZED_EXCHANGE_GAIN',
	UNREALIZED_EXCHANGE_LOSS = 'UNREALIZED_EXCHANGE_LOSS',
	/** Keeps each value of a balanced dimension in balance. */
	DIMENSION_CLEARING = 'DIMENSION_CLEARING',
	INTER_ORGANIZATION_BALANCE = 'INTER_ORGANIZATION_BALANCE'
}

/** The account that plays a default role in an organization. */
export interface ILedgerAccountDesignation extends IBasePerTenantAndOrganizationEntityModel {
	/** A {@link LedgerDesignationRole}, or the role of another feature. */
	role: string;
	accountId: ID;
	account?: ILedgerAccount;
	/** `YYYY-MM-DD`. */
	validFrom?: string | null;
}

/** The margin a category counts toward on an income statement. */
export enum LedgerMarginTier {
	DIRECT = 'DIRECT',
	OPERATING = 'OPERATING',
	OTHER = 'OTHER'
}

/** The part of a cash flow statement a category belongs to. */
export enum CashFlowSection {
	OPERATING = 'OPERATING',
	INVESTING = 'INVESTING',
	FINANCING = 'FINANCING'
}

/** A reporting group of accounts of one class. */
export interface ILedgerAccountCategory extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	class: LedgerAccountClass;
	parentId?: ID | null;
	position: number;
	marginTier?: LedgerMarginTier | null;
	cashFlowSection?: CashFlowSection | null;
	description?: string | null;
}

// ------------------------------------------------------------------ chart templates and import

export enum ChartTemplateReviewStatus {
	REVIEWED = 'REVIEWED',
	/** Offered only where the tenant allows unreviewed templates. */
	NOT_REVIEWED = 'NOT_REVIEWED'
}

export enum ChartTemplateOrigin {
	SHIPPED = 'SHIPPED',
	/** Of another plugin, for example a country's chart. */
	CONTRIBUTED = 'CONTRIBUTED',
	/** Saved by the tenant from one of its charts. */
	TENANT = 'TENANT'
}

/** An account of a chart template, with the accounts under it. */
export interface IChartTemplateAccount {
	/** Names the account within the template. */
	key: string;
	code?: string | null;
	name: string;
	nameTranslations?: Record<string, string> | null;
	class: LedgerAccountClass;
	kind: LedgerAccountKind;
	typeKey?: string | null;
	/** The key of one of the template's categories. */
	categoryKey?: string | null;
	currency?: CurrencyCode | null;
	isRestricted?: boolean;
	children?: IChartTemplateAccount[];
}

export interface IChartTemplateCategory {
	/** Names the category within the template. */
	key: string;
	name: string;
	class: LedgerAccountClass;
	parentKey?: string | null;
	marginTier?: LedgerMarginTier | null;
	cashFlowSection?: CashFlowSection | null;
}

export interface IChartTemplateDesignation {
	/** A {@link LedgerDesignationRole}, or the role of another feature. */
	role: string;
	accountKey: string;
}

/** A dimension requirement the template suggests, for whole classes or for accounts it names. */
export interface IChartTemplateDimensionRule {
	dimensionCode: string;
	requirement: AnalyticDimensionRequirement;
	classes?: LedgerAccountClass[];
	accountKeys?: string[];
}

/** Everything applying a template creates. */
export interface IChartTemplateDocument {
	/** The five class roots, each with its tree. */
	accounts: IChartTemplateAccount[];
	categories?: IChartTemplateCategory[];
	designations?: IChartTemplateDesignation[];
	dimensionRules?: IChartTemplateDimensionRule[];
}

/** A reusable chart. The shipped and contributed ones are listed with those a tenant saved. */
export interface IChartTemplate extends IBasePerTenantEntityModel {
	/** The same in every version of the template. */
	key: string;
	version: string;
	name: string;
	/** ISO 3166-1 alpha-2. None: for any country. */
	countryCode?: string | null;
	/** The language codes its names are written in. */
	languages: string[];
	reviewStatus: ChartTemplateReviewStatus;
	origin: ChartTemplateOrigin;
	/** The organizations a tenant's template is offered to. None: all of them. */
	organizationAllowList?: ID[] | null;
	/** Left out of the template list. */
	document?: IChartTemplateDocument;
}

/** What the check of an uploaded chart finds. */
export enum ChartImportFindingCode {
	FILE_UNREADABLE = 'FILE_UNREADABLE',
	COLUMN_MISSING = 'COLUMN_MISSING',
	PARENT_NOT_FOUND = 'PARENT_NOT_FOUND',
	PARENT_CIRCULAR = 'PARENT_CIRCULAR',
	/** Twice in the file, or already in the chart. */
	CODE_DUPLICATE = 'CODE_DUPLICATE',
	/** Twice under one parent. */
	NAME_DUPLICATE = 'NAME_DUPLICATE',
	/** The branch is not under exactly one class root. */
	CLASS_ROOT_INVALID = 'CLASS_ROOT_INVALID',
	CLASS_DIFFERS_FROM_PARENT = 'CLASS_DIFFERS_FROM_PARENT',
	TYPE_UNKNOWN = 'TYPE_UNKNOWN',
	TYPE_NOT_ALLOWED_FOR_CLASS = 'TYPE_NOT_ALLOWED_FOR_CLASS',
	CATEGORY_UNKNOWN = 'CATEGORY_UNKNOWN',
	/** Replacing the chart would leave a required default role without an account to designate. */
	DESIGNATION_WITHOUT_ACCOUNT = 'DESIGNATION_WITHOUT_ACCOUNT',
	/** No code in an organization that requires one. */
	CODE_MISSING = 'CODE_MISSING',
	CODE_LENGTH_UNUSUAL = 'CODE_LENGTH_UNUSUAL'
}

/** One problem of an uploaded chart. Nothing is imported while a blocking one is left. */
export interface IChartImportFinding {
	code: ChartImportFindingCode;
	severity: AccountingFindingSeverity;
	message: string;
	/** The row of the file, counted from 1 after the header. None: the finding is about the whole file. */
	rowNumber?: number | null;
	column?: string | null;
}

// ------------------------------------------------------------------ fiscal calendar and ledger books

/** How a fiscal year is divided into periods. */
export enum FiscalPeriodPattern {
	MONTHS = 'MONTHS',
	QUARTERS = 'QUARTERS',
	/** Thirteen periods of four weeks. */
	FOUR_WEEKS = 'FOUR_WEEKS',
	/** Quarters of three periods, of the weeks the name gives. */
	WEEKS_4_4_5 = 'WEEKS_4_4_5',
	WEEKS_4_5_4 = 'WEEKS_4_5_4',
	WEEKS_5_4_4 = 'WEEKS_5_4_4',
	/** Boundaries set by hand. */
	CUSTOM = 'CUSTOM'
}

export enum FiscalYearState {
	PLANNED = 'PLANNED',
	/** The only state that accepts posting dates. */
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

export interface IFiscalYear extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** `YYYY-MM-DD`. */
	startDate: string;
	/** `YYYY-MM-DD`. */
	endDate: string;
	/** Of another length than twelve months, which has to be asked for. */
	isIrregular: boolean;
	pattern: FiscalPeriodPattern;
	state: FiscalYearState;
	periods?: IFiscalPeriod[];
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}

export interface IFiscalPeriod extends IBasePerTenantAndOrganizationEntityModel {
	fiscalYearId: ID;
	/** The place of the period in its year, from 1. */
	number: number;
	name: string;
	/** `YYYY-MM-DD`. */
	startDate: string;
	/** `YYYY-MM-DD`. */
	endDate: string;
	/** An extra period on the last day of the year, for closing entries. */
	isAdjustment: boolean;
}

/** A parallel basis of reporting. A journal that names no book is in all of them. */
export interface ILedgerBook extends IBasePerTenantAndOrganizationEntityModel {
	code: string;
	name: string;
	purpose?: string | null;
	/** The one book every organization has, which is never archived. */
	isPrimary: boolean;
}

// ------------------------------------------------------------------ analytic dimensions

/** Where the values of an analytic dimension come from. */
export enum AnalyticDimensionSourceKind {
	/** Values of its own, side by side. */
	OWN_LIST = 'OWN_LIST',
	/** Values of its own, in a tree. */
	OWN_TREE = 'OWN_TREE',
	/** The records of one platform type, for example the projects. */
	RECORD = 'RECORD',
	/** The tags of one tag type. */
	TAG_TYPE = 'TAG_TYPE'
}

/** An axis an organization analyzes its figures by: cost center, project, team, region. */
export interface IAnalyticDimension extends IBasePerTenantAndOrganizationEntityModel {
	code: string;
	name: string;
	sourceKind: AnalyticDimensionSourceKind;
	/** With `RECORD`: the registered record type. */
	sourceType?: string | null;
	/** With `TAG_TYPE`: the tag type. */
	tagTypeId?: ID | null;
	position: number;
	/** The ledger keeps every value of it in balance within each journal. */
	isBalanced: boolean;
	/** Created by the setup, not by a user. */
	isBuiltIn: boolean;
}

/**
 * A member of a dimension. For a dimension on records or tags the value is the record or the tag itself: its id is the
 * value's id, and its name, parent and archive state are read from it.
 */
export interface IAnalyticDimensionValue extends IBasePerTenantAndOrganizationEntityModel {
	dimensionId: ID;
	code?: string | null;
	/** The name to show: the value's own, the record's or the tag's. */
	name: string;
	parentId?: ID | null;
	/** Of a dimension's own values: the ids from the top down to the value, joined by `/`. */
	path?: string | null;
	/** Holds other values and is never put on a line. */
	isGroup: boolean;
	/** `YYYY-MM-DD`. */
	validFrom?: string | null;
	/** `YYYY-MM-DD`. */
	validUntil?: string | null;
}

/** The value a set holds for one dimension. */
export interface IAnalyticDimensionSetValue {
	readonly dimensionId: ID;
	readonly valueId: ID;
}

/**
 * A combination of dimension values, at most one per dimension. Equal combinations are one set and a set never changes,
 * so documents, ledger and budgets refer to it by its id alone.
 */
export interface IAnalyticDimensionSet extends IBasePerTenantAndOrganizationEntityModel {
	/** The SHA-256 of the sorted dimension and value ids. */
	readonly hash: string;
	readonly valueCount: number;
	/** The names of the values as they were when the set was made. */
	readonly label: string;
	readonly values?: ReadonlyArray<IAnalyticDimensionSetValue>;
}

export enum AnalyticDimensionRuleKind {
	/** Whether a line needs a value of the dimension. */
	REQUIREMENT = 'REQUIREMENT',
	/** The only values a line may carry. */
	ALLOW = 'ALLOW',
	/** The values a line may not carry. */
	DENY = 'DENY'
}

export enum AnalyticDimensionRequirement {
	REQUIRED = 'REQUIRED',
	OPTIONAL = 'OPTIONAL',
	NOT_ALLOWED = 'NOT_ALLOWED'
}

/** What the scope of a dimension rule names, from the widest to the narrowest. The narrowest rule wins. */
export enum AnalyticDimensionRuleSpecificity {
	STATEMENT = 1,
	CLASS = 2,
	CATEGORY = 3,
	/** An account group with everything under it. */
	GROUP = 4,
	ACCOUNT = 5
}

/** What a dimension asks of the lines on some accounts, from a date to a date. */
export interface IAnalyticDimensionRule extends IBasePerTenantAndOrganizationEntityModel {
	dimensionId: ID;
	kind: AnalyticDimensionRuleKind;
	/** With the `REQUIREMENT` kind. */
	requirement?: AnalyticDimensionRequirement | null;
	specificity: AnalyticDimensionRuleSpecificity;
	/** The accounts it covers and the values it allows or denies, as rows of the platform's rule table. */
	conditions?: IRule[];
	/** `YYYY-MM-DD`. */
	validFrom?: string | null;
	/** `YYYY-MM-DD`. */
	validUntil?: string | null;
}

/** What a default dimension value is set on. */
export enum AnalyticDimensionDefaultOwner {
	ORGANIZATION = 'ORGANIZATION',
	CONTACT = 'CONTACT',
	VENDOR = 'VENDOR',
	ITEM = 'ITEM',
	PROJECT = 'PROJECT',
	EMPLOYEE = 'EMPLOYEE',
	WAREHOUSE = 'WAREHOUSE'
}

/** The value a line gets for a dimension when nobody entered one and its references give none. */
export interface IAnalyticDimensionDefault extends IBasePerTenantAndOrganizationEntityModel {
	dimensionId: ID;
	ownerType: AnalyticDimensionDefaultOwner;
	/** None for the organization's own default. */
	ownerId?: ID | null;
	valueId: ID;
	/** `YYYY-MM-DD`. */
	validFrom?: string | null;
	/** `YYYY-MM-DD`. */
	validUntil?: string | null;
}

/** Why a dimension refuses a line. */
export enum DimensionViolationReason {
	VALUE_REQUIRED = 'VALUE_REQUIRED',
	/** The account takes no value of the dimension at all. */
	DIMENSION_NOT_ALLOWED = 'DIMENSION_NOT_ALLOWED',
	/** Outside the allow list or on the deny list. */
	VALUE_NOT_ALLOWED = 'VALUE_NOT_ALLOWED',
	VALUE_IS_GROUP = 'VALUE_IS_GROUP',
	VALUE_ARCHIVED = 'VALUE_ARCHIVED',
	/** The date is outside the validity of the value. */
	VALUE_NOT_VALID_ON_DATE = 'VALUE_NOT_VALID_ON_DATE'
}

export interface IDimensionViolation {
	dimensionId: ID;
	reason: DimensionViolationReason;
	/** The rule that refuses. None: the value itself is why. */
	ruleId?: ID | null;
	/** The refused value. None where one is missing. */
	valueId?: ID | null;
	/** The values the line may carry instead, where a list names them. */
	acceptableValueIds?: ID[];
}

/** Whether an account takes a dimension set on a date. Forms ask while a user types and the ledger asks at posting. */
export interface IDimensionValidationResult {
	accountId: ID;
	/** None for a line without dimension values. */
	dimensionSetId?: ID | null;
	/** `YYYY-MM-DD`. */
	date: string;
	isValid: boolean;
	/** Empty when valid. */
	violations: IDimensionViolation[];
}

// ------------------------------------------------------------------ splits and allocations

export enum AnalyticSplitRuleKind {
	/** Fixed percentages, applied when a line is posted. */
	FIXED = 'FIXED',
	/** Shares computed for each period from a driver and proposed as a journal. */
	DRIVER = 'DRIVER'
}

export enum AnalyticSplitRuleState {
	DRAFT = 'DRAFT',
	ACTIVE = 'ACTIVE',
	ENDED = 'ENDED'
}

/** The figures the shares of a driver-based rule are computed from. */
export enum AnalyticAllocationDriver {
	/** The hours tracked per project or team. */
	TRACKED_HOURS = 'TRACKED_HOURS',
	/** The employees per department. */
	HEADCOUNT = 'HEADCOUNT',
	/** The ledger amounts of chosen accounts. */
	LEDGER_AMOUNTS = 'LEDGER_AMOUNTS'
}

export interface IAnalyticAllocationDriverConfig {
	/** With `LEDGER_AMOUNTS`: the accounts whose amounts count. */
	accountIds?: ID[];
}

/** The part of the source value's amount that goes to one target value. */
export interface IAnalyticSplitRuleShare extends IBasePerTenantAndOrganizationEntityModel {
	ruleId?: ID;
	targetValueId: ID;
	/** Out of 100, with up to four decimals. The shares of a fixed rule add up to exactly 100. */
	percent: DecimalString;
}

/** Divides what is posted on one value of a dimension over other values of it. */
export interface IAnalyticSplitRule extends IBasePerTenantAndOrganizationEntityModel {
	dimensionId: ID;
	sourceValueId: ID;
	kind: AnalyticSplitRuleKind;
	/** With the `DRIVER` kind. */
	driver?: AnalyticAllocationDriver | null;
	driverConfig?: IAnalyticAllocationDriverConfig | null;
	state: AnalyticSplitRuleState;
	/** `YYYY-MM-DD`. */
	validFrom: string;
	/** `YYYY-MM-DD`. */
	validUntil?: string | null;
	/** With the `FIXED` kind. */
	shares?: IAnalyticSplitRuleShare[];
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}

export enum AnalyticAllocationProposalState {
	PROPOSED = 'PROPOSED',
	POSTED = 'POSTED',
	/** Computed again since, by a newer proposal of the same period. */
	SUPERSEDED = 'SUPERSEDED'
}

/** What one target value gets, with the figure that says why. */
export interface IAnalyticAllocationEvidence {
	targetValueId: ID;
	/** The driver's figure of the period: hours, people or an amount. */
	figure: DecimalString;
	/** Out of 100. */
	percent: DecimalString;
	amount: DecimalString;
}

/** The journal a driver-based rule proposes for one period, posted only after a user confirmed it. */
export interface IAnalyticAllocationProposal extends IBasePerTenantAndOrganizationEntityModel {
	ruleId: ID;
	fiscalPeriodId: ID;
	state: AnalyticAllocationProposalState;
	evidence: IAnalyticAllocationEvidence[];
	amount: DecimalString;
	/** The ledger journal, once posted. */
	journalId?: ID | null;
}

// ------------------------------------------------------------------ seasonal distributions

/** What the weights of a seasonal distribution were first computed from. */
export enum SeasonalDistributionBasis {
	EVEN = 'EVEN',
	CALENDAR_DAYS = 'CALENDAR_DAYS',
	/** The working days of the organization's holiday calendar. */
	WORKING_DAYS = 'WORKING_DAYS',
	/** The weights of another distribution. */
	COPY = 'COPY',
	/** Last year's amounts of chosen accounts and dimension values. */
	LEDGER_HISTORY = 'LEDGER_HISTORY',
	/** The hours tracked on a project or by a team. */
	TRACKED_HOURS = 'TRACKED_HOURS'
}

export interface ISeasonalDistributionOrigin {
	basis: SeasonalDistributionBasis;
	/** With `COPY`: the distribution that was copied. */
	distributionId?: ID | null;
	/** With a basis taken from history: the year it was read from. */
	fiscalYearId?: ID | null;
	/** With `LEDGER_HISTORY`. */
	accountIds?: ID[];
	/** With `LEDGER_HISTORY`: the dimension values the amounts were read for. */
	dimensionValues?: IAnalyticDimensionSetValue[];
	/** With `TRACKED_HOURS`: the project, or the team, the hours were read for. */
	projectId?: ID | null;
	teamId?: ID | null;
}

export interface ISeasonalDistributionWeight extends IBasePerTenantAndOrganizationEntityModel {
	distributionId?: ID;
	/** The number of the period in its year, from 1. */
	periodNumber: number;
	/** Out of 100, with up to four decimals. */
	percent: DecimalString;
}

/** A named curve that spreads a year's amount over its periods, for budgets and targets. */
export interface ISeasonalDistribution extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	pattern: FiscalPeriodPattern;
	/** An edit makes a new version and keeps the earlier ones for those who use them. */
	version: number;
	/** The version this one replaces. */
	supersedesId?: ID | null;
	/** None: the weights were typed. */
	origin?: ISeasonalDistributionOrigin | null;
	/** One per period of the pattern, together 100 within 0.01. */
	weights?: ISeasonalDistributionWeight[];
}

// ------------------------------------------------------------------ opening balances

export enum OpeningBalanceState {
	DRAFT = 'DRAFT',
	/** Being posted in the background. */
	QUEUED = 'QUEUED',
	POSTED = 'POSTED',
	/** Taken back; a corrected version replaces it. */
	REVERSED = 'REVERSED',
	/** The posting did not go through and nothing of it was kept. */
	FAILED = 'FAILED'
}

/** The two sides of a worksheet in one currency. */
export interface IOpeningBalanceTotal {
	currency: CurrencyCode;
	debit: DecimalString;
	credit: DecimalString;
	/** Debit less credit. */
	difference: DecimalString;
}

/** The balances an organization starts its books with on a date, prepared as a draft and posted as a whole. */
export interface IOpeningBalance extends IBasePerTenantAndOrganizationEntityModel {
	/** `YYYY-MM-DD`; the balances are those at the start of this day. */
	cutOverDate: string;
	/** None: the balances are in every ledger book. */
	ledgerBookId?: ID | null;
	state: OpeningBalanceState;
	/** The operation that posts it. */
	operationId?: ID | null;
	/** The reversed worksheet this one corrects. */
	supersedesId?: ID | null;
	/** The chart account of each account of the uploaded trial balance, by the name it has there. */
	mapping?: Record<string, ID> | null;
	/** One per currency. */
	totals?: IOpeningBalanceTotal[];
	/** The opening journals, once posted. */
	journalIds?: ID[];
	lines?: IOpeningBalanceLine[];
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}

/**
 * One line of an opening balance. On a control account it is an unpaid document, with its party, number and dates:
 * posting opens it in the register of open items.
 */
export interface IOpeningBalanceLine extends IBasePerTenantAndOrganizationEntityModel {
	openingBalanceId?: ID;
	/** The place of the line in the worksheet, from 1. */
	lineNo: number;
	accountId: ID;
	debit: DecimalString;
	credit: DecimalString;
	currency: CurrencyCode;
	/** To the ledger currency. None for a line in it. */
	rate?: DecimalString | null;
	dimensionSetId?: ID | null;
	partyType?: LedgerPartyType | null;
	partyId?: ID | null;
	documentNumber?: string | null;
	/** `YYYY-MM-DD`. */
	documentDate?: string | null;
	/** `YYYY-MM-DD`. */
	dueDate?: string | null;
	/** The open item, once posted. */
	openItemId?: ID | null;
	/** The account of the uploaded trial balance the line came from. */
	sourceAccount?: string | null;
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}
