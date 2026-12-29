import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import {
	BusinessDocumentState,
	DocumentAction,
	IBusinessDocumentEvent,
	IDocumentFinding,
	IDocumentRef
} from './business-document.model';
import { IEquipment } from './equipment.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IOperation } from './operation.model';
import { IRecurrenceRule } from './recurrence.model';

/**
 * Fixed assets: the register of owned and leased assets, their depreciation books and schedules, the documents of
 * an asset's life (movement, capitalization, repair, value adjustment, disposal, lease), its maintenance, insurance,
 * usage and physical audits.
 *
 * The physical item stays the equipment record: a tangible asset has exactly one and reads its name, serial number,
 * image and tags from it. An asset adds what equipment lacks (cost, books, states, place, custodian) and nothing here
 * changes an equipment shape.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings; amounts, rates and quantities as exact decimals.
 */

// ------------------------------------------------------------------ enums

export enum AssetCategoryKind {
	TANGIBLE = 'TANGIBLE',
	INTANGIBLE = 'INTANGIBLE',
	/** A leased asset, carried at the present value of its payments. */
	RIGHT_OF_USE = 'RIGHT_OF_USE'
}

/** What a posting means. A category maps each role to a ledger account per organization; documents name roles only. */
export enum AssetAccountRole {
	ASSET_COST = 'ASSET_COST',
	ACCUMULATED_DEPRECIATION = 'ACCUMULATED_DEPRECIATION',
	DEPRECIATION_EXPENSE = 'DEPRECIATION_EXPENSE',
	WORK_IN_PROGRESS = 'WORK_IN_PROGRESS',
	/** Gain or loss of a sale, and the write-off of a scrap. */
	DISPOSAL_RESULT = 'DISPOSAL_RESULT',
	REVALUATION_RESERVE = 'REVALUATION_RESERVE',
	IMPAIRMENT_LOSS = 'IMPAIRMENT_LOSS',
	REPAIR_EXPENSE = 'REPAIR_EXPENSE'
}

/** The depreciation methods of the platform. A country pack adds its own, so a book stores a plain code. */
export enum AssetDepreciationMethod {
	STRAIGHT_LINE = 'STRAIGHT_LINE',
	/** A factor of the straight-line rate, applied to the net book value. */
	DECLINING_BALANCE = 'DECLINING_BALANCE',
	/** A yearly rate applied to the net book value; the rate or the salvage value is given, the other derived. */
	WRITTEN_DOWN_VALUE = 'WRITTEN_DOWN_VALUE',
	/** The lines are entered by hand and total the depreciable amount. */
	MANUAL = 'MANUAL',
	UNITS_OF_USAGE = 'UNITS_OF_USAGE'
}

/** How many assets one purchase line of a fixed-asset item becomes. */
export enum AssetItemGrouping {
	PER_UNIT = 'PER_UNIT',
	/** One asset that carries the line's quantity. */
	PER_LINE = 'PER_LINE'
}

/** Where an asset stands in the books, independent of where it physically is. */
export enum AssetAccountingState {
	DRAFT = 'DRAFT',
	WORK_IN_PROGRESS = 'WORK_IN_PROGRESS',
	IN_SERVICE = 'IN_SERVICE',
	FULLY_DEPRECIATED = 'FULLY_DEPRECIATED',
	SOLD = 'SOLD',
	SCRAPPED = 'SCRAPPED',
	/** Became part of another asset through a capitalization. */
	CONSUMED = 'CONSUMED',
	CANCELLED = 'CANCELLED'
}

/** What an asset is doing now, independent of its accounting state. */
export enum AssetOperationalState {
	AVAILABLE = 'AVAILABLE',
	IN_CUSTODY = 'IN_CUSTODY',
	/** Lent through the equipment sharing of its equipment record. */
	ON_LOAN = 'ON_LOAN',
	IN_MAINTENANCE = 'IN_MAINTENANCE',
	/** A repair is open. */
	OUT_OF_ORDER = 'OUT_OF_ORDER',
	IN_TRANSIT = 'IN_TRANSIT'
}

export enum AssetOwnership {
	ORGANIZATION = 'ORGANIZATION',
	SUPPLIER = 'SUPPLIER',
	CUSTOMER = 'CUSTOMER'
}

/** Why a schedule was replaced by a new revision. Posted lines stay as posted whatever the reason. */
export enum AssetRevisionReason {
	/** The schedule the asset was confirmed with. */
	INITIAL = 'INITIAL',
	LIFE_CHANGE = 'LIFE_CHANGE',
	METHOD_CHANGE = 'METHOD_CHANGE',
	SALVAGE_CHANGE = 'SALVAGE_CHANGE',
	USAGE_CHANGE = 'USAGE_CHANGE',
	INTENSITY_CHANGE = 'INTENSITY_CHANGE',
	MANUAL_CHANGE = 'MANUAL_CHANGE',
	/** The cost changed after confirmation, for example by a price difference of the supplier bill. */
	COST_CHANGE = 'COST_CHANGE',
	CAPITALIZATION = 'CAPITALIZATION',
	REPAIR = 'REPAIR',
	REVALUATION = 'REVALUATION',
	IMPAIRMENT = 'IMPAIRMENT',
	IMPAIRMENT_REVERSAL = 'IMPAIRMENT_REVERSAL',
	COMPONENT_REPLACEMENT = 'COMPONENT_REPLACEMENT',
	LEASE_CHANGE = 'LEASE_CHANGE',
	SPLIT = 'SPLIT',
	/** The catch-up depreciation to the date of a sale or scrap. */
	DISPOSAL = 'DISPOSAL',
	RESTORE = 'RESTORE',
	/** Undoing the latest revision. */
	UNDO = 'UNDO'
}

export enum AssetScheduleRevisionStatus {
	DRAFT = 'DRAFT',
	/** The one revision of a book whose unposted lines are due. */
	ACTIVE = 'ACTIVE',
	SUPERSEDED = 'SUPERSEDED'
}

/** The status of a depreciation line and of a lease period. */
export enum AssetScheduleLineStatus {
	PLANNED = 'PLANNED',
	POSTED = 'POSTED',
	REVERSED = 'REVERSED',
	SUPERSEDED = 'SUPERSEDED'
}

export enum AssetUsageSource {
	MANUAL = 'MANUAL',
	IMPORT = 'IMPORT',
	/** Approved lending of the asset's equipment. */
	LENDING = 'LENDING',
	/** Hours tracked on a task or project linked to the asset. */
	TRACKED_TIME = 'TRACKED_TIME',
	/** A meter read on a field-service visit. */
	VISIT = 'VISIT',
	VEHICLE_LOG = 'VEHICLE_LOG'
}

/** What a movement line does, told from which of its place and custodian change. */
export enum AssetMovementPurpose {
	RELOCATION = 'RELOCATION',
	HAND_OVER = 'HAND_OVER',
	/** From a custodian back to a location. */
	RETURN = 'RETURN',
	RELOCATION_AND_HAND_OVER = 'RELOCATION_AND_HAND_OVER'
}

export enum AssetCapitalizationLineType {
	/** Issued from stock at its value. */
	STOCK = 'STOCK',
	/** Consumed at its net book value on the date. */
	ASSET = 'ASSET',
	/** A service or expense. */
	SERVICE = 'SERVICE'
}

export enum AssetRepairStatus {
	/** The asset is out of order. */
	OPEN = 'OPEN',
	COMPLETED = 'COMPLETED',
	/** Parts issued and cost expensed or added to the asset. */
	CONFIRMED = 'CONFIRMED',
	CANCELLED = 'CANCELLED'
}

export enum AssetValueAdjustmentKind {
	REVALUATION = 'REVALUATION',
	IMPAIRMENT = 'IMPAIRMENT',
	IMPAIRMENT_REVERSAL = 'IMPAIRMENT_REVERSAL',
	COST_ADJUSTMENT = 'COST_ADJUSTMENT'
}

export enum AssetDisposalKind {
	SALE = 'SALE',
	SCRAP = 'SCRAP'
}

/** Why an asset was scrapped. */
export enum AssetDisposalReason {
	WORN_OUT = 'WORN_OUT',
	LOST = 'LOST',
	STOLEN = 'STOLEN',
	DONATED = 'DONATED',
	DESTROYED = 'DESTROYED'
}

export enum AssetMaintenanceKind {
	PREVENTIVE = 'PREVENTIVE',
	CALIBRATION = 'CALIBRATION',
	INSPECTION = 'INSPECTION'
}

/** The state of a maintenance occurrence, read from the task or field-service visit that holds the work. */
export enum AssetMaintenanceOccurrenceState {
	PLANNED = 'PLANNED',
	OVERDUE = 'OVERDUE',
	COMPLETED = 'COMPLETED',
	CANCELLED = 'CANCELLED'
}

export enum AssetAuditSessionStatus {
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

export enum AssetAuditCondition {
	GOOD = 'GOOD',
	DAMAGED = 'DAMAGED'
}

/** The answer to each scan of a bulk upload; an upload repeated by a phone records nothing twice. */
export enum AssetAuditScanResult {
	RECORDED = 'RECORDED',
	ALREADY_RECORDED = 'ALREADY_RECORDED',
	UNKNOWN_CODE = 'UNKNOWN_CODE'
}

export enum AssetAuditDiscrepancyKind {
	/** Expected in the session's scope and never scanned. */
	MISSING = 'MISSING',
	/** Scanned at another location than its own. */
	MISPLACED = 'MISPLACED',
	/** A scanned code that belongs to no asset. */
	UNKNOWN = 'UNKNOWN',
	DAMAGED = 'DAMAGED'
}

/** How many journals a depreciation run posts. */
export enum AssetJournalGrouping {
	/** One per run, ledger book, category and cost center, with one line per asset. */
	PER_RUN = 'PER_RUN',
	/** One per depreciation line. */
	PER_LINE = 'PER_LINE'
}

/** What a depreciation run does with a line whose date is in a locked period. */
export enum AssetLockedPeriodHandling {
	/** Leaves the line unposted and reports the lock that stopped it. */
	SKIP = 'SKIP',
	/** Posts it on the first open day; the line keeps its own period for the reports. */
	POST_ON_FIRST_OPEN_DAY = 'POST_ON_FIRST_OPEN_DAY'
}

/** The type of each asset document in the business document engine; its events are `document.<type>.*`. */
export enum AssetDocumentType {
	ASSET = 'asset',
	MOVEMENT = 'asset_movement',
	CAPITALIZATION = 'asset_capitalization',
	REPAIR = 'asset_repair',
	VALUE_ADJUSTMENT = 'asset_value_adjustment',
	DISPOSAL = 'asset_disposal',
	LEASE_PERIOD = 'asset_lease_period',
	/** One posting step of a depreciation run, or one line posted by hand. */
	DEPRECIATION = 'asset_depreciation'
}

/** The actions on an asset that change its books without being a document action. */
export enum AssetAction {
	/** Moves the cost of a work-in-progress asset to its asset account and starts depreciation. */
	CAPITALIZE = 'CAPITALIZE',
	SPLIT = 'SPLIT',
	RESTORE = 'RESTORE',
	RECLASSIFY = 'RECLASSIFY',
	REVISE_SCHEDULE = 'REVISE_SCHEDULE'
}

/** The stable codes of the refusals; the message beside a code is translated. */
export enum FixedAssetErrorCode {
	/** A document needs a role that neither the category nor the organization maps to an account. */
	ASSET_ACCOUNT_ROLE_MISSING = 'ASSET_ACCOUNT_ROLE_MISSING',
	ASSET_DATE_BEFORE_LAST_POSTED = 'ASSET_DATE_BEFORE_LAST_POSTED',
	/** A tangible asset without an equipment record. */
	ASSET_EQUIPMENT_REQUIRED = 'ASSET_EQUIPMENT_REQUIRED'
}

// ------------------------------------------------------------------ settings

/** The settings of an organization. They are read only while the feature is on. */
export interface IFixedAssetSettings {
	/** Post the depreciation lines that are due every day, in the organization's time zone. */
	automaticPosting: boolean;
	journalGrouping: AssetJournalGrouping;
	lockedPeriodHandling: AssetLockedPeriodHandling;
	/** Days a new custodian has to acknowledge a hand-over before it goes to their manager. */
	acknowledgementEscalationDays: number;
	/** Days without custodian, lending, usage or movement after which an asset counts as idle. */
	idleDays: number;
}

// ------------------------------------------------------------------ categories and rules

/** A class of assets. Shared by every organization of the tenant, or by the listed ones only. */
export interface IAssetCategory extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the tenant. */
	code: string;
	name: string;
	kind: AssetCategoryKind;
	isDepreciable: boolean;
	/** The cost waits in work in progress until the asset is capitalized. */
	usesWorkInProgress: boolean;
	/** Opens the equipment of a new asset to lending requests. */
	lendableByDefault: boolean;
	/** The organizations that may use it; none means every organization of the tenant. */
	organizationIds?: ID[] | null;
	accounts?: IAssetCategoryAccount[];
	bookRules?: IAssetCategoryBookRule[];
	version: number;
}

/** The ledger account of a role, per organization. A role left out falls back to the organization's defaults. */
export interface IAssetCategoryAccount extends IBasePerTenantAndOrganizationEntityModel {
	categoryId: ID;
	role: AssetAccountRole;
	ledgerAccountId: ID;
}

/** How depreciation is computed, as a category proposes it and a book keeps it. */
export interface IAssetDepreciationRule {
	/** An `AssetDepreciationMethod`, or the code of a method that a country pack adds. */
	method: string;
	periods: number;
	/** The length of a period in months. */
	periodMonths: number;
	/** For a written-down value. */
	rate?: DecimalString | null;
	/** For a declining balance. */
	factor?: DecimalString | null;
	/** Prorates the first and last period by day instead of by month. */
	dailyProration: boolean;
}

/** The rule a category proposes for each new asset in a ledger book; existing assets keep theirs. */
export interface IAssetCategoryBookRule extends IBasePerTenantAndOrganizationEntityModel, IAssetDepreciationRule {
	categoryId: ID;
	/** None for the organization's default ledger book. */
	ledgerBookId?: ID | null;
	/** 0 to 100. */
	salvagePercent: DecimalString;
}

/** How a purchased fixed-asset item becomes assets. */
export interface IAssetItemRule extends IBasePerTenantAndOrganizationEntityModel {
	variantId: ID;
	categoryId: ID;
	grouping: AssetItemGrouping;
	/** The numbering series of the assets; none for the default series of assets. */
	seriesId?: ID | null;
}

// ------------------------------------------------------------------ register

/** One owned or leased thing, or a group of identical ones, with its cost, states, place and custodian. */
export interface IAsset extends IBasePerTenantAndOrganizationEntityModel {
	/** Allocated at confirmation and never reused. */
	number?: string | null;
	/** Of an intangible or right-of-use asset only; a tangible asset shows the name of its equipment. */
	name?: string | null;
	description?: string | null;
	categoryId: ID;
	category?: IAssetCategory;
	kind: AssetCategoryKind;
	/** The composite asset this one is a component of. */
	parentAssetId?: ID | null;
	components?: IAsset[];
	variantId?: ID | null;
	/** Required for a tangible asset, and of one asset only. */
	equipmentId?: ID | null;
	/** Name, serial number, image and tags of a tangible asset. */
	equipment?: IEquipment | null;

	accountingState: AssetAccountingState;
	operationalState: AssetOperationalState;
	locationId?: ID | null;
	/** An employee or a team, never both. */
	custodianEmployeeId?: ID | null;
	custodianTeamId?: ID | null;
	awaitingAcknowledgement: boolean;
	departmentId?: ID | null;
	/** The analytic dimensions the postings carry; a cost center is one of them. */
	dimensionSetId?: ID | null;

	acquisitionDate: string;
	inServiceDate?: string | null;
	plannedInServiceDate?: string | null;

	cost: DecimalString;
	currency: CurrencyCode;
	organizationCurrency: CurrencyCode;
	exchangeRate: DecimalString;
	/** Depreciation is computed from this amount. */
	costInOrganizationCurrency: DecimalString;
	/** Above 1 for a grouped asset. */
	quantity: DecimalString;
	/** Owned before the register was used: its opening values post nothing. */
	isExisting: boolean;
	ownership: AssetOwnership;
	/** The supplier or customer that owns it. */
	ownerPartyType?: string | null;
	ownerPartyId?: ID | null;

	/** The code its label shows and a scan reads; unique in the tenant. */
	labelCode: string;
	maintenanceRequired: boolean;

	/** The purchase document and line it came from. */
	sourceType?: string | null;
	sourceDocumentId?: ID | null;
	sourceLineId?: ID | null;
	splitFromAssetId?: ID | null;
	disposalId?: ID | null;
	books?: IAssetBook[];
	version: number;
}

/** The depreciation of an asset in one ledger book: its rule and its running balances. */
export interface IAssetBook extends IBasePerTenantAndOrganizationEntityModel, IAssetDepreciationRule {
	assetId: ID;
	/** None for the organization's default ledger book. */
	ledgerBookId?: ID | null;
	startDate: string;
	salvageValue: DecimalString;
	/** Depreciation booked before the register was used, and the periods it covers. */
	openingAccumulated: DecimalString;
	openingPeriodsBooked: number;
	/** For units of usage. */
	expectedUsageUnits?: DecimalString | null;
	/** Maintained by the documents and runs. */
	costBasis: DecimalString;
	accumulatedPosted: DecimalString;
	netBookValue: DecimalString;
	activeRevisionId?: ID | null;
	lastPostedPeriodEnd?: string | null;
}

/** One version of a book's schedule. Exactly one is active; earlier ones stay readable. */
export interface IAssetScheduleRevision extends IBasePerTenantAndOrganizationEntityModel {
	assetBookId: ID;
	/** Counts from 1 in the book. */
	revisionNo: number;
	reason: AssetRevisionReason;
	/** The document that caused it. */
	sourceType?: string | null;
	sourceId?: ID | null;
	note?: string | null;
	status: AssetScheduleRevisionStatus;
	activatedAt?: Date | null;
	authorId?: ID | null;
	lines?: IAssetDepreciationLine[];
}

/** The amounts of one period of a schedule. */
export interface IAssetScheduleLine {
	/** Counts from 1 in the revision. */
	sequence: number;
	periodStart: string;
	periodEnd: string;
	amount: DecimalString;
	accumulatedAfter: DecimalString;
	netBookValueAfter: DecimalString;
}

/** The depreciation of one period of a book, planned or posted. */
export interface IAssetDepreciationLine extends IBasePerTenantAndOrganizationEntityModel, IAssetScheduleLine {
	assetBookId: ID;
	revisionId: ID;
	intensityFactorId?: ID | null;
	usageUnits?: DecimalString | null;
	/** The usage reading is missing and was estimated from the average. */
	isEstimated: boolean;
	status: AssetScheduleLineStatus;
	postedOn?: string | null;
	journalId?: ID | null;
	/** The depreciation run that posted it. */
	operationId?: ID | null;
	/** Raised when a reversal makes the line unposted again; with the line id it is the key of its posting. */
	postingGeneration: number;
	failureReason?: string | null;
}

/** A named multiplier that weights the depreciation of a period; the total of the schedule stays the same. */
export interface IAssetIntensityFactor extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	multiplier: DecimalString;
	isDefault: boolean;
}

export interface IAssetUsageReading extends IBasePerTenantAndOrganizationEntityModel {
	assetId: ID;
	readingDate: string;
	units: DecimalString;
	source: AssetUsageSource;
	/** Names the record it was derived from, so the same usage is never counted twice. */
	sourceRef: string;
}

/** The balances of a book at the end of a period, which the reports read. */
export interface IAssetBalanceSnapshot extends IBasePerTenantAndOrganizationEntityModel {
	assetBookId: ID;
	periodEnd: string;
	cost: DecimalString;
	accumulated: DecimalString;
	netBookValue: DecimalString;
}

/**
 * A place in the tree where assets are kept. It is a warehouse, an address of the address book, or neither: then it
 * takes the place of its parent.
 */
export interface IAssetLocation extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the organization. */
	code: string;
	name: string;
	parentId?: ID | null;
	/** The ids from the root to this location. */
	path: string;
	holdsOnlySubLocations: boolean;
	area?: DecimalString | null;
	areaUnitId?: ID | null;
	warehouseId?: ID | null;
	addressId?: ID | null;
}

// ------------------------------------------------------------------ documents

/** The states an asset document goes through, in the vocabulary of the business document engine. */
export type AssetDocumentStatus =
	BusinessDocumentState.DRAFT | BusinessDocumentState.CONFIRMED | BusinessDocumentState.CANCELLED;

/** The fields every asset document has. */
export interface IAssetDocument extends IBasePerTenantAndOrganizationEntityModel {
	/** Allocated at confirmation. */
	number?: string | null;
	version: number;
}

export interface IAssetMovement extends IAssetDocument {
	movedOn: Date;
	status: AssetDocumentStatus;
	note?: string | null;
	lines?: IAssetMovementLine[];
}

/** One asset of a movement: where and with whom it was, and where and with whom it goes. */
export interface IAssetMovementLine extends IBasePerTenantAndOrganizationEntityModel {
	movementId: ID;
	assetId: ID;
	/** Told from the places and custodians below, never entered. */
	purpose?: AssetMovementPurpose;
	fromLocationId?: ID | null;
	toLocationId?: ID | null;
	fromCustodianEmployeeId?: ID | null;
	fromCustodianTeamId?: ID | null;
	toCustodianEmployeeId?: ID | null;
	toCustodianTeamId?: ID | null;
	acknowledgedAt?: Date | null;
	acknowledgedById?: ID | null;
	conditionNote?: string | null;
	conditionImageId?: ID | null;
}

/** Builds or enlarges a target asset from stock, other assets, and services or expenses. */
export interface IAssetCapitalization extends IAssetDocument {
	targetAssetId: ID;
	capitalizedOn: string;
	status: AssetDocumentStatus;
	total: DecimalString;
	/** A source value changed after confirmation; the document offers a recalculation. */
	costChanged: boolean;
	lines?: IAssetCapitalizationLine[];
}

export interface IAssetCapitalizationLine extends IBasePerTenantAndOrganizationEntityModel {
	capitalizationId: ID;
	lineType: AssetCapitalizationLineType;
	/** Of a stock line. */
	variantId?: ID | null;
	stockLocationId?: ID | null;
	quantity?: DecimalString | null;
	lotOrSerialRef?: string | null;
	/** Of an asset line. */
	consumedAssetId?: ID | null;
	/** Of a service line. */
	expenseAccountId?: ID | null;
	billLineId?: ID | null;
	amount: DecimalString;
}

export interface IAssetRepair extends IAssetDocument {
	assetId: ID;
	failedOn: Date;
	completedOn?: Date | null;
	/** Computed from the two dates, and editable. */
	downtimeHours?: DecimalString | null;
	description?: string | null;
	actionsTaken?: string | null;
	status: AssetRepairStatus;
	/** Adds the cost to the asset instead of expensing it. */
	addToAssetValue: boolean;
	/** Periods the repair adds to the asset's life. */
	extraPeriods: number;
	totalCost: DecimalString;
	parts?: IAssetRepairPart[];
	billLines?: IAssetRepairBillLine[];
}

/** A part taken from stock for a repair. */
export interface IAssetRepairPart extends IBasePerTenantAndOrganizationEntityModel {
	repairId: ID;
	variantId: ID;
	stockLocationId: ID;
	quantity: DecimalString;
	value: DecimalString;
}

/** The share of a supplier bill line that belongs to a repair. */
export interface IAssetRepairBillLine extends IBasePerTenantAndOrganizationEntityModel {
	repairId: ID;
	billLineId: ID;
	amount: DecimalString;
}

export interface IAssetValueAdjustment extends IAssetDocument {
	assetId: ID;
	assetBookId: ID;
	kind: AssetValueAdjustmentKind;
	effectiveOn: string;
	valueBefore: DecimalString;
	valueAfter: DecimalString;
	difference: DecimalString;
	/** Of an impairment. */
	recoverableAmount?: DecimalString | null;
	/** Of a reversal: the value the asset would have had without the impairment. */
	reversalCap?: DecimalString | null;
	/** The indicators and files that support an impairment. */
	evidence?: JsonData | null;
	approvalRequestId?: ID | null;
	status: AssetDocumentStatus;
}

/** A sale or scrap of an asset, and its restoration. */
export interface IAssetDisposal extends IAssetDocument {
	assetId: ID;
	kind: AssetDisposalKind;
	/** Of a scrap. */
	reason?: AssetDisposalReason | null;
	disposedOn: string;
	quantity: DecimalString;
	/** The customer invoice of a sale. */
	invoiceId?: ID | null;
	invoiceItemId?: ID | null;
	proceeds: DecimalString;
	netBookValue: DecimalString;
	/** The gain, or the loss when negative. */
	result: DecimalString;
	status: AssetDocumentStatus;
	restoredOn?: string | null;
}

/** The lease behind a right-of-use asset, with its liability schedule. */
export interface IAssetLease extends IBasePerTenantAndOrganizationEntityModel {
	assetId: ID;
	vendorId: ID;
	startOn: string;
	endOn: string;
	paymentAmount: DecimalString;
	paymentEveryMonths: number;
	/** Percent per year. */
	discountRate: DecimalString;
	initialCosts: DecimalString;
	/** Short-term or low-value: the payments are expensed and no liability is kept. */
	exempt: boolean;
	/** The present value of the payments at the start. */
	initialLiability: DecimalString;
	status: AssetDocumentStatus;
	periods?: IAssetLeasePeriod[];
	version: number;
}

export interface IAssetLeasePeriod extends IBasePerTenantAndOrganizationEntityModel {
	leaseId: ID;
	/** Counts from 1 in the lease. */
	sequence: number;
	dueOn: string;
	payment: DecimalString;
	interest: DecimalString;
	repayment: DecimalString;
	liabilityAfter: DecimalString;
	status: AssetScheduleLineStatus;
	journalId?: ID | null;
}

// ------------------------------------------------------------------ maintenance and insurance

export interface IAssetMaintenancePlan extends IBasePerTenantAndOrganizationEntityModel {
	assetId: ID;
	teamId: ID;
	/** The project its tasks are created in. */
	projectId?: ID | null;
	tasks?: IAssetMaintenanceTask[];
	version: number;
}

/** A recurring piece of upkeep: every so often, or every so many units of usage. */
export interface IAssetMaintenanceTask extends IBasePerTenantAndOrganizationEntityModel {
	planId: ID;
	name: string;
	kind: AssetMaintenanceKind;
	recurrence?: IRecurrenceRule | null;
	everyUsageUnits?: DecimalString | null;
	/** A member of the plan's team. */
	assigneeEmployeeId?: ID | null;
	startOn: string;
	endOn?: string | null;
	certificateRequired: boolean;
	/** The asset is in maintenance while an occurrence is due. */
	takesOutOfService: boolean;
	/** Done by an outside team, as a field-service visit when field service is available. */
	external: boolean;
}

/** One due date of a maintenance task. The work itself is a platform task or a field-service visit. */
export interface IAssetMaintenanceOccurrence extends IBasePerTenantAndOrganizationEntityModel {
	maintenanceTaskId: ID;
	dueOn: string;
	taskId?: ID | null;
	visitId?: ID | null;
	/** Read from the task or visit, never stored. */
	state?: AssetMaintenanceOccurrenceState;
	certificateFileId?: ID | null;
	cost?: DecimalString | null;
}

export interface IAssetInsurancePolicy extends IBasePerTenantAndOrganizationEntityModel {
	assetId: ID;
	insurerVendorId?: ID | null;
	insurerName: string;
	policyNumber: string;
	insuredValue: DecimalString;
	currency: CurrencyCode;
	startOn: string;
	endOn: string;
}

// ------------------------------------------------------------------ audits

/** Which assets a session expects to find; a part left out does not narrow it. */
export interface IAssetAuditScope {
	/** With every location below them. */
	locationIds?: ID[];
	categoryIds?: ID[];
	custodianEmployeeIds?: ID[];
	custodianTeamIds?: ID[];
}

export interface IAssetAuditDiscrepancy {
	kind: AssetAuditDiscrepancyKind;
	/** None for an unknown code. */
	assetId?: ID | null;
	/** None for a missing asset. */
	scanId?: ID | null;
	scannedCode?: string | null;
	expectedLocationId?: ID | null;
	foundLocationId?: ID | null;
}

/** The report a closed session keeps. */
export interface IAssetAuditSummary {
	expectedCount: number;
	foundCount: number;
	discrepancies: IAssetAuditDiscrepancy[];
}

/** A physical count of assets: scans from one or more phones, with or without signal. */
export interface IAssetAuditSession extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	scope: IAssetAuditScope;
	status: AssetAuditSessionStatus;
	expectedCount: number;
	closedAt?: Date | null;
	summary?: IAssetAuditSummary | null;
	version: number;
}

/** A scan as a phone sends it. */
export interface IAssetAuditScanInput {
	/** Made on the phone, so a repeated upload is recognized. */
	clientScanId: string;
	scannedCode: string;
	scannedAt: Date;
	condition: AssetAuditCondition;
	imageId?: ID | null;
	/** Sent only with the auditor's consent. */
	latitude?: number | null;
	longitude?: number | null;
	locationId?: ID | null;
}

export interface IAssetAuditScan extends IBasePerTenantAndOrganizationEntityModel, IAssetAuditScanInput {
	sessionId: ID;
	/** None for a code that belongs to no asset. */
	assetId?: ID | null;
	auditorId: ID;
}

/** The answer to one row of a bulk upload. */
export interface IAssetAuditScanOutcome {
	clientScanId: string;
	result: AssetAuditScanResult;
	assetId?: ID | null;
}

// ------------------------------------------------------------------ effects preview

/** What an engine of another feature answers. Without an answer the preview is shown without that part. */
export interface IAssetPreviewPart<T> {
	isAvailable: boolean;
	entries: T[];
}

/** One line of a previewed journal; it has a debit or a credit, the other is `0`. */
export interface IAssetPreviewJournalLine {
	/** None for the other side of the entry, for example the supplier. */
	role?: AssetAccountRole | null;
	accountId?: ID | null;
	accountLabel?: string | null;
	debit: DecimalString;
	credit: DecimalString;
	dimensionSetId?: ID | null;
}

export interface IAssetPreviewJournal {
	/** None for the organization's default ledger book. */
	ledgerBookId?: ID | null;
	postingDate: string;
	currency: CurrencyCode;
	lines: IAssetPreviewJournalLine[];
}

/** A quantity taken from stock when negative, given back when positive. */
export interface IAssetPreviewStockEffect {
	variantId: ID;
	stockLocationId: ID;
	quantity: DecimalString;
	availableQuantity?: DecimalString | null;
	value?: DecimalString | null;
}

/** The schedule of a book after the action, beside the one it replaces. */
export interface IAssetPreviewSchedule {
	assetId: ID;
	ledgerBookId?: ID | null;
	depreciableAmount: DecimalString;
	before: IAssetScheduleLine[];
	after: IAssetScheduleLine[];
}

/**
 * What confirming, cancelling or changing an asset document would do. A preview writes nothing. A blocking finding
 * refuses the action.
 */
export interface IAssetEffectsPreview {
	ref: IDocumentRef;
	action: DocumentAction | AssetAction;
	/** One journal per ledger book. */
	ledger: IAssetPreviewPart<IAssetPreviewJournal>;
	stock: IAssetPreviewPart<IAssetPreviewStockEffect>;
	/** The plugin computes schedules itself, with or without accounting. */
	schedules: IAssetPreviewSchedule[];
	findings: IDocumentFinding[];
	/** Required for an agent's confirmation of the same action. */
	previewToken?: string;
}

// ------------------------------------------------------------------ depreciation runs

/** The type of the core operation a depreciation run is; one runs per organization and ledger book at a time. */
export const ASSET_DEPRECIATION_RUN_OPERATION_TYPE = 'ASSET_DEPRECIATION_RUN';

/** Which due lines a run posts; a list left out does not narrow it. */
export interface IAssetDepreciationRunInput {
	organizationIds?: ID[];
	ledgerBookIds?: ID[];
	categoryIds?: ID[];
	/** Lines whose period ends on or before this day. */
	upTo: string;
	/** Answers what would be posted and posts nothing. */
	preview?: boolean;
}

/** The lines of one organization, ledger book and category. */
export interface IAssetDepreciationRunTotal {
	organizationId: ID;
	ledgerBookId?: ID | null;
	categoryId: ID;
	lineCount: number;
	amount: DecimalString;
	currency: CurrencyCode;
}

/** A line the run left unposted, with the reason. */
export interface IAssetDepreciationRunFailure {
	lineId: ID;
	assetId: ID;
	/** A `FixedAssetErrorCode`, or the code of the engine that refused it. */
	code: string;
	message: string;
	/** The role without an account. */
	role?: AssetAccountRole | null;
}

/** A line in a locked period. */
export interface IAssetDepreciationRunSkippedLine {
	lineId: ID;
	assetId: ID;
	/** What stopped it, in the words of the ledger. */
	lock: string;
	/** The first open day, when the organization posts on it. */
	postsOn?: string | null;
}

export interface IAssetDepreciationRunPreview {
	upTo: string;
	totals: IAssetDepreciationRunTotal[];
	skipped: IAssetDepreciationRunSkippedLine[];
	failures: IAssetDepreciationRunFailure[];
}

/** The outcome a finished run keeps on its operation. */
export interface IAssetDepreciationRunResult {
	postedCount: number;
	skippedCount: number;
	failedCount: number;
	totals: IAssetDepreciationRunTotal[];
}

/** A run is a core operation: its history, progress and failures are read through the operation routes. */
export interface IAssetDepreciationRun extends IOperation {
	type: typeof ASSET_DEPRECIATION_RUN_OPERATION_TYPE;
	input: IAssetDepreciationRunInput;
	result?: IAssetDepreciationRunResult;
}

// ------------------------------------------------------------------ events

/** The depreciation line behind an amount. Its id and generation are the key of the posting. */
export interface IAssetPostingLineKey {
	lineId: ID;
	postingGeneration: number;
	periodStart: string;
	periodEnd: string;
}

/**
 * An amount of a document by account role, debit when positive and credit when negative. The side outside these roles
 * (supplier, stock, bank) belongs to the posting rule.
 */
export interface IAssetPostingAmount {
	assetId: ID;
	categoryId: ID;
	/** None for the organization's default ledger book. */
	ledgerBookId?: ID | null;
	dimensionSetId?: ID | null;
	role: AssetAccountRole;
	amount: DecimalString;
	/** Of a depreciation. */
	line?: IAssetPostingLineKey;
}

/** The facts the posting rules read from an asset document. It names roles, never accounts. */
export interface IAssetPostingFacts {
	currency: CurrencyCode;
	/** How a depreciation is grouped into journals. */
	grouping?: AssetJournalGrouping;
	amounts: IAssetPostingAmount[];
}

/** The payload of `document.<type>.confirmed` and `.cancelled` of the asset documents. */
export interface IAssetDocumentEvent extends IBusinessDocumentEvent {
	/** None for a movement, which posts nothing. */
	posting?: IAssetPostingFacts;
}

/** The events fixed assets append to the event outbox. */
export const FIXED_ASSET_EVENT_NAMES = {
	ASSET_CONFIRMED: 'document.asset.confirmed',
	ASSET_CANCELLED: 'document.asset.cancelled',
	MOVEMENT_CONFIRMED: 'document.asset_movement.confirmed',
	MOVEMENT_CANCELLED: 'document.asset_movement.cancelled',
	CAPITALIZATION_CONFIRMED: 'document.asset_capitalization.confirmed',
	CAPITALIZATION_CANCELLED: 'document.asset_capitalization.cancelled',
	REPAIR_CONFIRMED: 'document.asset_repair.confirmed',
	REPAIR_CANCELLED: 'document.asset_repair.cancelled',
	VALUE_ADJUSTMENT_CONFIRMED: 'document.asset_value_adjustment.confirmed',
	VALUE_ADJUSTMENT_CANCELLED: 'document.asset_value_adjustment.cancelled',
	DISPOSAL_CONFIRMED: 'document.asset_disposal.confirmed',
	DISPOSAL_CANCELLED: 'document.asset_disposal.cancelled',
	LEASE_PERIOD_CONFIRMED: 'document.asset_lease_period.confirmed',
	LEASE_PERIOD_CANCELLED: 'document.asset_lease_period.cancelled',
	/** A posting step of a run, or a single line, was committed. */
	DEPRECIATION_CONFIRMED: 'document.asset_depreciation.confirmed',
	CUSTODY_ACKNOWLEDGED: 'fixed_assets.asset.custody_acknowledged',
	MAINTENANCE_DUE: 'fixed_assets.asset.maintenance_due',
	INSURANCE_EXPIRING: 'fixed_assets.asset.insurance_expiring',
	FULLY_DEPRECIATED: 'fixed_assets.asset.fully_depreciated',
	SCHEDULE_REVISED: 'fixed_assets.asset.schedule_revised',
	AUDIT_SCAN_RECORDED: 'fixed_assets.audit.scan_recorded',
	AUDIT_CLOSED: 'fixed_assets.audit.closed'
} as const;

export type FixedAssetEventName = (typeof FIXED_ASSET_EVENT_NAMES)[keyof typeof FIXED_ASSET_EVENT_NAMES];

/** The condition note and photo stay on the movement line: they are not sent to subscribers. */
export interface IAssetCustodyAcknowledgedEvent {
	assetId: ID;
	movementId: ID;
	movementLineId: ID;
	employeeId: ID;
	acknowledgedAt: string;
}

export interface IAssetMaintenanceDueEvent {
	assetId: ID;
	maintenanceTaskId: ID;
	occurrenceId: ID;
	dueOn: string;
	taskId: ID | null;
	visitId: ID | null;
}

export interface IAssetInsuranceExpiringEvent {
	assetId: ID;
	policyId: ID;
	endOn: string;
}

export interface IAssetFullyDepreciatedEvent {
	assetId: ID;
	assetBookId: ID;
	ledgerBookId: ID | null;
	periodEnd: string;
}

export interface IAssetScheduleRevisedEvent {
	assetId: ID;
	assetBookId: ID;
	revisionId: ID;
	revisionNo: number;
	reason: AssetRevisionReason;
}

/** The progress of a session after scans were merged; it names no auditor and no position. */
export interface IAssetAuditScanRecordedEvent {
	sessionId: ID;
	recordedCount: number;
	foundCount: number;
	expectedCount: number;
}

export interface IAssetAuditClosedEvent {
	sessionId: ID;
	expectedCount: number;
	foundCount: number;
	discrepancyCount: number;
}

/** The payload of each event that is not a document event. */
export interface IFixedAssetOwnEventPayloads {
	'fixed_assets.asset.custody_acknowledged': IAssetCustodyAcknowledgedEvent;
	'fixed_assets.asset.maintenance_due': IAssetMaintenanceDueEvent;
	'fixed_assets.asset.insurance_expiring': IAssetInsuranceExpiringEvent;
	'fixed_assets.asset.fully_depreciated': IAssetFullyDepreciatedEvent;
	'fixed_assets.asset.schedule_revised': IAssetScheduleRevisedEvent;
	'fixed_assets.audit.scan_recorded': IAssetAuditScanRecordedEvent;
	'fixed_assets.audit.closed': IAssetAuditClosedEvent;
}

/** The payload of each event. */
export type IFixedAssetEventPayloads = {
	[Name in FixedAssetEventName]: Name extends `document.${string}`
		? IAssetDocumentEvent
		: Name extends keyof IFixedAssetOwnEventPayloads
			? IFixedAssetOwnEventPayloads[Name]
			: never;
};
