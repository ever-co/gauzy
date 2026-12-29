import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';

/**
 * Manufacturing structures: what one item variant is made of (its bill of materials), the operations and routings that
 * make it, what it costs, where each item is used, and the designs and change requests that lead to new versions.
 *
 * A structure moves no stock and posts nothing: its cost figures are computed from values other areas own. Quantities
 * and amounts are exact decimals with six fractional digits, rates and ratios with ten. Dates without a time are ISO
 * dates (`2026-03-31`). Without the permission to see costs, every rate, amount and cost below is left out of an answer.
 */

/*
|--------------------------------------------------------------------------
| Enums
|--------------------------------------------------------------------------
*/

export enum BillOfMaterialsStatus {
	/** The only state a structure is edited in. */
	DRAFT = 'DRAFT',
	/** Used by work orders and plans on its effective dates; it changes only through a new version. */
	RELEASED = 'RELEASED',
	/** Kept for the records made from it, and offered to nothing new. */
	RETIRED = 'RETIRED'
}

/** Where the rate of a component comes from. */
export enum StructureRateBasis {
	/** The valuation rate, or the variant's cost price while stock valuation is off. */
	VALUATION = 'VALUATION',
	/** The unit cost of the item's latest goods receipt. */
	LAST_PURCHASE = 'LAST_PURCHASE',
	/** A buying price list. */
	PRICE_LIST = 'PRICE_LIST'
}

/** What one rate of a structure was really read from. */
export enum StructureRateSource {
	VALUATION = 'VALUATION',
	/** The variant's cost price, read where stock valuation has no rate. */
	COST_PRICE = 'COST_PRICE',
	LAST_PURCHASE = 'LAST_PURCHASE',
	PRICE_LIST = 'PRICE_LIST',
	/** The unit cost of the component's own structure. */
	SUB_STRUCTURE = 'SUB_STRUCTURE'
}

/** When the materials of a work order are issued. */
export enum StructureIssueMode {
	/** All of them for the whole work order. */
	WORK_ORDER = 'WORK_ORDER',
	/** Per operation card. */
	OPERATION = 'OPERATION'
}

/** What a completed work order consumes. */
export enum StructureConsumptionBasis {
	/** The quantities of the structure. */
	STRUCTURE = 'STRUCTURE',
	/** What was issued. */
	ISSUED = 'ISSUED'
}

/** Where an operation takes its materials from. */
export enum StructureMaterialSource {
	ISSUED_TO_ORDER = 'ISSUED_TO_ORDER',
	ISSUED_PER_CARD = 'ISSUED_PER_CARD',
	/** Consumed at the source location when the operation completes. */
	CONSUME_AT_SOURCE = 'CONSUME_AT_SOURCE',
	/** Taken from work in progress when the operation completes. */
	BACKFLUSH_FROM_WIP = 'BACKFLUSH_FROM_WIP'
}

/** What the run minutes of an operation are stated for. */
export enum StructureRunBasis {
	UNIT = 'UNIT',
	/** A batch of the operation's batch size. */
	BATCH = 'BATCH'
}

/** How a line of a template finds the component variant for the variant being made. */
export enum StructureLineRuleMode {
	/** The component variant has the attribute's value of the variant made. */
	SAME_VALUE = 'SAME_VALUE',
	/** The line maps each value of the variant made to a value of the component. */
	VALUE_MAP = 'VALUE_MAP'
}

/** What a structure yields beside its item. */
export enum StructureOutputKind {
	CO_PRODUCT = 'CO_PRODUCT',
	BY_PRODUCT = 'BY_PRODUCT',
	SCRAP = 'SCRAP',
	EXTRA = 'EXTRA'
}

/** How a secondary output is valued. */
export enum StructureOutputValuation {
	ITEM_RATE = 'ITEM_RATE',
	STATED = 'STATED',
	/** A percent of the component cost. */
	COMPONENT_SHARE = 'COMPONENT_SHARE'
}

export enum StructureChangeRequestStatus {
	DRAFT = 'DRAFT',
	SUBMITTED = 'SUBMITTED',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	/** Its versions are released. */
	RELEASED = 'RELEASED',
	CANCELLED = 'CANCELLED'
}

/** What a change request does to one structure when it is released. */
export enum StructureChangeAction {
	RELEASE = 'RELEASE',
	REPLACE = 'REPLACE',
	RETIRE = 'RETIRE'
}

export enum ProductDesignStatus {
	DRAFT = 'DRAFT',
	/** Locked, and ready to build structures from. */
	CONFIRMED = 'CONFIRMED',
	BUILDING = 'BUILDING',
	BUILT = 'BUILT',
	FAILED = 'FAILED',
	/** A newer revision took its place. */
	REPLACED = 'REPLACED',
	CANCELLED = 'CANCELLED'
}

/** The files a part tree is imported from. */
export enum ProductDesignFileFormat {
	/** A parts list in delimited text. */
	DELIMITED = 'DELIMITED',
	/** A parts list in a spreadsheet. */
	SPREADSHEET = 'SPREADSHEET',
	STEP = 'STEP',
	GLTF = 'GLTF'
}

export enum ProductDesignNodeKind {
	ASSEMBLY = 'ASSEMBLY',
	PART = 'PART'
}

/** What a build did with one node of a design. */
export enum ProductDesignNodeOutcome {
	/** The item was missing and was created. */
	CREATED = 'CREATED',
	/** An existing item was used. */
	LINKED = 'LINKED',
	FAILED = 'FAILED'
}

/** Where one rule of the checklist stands for the structure being edited. */
export enum StructureRuleState {
	PASSED = 'PASSED',
	/** Saved all the same, for example a second line for one item. */
	WARNING = 'WARNING',
	/** Refused on save or on release. */
	FAILED = 'FAILED'
}

/** A repair the checklist offers. */
export enum StructureRuleFix {
	MERGE_DUPLICATES = 'MERGE_DUPLICATES',
	ADD_BALANCE_LINE = 'ADD_BALANCE_LINE',
	PICK_ROUTING = 'PICK_ROUTING'
}

/** The code a refused structure or design write names. */
export enum StructureRefusalCode {
	STRUCTURE_CYCLE = 'STRUCTURE_CYCLE',
	STRUCTURE_COMPONENT_REFUSED = 'STRUCTURE_COMPONENT_REFUSED',
	STRUCTURE_PERCENT_TOTAL = 'STRUCTURE_PERCENT_TOTAL',
	STRUCTURE_SECONDARY_COST = 'STRUCTURE_SECONDARY_COST',
	STRUCTURE_RELEASED_READ_ONLY = 'STRUCTURE_RELEASED_READ_ONLY',
	STRUCTURE_IN_USE = 'STRUCTURE_IN_USE',
	STRUCTURE_EFFECTIVE_OVERLAP = 'STRUCTURE_EFFECTIVE_OVERLAP',
	STRUCTURE_TEMPLATE_NOT_USABLE = 'STRUCTURE_TEMPLATE_NOT_USABLE',
	STRUCTURE_ITEM_IS_KIT = 'STRUCTURE_ITEM_IS_KIT',
	DESIGN_LOCKED = 'DESIGN_LOCKED',
	DESIGN_REPLACED = 'DESIGN_REPLACED'
}

export enum StructureComparisonChange {
	ADDED = 'ADDED',
	REMOVED = 'REMOVED',
	CHANGED = 'CHANGED'
}

/** The part of a structure a compared row belongs to. */
export enum StructureComparisonSection {
	COMPONENT = 'COMPONENT',
	SUBSTITUTE = 'SUBSTITUTE',
	OPERATION = 'OPERATION',
	OUTPUT = 'OUTPUT',
	COST = 'COST'
}

/** How a structure, a bundle or a service uses an item. */
export enum StructureUseKind {
	COMPONENT = 'COMPONENT',
	/** The item the structure makes. */
	YIELDED = 'YIELDED',
	SECONDARY_OUTPUT = 'SECONDARY_OUTPUT',
	SUBSTITUTE = 'SUBSTITUTE',
	BUNDLE = 'BUNDLE',
	KIT = 'KIT',
	SUBCONTRACT_SERVICE = 'SUBCONTRACT_SERVICE',
	/** The item with variants of a template structure. */
	TEMPLATE = 'TEMPLATE',
	VARIANT = 'VARIANT'
}

/** An open record that uses a version about to be replaced. */
export enum StructureImpactKind {
	WORK_ORDER = 'WORK_ORDER',
	PRODUCTION_PLAN = 'PRODUCTION_PLAN',
	SUBCONTRACT_SERVICE = 'SUBCONTRACT_SERVICE',
	SALES_LINE = 'SALES_LINE'
}

/** The core operation types manufacturing structures run in the background. */
export enum ManufacturingStructureOperationType {
	/** Aggregate: the organization, so one refresh runs at a time. */
	MANUFACTURING_COST_REFRESH = 'MANUFACTURING_COST_REFRESH',
	/** Aggregate: the structure being replaced. */
	MANUFACTURING_STRUCTURE_REPLACE = 'MANUFACTURING_STRUCTURE_REPLACE',
	/** Aggregate: the design. */
	MANUFACTURING_DESIGN_BUILD = 'MANUFACTURING_DESIGN_BUILD'
}

/*
|--------------------------------------------------------------------------
| Operations and routings
|--------------------------------------------------------------------------
*/

/** One timed step of an operation. */
export interface IManufacturingOperationStep extends IBasePerTenantAndOrganizationEntityModel {
	operationId: ID;
	name: string;
	minutes: DecimalString;
	position: number;
}

/** A reusable named operation, with where it is usually done and how. */
export interface IManufacturingOperation extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the organization among operations that are not deleted. */
	code: string;
	name: string;
	defaultWorkCentreId?: ID | null;
	defaultWorkCentreGroupId?: ID | null;
	description?: string | null;
	/** Sanitized HTML. */
	instructions?: string | null;
	instructionFileIds?: ID[] | null;
	/** Rework, planned only when something has to be put right. */
	isCorrective: boolean;
	inspectionTemplateId?: ID | null;
	/** How many units one operation card covers; none keeps the work order on one card. */
	cardBatchSize?: DecimalString | null;
	/** The minutes of its steps together. */
	totalMinutes: DecimalString;
	steps?: IManufacturingOperationStep[];
}

/** The times of an operation on a routing or a structure. */
export interface IStructureOperationTiming {
	setupMinutes: DecimalString;
	runMinutes: DecimalString;
	runBasis: StructureRunBasis;
	/** The units of one batch, read when the run minutes are stated per batch. */
	batchSize: DecimalString;
	/** Takes the same time whatever the quantity. */
	isFixedTime: boolean;
}

export interface IRoutingOperation extends IBasePerTenantAndOrganizationEntityModel, IStructureOperationTiming {
	routingId: ID;
	operationId: ID;
	operation?: IManufacturingOperation;
	/** From 1, with no number skipped; operations that share a number run in parallel. */
	sequence: number;
	workCentreId?: ID | null;
	workCentreGroupId?: ID | null;
	position: number;
}

/** A reusable ordered list of operations; one that is not active cannot be chosen. */
export interface IRouting extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the organization among routings that are not deleted. */
	code: string;
	name: string;
	description?: string | null;
	/** Raised by every write; a writer states the one it read. */
	lockVersion: number;
	operations?: IRoutingOperation[];
}

/*
|--------------------------------------------------------------------------
| Bills of materials
|--------------------------------------------------------------------------
*/

/** What the figures of a structure were computed from, kept beside them. */
export interface IStructureCostFacts {
	basis: StructureRateBasis;
	/** The date the rates and prices were read for. */
	costingDate: string;
	priceListId?: ID | null;
	priceListCurrency?: CurrencyCode | null;
}

/** The cost figures of a structure; each is empty until it is costed for the first time. */
export interface IStructureCostFigures {
	componentCost?: DecimalString | null;
	operatingCost?: DecimalString | null;
	/** What its secondary outputs take off. */
	secondaryCredit?: DecimalString | null;
	totalCost?: DecimalString | null;
	unitCost?: DecimalString | null;
	/** The total and the unit cost in the organization's currency. */
	orgTotalCost?: DecimalString | null;
	orgUnitCost?: DecimalString | null;
	/** From the structure's currency to the organization's. */
	costRate?: DecimalString | null;
	costedAt?: Date | string | null;
	costBasisFacts?: IStructureCostFacts | null;
	/** Something it is computed from changed since. */
	costStale: boolean;
}

/** What one item variant is made of, for a yielded quantity, in one version. */
export interface IBillOfMaterials extends IBasePerTenantAndOrganizationEntityModel, IStructureCostFigures {
	/** Unique in the organization among structures that are not deleted. */
	number: string;
	productId: ID;
	/** The variant it makes. None on a template, which stands for every variant of the item. */
	variantId?: ID | null;
	/** Of an item with variants: the structures of the variants are generated from it, and nothing is made from it. */
	isTemplate: boolean;
	/** The version of the variant's structure, from 1; not the version of the record, which is `lockVersion`. */
	version: number;
	status: BillOfMaterialsStatus;
	effectiveFrom?: string | null;
	effectiveUntil?: string | null;
	/** What it yields, in `unitId`. */
	quantity: DecimalString;
	/** None means the item's stock unit. */
	unitId?: ID | null;
	/** What it yields, in the item's stock unit. */
	stockQuantity: DecimalString;
	currency: CurrencyCode;
	rateBasis: StructureRateBasis;
	/** The buying price list, when the rates come from one. */
	priceListId?: ID | null;
	withOperations: boolean;
	/** The routing its operations were pulled from. */
	routingId?: ID | null;
	/** One operating cost for the yielded quantity, instead of operations. */
	flatOperatingCost?: DecimalString | null;
	issueMode: StructureIssueMode;
	/** None takes the organization's default. */
	consumptionBasis?: StructureConsumptionBasis | null;
	/** Of an item that is not stocked: its components are merged into every structure that uses it. */
	isPhantom: boolean;
	/** Whether its operations yield intermediate items. */
	usesStepOutputs: boolean;
	/** Its components are stated as percentages of the batch. */
	isPercentFormula: boolean;
	/** Expected loss as a percent below 100 or as a quantity; the other figure follows from it. */
	processLossPercent?: DecimalString | null;
	processLossQuantity?: DecimalString | null;
	inspectionRequired: boolean;
	inspectionTemplateId?: ID | null;
	/** Copied to the work orders made from it. */
	defaultSourceWarehouseId?: ID | null;
	defaultTargetWarehouseId?: ID | null;
	projectId?: ID | null;
	description?: string | null;
	/** Whether its read-only view, without costs, is public. */
	isPublished: boolean;
	publicImageId?: ID | null;
	publicDescription?: string | null;
	publicShowComponents: boolean;
	publicShowOperations: boolean;
	previousVersionId?: ID | null;
	/** The change request it is released through. */
	changeRequestId?: ID | null;
	/** The design it was built from. */
	designId?: ID | null;
	/** A digest of its explosion, so that recomputing an unchanged one writes nothing. */
	explosionHash?: string | null;
	/** Raised by every write; a writer states the one it read. */
	lockVersion: number;
	lines?: IBillOfMaterialsLine[];
	outputs?: IBillOfMaterialsOutput[];
	operations?: IBillOfMaterialsOperation[];
}

/** The released structure work orders, plans and subcontract services take for a variant; one per variant. */
export interface IBillOfMaterialsDefault extends IBasePerTenantAndOrganizationEntityModel {
	variantId: ID;
	billOfMaterialsId: ID;
	effectiveFrom?: string | null;
	/** The user who made it the default; none when an effective date did. */
	setById?: ID | null;
}

/** An item that may replace the component of one line. */
export interface IBillOfMaterialsSubstitute extends IBasePerTenantAndOrganizationEntityModel {
	lineId: ID;
	variantId: ID;
	/** How much of it replaces one unit of the component. */
	ratio: DecimalString;
	/** The lowest is offered first. */
	priority: number;
}

/** How one line of a template finds its component for the variant being made, by one attribute. */
export interface IBillOfMaterialsLineRule extends IBasePerTenantAndOrganizationEntityModel {
	lineId: ID;
	attributeId: ID;
	mode: StructureLineRuleMode;
	/** The value of the component for each value of the variant made, when the mode maps them. */
	valueMap?: Record<string, string> | null;
}

/** One component of a structure. */
export interface IBillOfMaterialsLine extends IBasePerTenantAndOrganizationEntityModel {
	billOfMaterialsId: ID;
	position: number;
	/** The component. On a template line with rules, a variant of the item whose variants the rules choose from. */
	variantId: ID;
	/** Per yielded quantity of the structure, in `unitId`. */
	quantity: DecimalString;
	/** None means the component's stock unit. */
	unitId?: ID | null;
	stockQuantity: DecimalString;
	/** Its share of the batch, on a structure stated in percentages. */
	percent?: DecimalString | null;
	/** Takes what the other percentages leave; at most one line does. */
	isBalance: boolean;
	sourceWarehouseId?: ID | null;
	/** The structure of a sub-assembly; none takes the component's effective default. */
	subStructureId?: ID | null;
	/** Read as a stocked or bought item, and not exploded. */
	keepAsStocked: boolean;
	isCustomerSupplied: boolean;
	isSubcontractorSupplied: boolean;
	/** Kept for cost and planning, and left out of production movements. */
	isNotIssued: boolean;
	allowsSubstitutes: boolean;
	/** The operation of the same structure that consumes it. */
	structureOperationId?: ID | null;
	/** Per unit of the component, in the structure's currency. */
	rate?: DecimalString | null;
	amount?: DecimalString | null;
	/** The amount in the organization's currency. */
	orgAmount?: DecimalString | null;
	rateSource?: StructureRateSource | null;
	note?: string | null;
	substitutes?: IBillOfMaterialsSubstitute[];
	rules?: IBillOfMaterialsLineRule[];
}

/** A co-product, by-product, scrap or extra output of a structure. */
export interface IBillOfMaterialsOutput extends IBasePerTenantAndOrganizationEntityModel {
	billOfMaterialsId: ID;
	kind: StructureOutputKind;
	variantId: ID;
	quantity: DecimalString;
	unitId?: ID | null;
	processLossPercent: DecimalString;
	valuation: StructureOutputValuation;
	/** Its cost, when it is stated. */
	statedCost?: DecimalString | null;
	/** Its percent of the component cost, when it is valued by a share. */
	sharePercent?: DecimalString | null;
	/** What it takes off the cost of the structure, as last computed. */
	cost?: DecimalString | null;
	/** The operation of the same structure that yields it. */
	structureOperationId?: ID | null;
}

/** An operation on one structure, with its place, times, materials and optional step output. */
export interface IBillOfMaterialsOperation extends IBasePerTenantAndOrganizationEntityModel, IStructureOperationTiming {
	billOfMaterialsId: ID;
	/** From 1, with no number skipped; operations that share a number run in parallel. */
	sequence: number;
	position: number;
	operationId: ID;
	operation?: IManufacturingOperation;
	workCentreId?: ID | null;
	workCentreGroupId?: ID | null;
	/** Per hour, with the labor, machine and overhead parts when the work center splits its rate. */
	hourlyRate?: DecimalString | null;
	labourRate?: DecimalString | null;
	machineRate?: DecimalString | null;
	overheadRate?: DecimalString | null;
	/** Its operating cost for the yielded quantity, as last computed. */
	cost?: DecimalString | null;
	/** None takes the structure's issue mode, then the organization's default. */
	materialSource?: StructureMaterialSource | null;
	wipWarehouseId?: ID | null;
	outputWarehouseId?: ID | null;
	sourceWarehouseId?: ID | null;
	isSubcontracted: boolean;
	inspectionRequired: boolean;
	inspectionTemplateId?: ID | null;
	cardBatchSize?: DecimalString | null;
	/** The intermediate item it yields, with its quantity and its own structure. */
	stepOutputVariantId?: ID | null;
	stepOutputQuantity?: DecimalString | null;
	stepOutputStructureId?: ID | null;
	/** Another structure its materials are taken from. */
	stepMaterialStructureId?: ID | null;
	/** Whether it yields the item of the structure; exactly one last operation does. */
	isFinalStep: boolean;
	/** When it splits its output into pieces. */
	weightPerPiece?: DecimalString | null;
}

/** One row of the flat list of a structure's components, rolled up through every level. */
export interface IStructureExplosionRow extends IBasePerTenantAndOrganizationEntityModel {
	billOfMaterialsId: ID;
	/** The component lines from the structure down to this row; unique in the structure, and ASCII only. */
	path: string;
	/** From 1 for the structure's own lines. */
	level: number;
	variantId: ID;
	/** The line it comes from, and the structure that line belongs to. */
	sourceLineId: ID;
	fromStructureId: ID;
	/** Per unit the structure yields. */
	quantityPerUnit: DecimalString;
	/** For the structure's yielded quantity. */
	quantity: DecimalString;
	unitId?: ID | null;
	keepAsStocked: boolean;
	/** Merged in from a phantom. */
	viaPhantom: boolean;
	/** Nothing below it is exploded. */
	isLeaf: boolean;
	rate?: DecimalString | null;
	amount?: DecimalString | null;
}

/*
|--------------------------------------------------------------------------
| Answers of the structure reads
|--------------------------------------------------------------------------
*/

/** One rule of the live checklist, with where it stands. */
export interface IStructureRuleCheck {
	/** The stable key of the rule. */
	rule: string;
	state: StructureRuleState;
	/** What a refused save answers for it. */
	code?: StructureRefusalCode;
	/** The lines, outputs or operations it is about. */
	recordIds?: ID[];
	/** The figures its message names, by name. */
	values?: Record<string, string>;
	fix?: StructureRuleFix;
}

export interface IStructureComponentCost {
	lineId: ID;
	variantId: ID;
	level: number;
	quantity: DecimalString;
	rate: DecimalString;
	amount: DecimalString;
	source: StructureRateSource;
}

export interface IStructureOperationCost {
	structureOperationId: ID;
	minutes: DecimalString;
	hourlyRate: DecimalString;
	/** The parts of its cost, when the work center splits its rate. */
	labourCost?: DecimalString | null;
	machineCost?: DecimalString | null;
	overheadCost?: DecimalString | null;
	cost: DecimalString;
}

export interface IStructureOutputCost {
	outputId: ID;
	variantId: ID;
	valuation: StructureOutputValuation;
	cost: DecimalString;
}

/** Every figure of a structure's cost, with where it comes from. */
export interface IStructureCostBreakdown {
	billOfMaterialsId: ID;
	currency: CurrencyCode;
	facts: IStructureCostFacts;
	costedAt: Date | string;
	components: IStructureComponentCost[];
	operations: IStructureOperationCost[];
	outputs: IStructureOutputCost[];
	componentCost: DecimalString;
	operatingCost: DecimalString;
	secondaryCredit: DecimalString;
	totalCost: DecimalString;
	unitCost: DecimalString;
}

export interface IStructureFieldChange {
	field: string;
	left?: string | null;
	right?: string | null;
}

/** One component, substitute, operation, output or cost that differs, matched by item and operation. */
export interface IStructureComparisonRow {
	section: StructureComparisonSection;
	change: StructureComparisonChange;
	leftId?: ID | null;
	rightId?: ID | null;
	variantId?: ID | null;
	operationId?: ID | null;
	/** Field by field, on a row both sides have. */
	fields: IStructureFieldChange[];
}

/** Two versions, or two structures of one item, side by side. */
export interface IStructureComparison {
	leftId: ID;
	rightId: ID;
	rows: IStructureComparisonRow[];
}

export interface IStructureUnitCostChange {
	billOfMaterialsId: ID;
	variantId: ID;
	currency: CurrencyCode;
	unitCostBefore?: DecimalString | null;
	unitCostAfter: DecimalString;
}

/** What releasing a version would do to costs; simulating writes nothing. */
export interface IStructureCostSimulation {
	/** The item of the version first, then every parent up to the top. */
	structures: IStructureUnitCostChange[];
	/** The change in the planned cost of open work orders and of planned production, in the organization's currency. */
	currency: CurrencyCode;
	workOrderDifference: DecimalString;
	plannedProductionDifference: DecimalString;
}

export interface IStructureImpactRow {
	kind: StructureImpactKind;
	recordId: ID;
	/** The number or name of the record, to show and link. */
	label: string;
	quantity?: DecimalString | null;
	/** Whether it moves to the version effective on its date, or keeps the one it was made with. */
	followsEffectiveDate: boolean;
}

/** The open records that use the version going out. */
export interface IStructureImpact {
	billOfMaterialsId: ID;
	rows: IStructureImpactRow[];
}

/** One use of an item. */
export interface IWhereUsedRow {
	kind: StructureUseKind;
	/** The item asked about. */
	variantId: ID;
	/** The structure that uses it; none for a record another feature answers for. */
	billOfMaterialsId?: ID | null;
	/** The record another feature answers for: a bundle, a kit or a subcontract service. */
	recordId?: ID | null;
	/** The number or name to show and link. */
	label: string;
	/** From 1 where the structure names the item itself. */
	level?: number;
	quantityPerUnit?: DecimalString | null;
	unitId?: ID | null;
}

/*
|--------------------------------------------------------------------------
| Change requests
|--------------------------------------------------------------------------
*/

/** What a change request does to one structure. */
export interface IStructureChangeRequestLine extends IBasePerTenantAndOrganizationEntityModel {
	requestId: ID;
	action: StructureChangeAction;
	billOfMaterialsId: ID;
	previousStructureId?: ID | null;
	/** The structure that takes its place, when it is replaced. */
	replaceWithId?: ID | null;
}

/** A reasoned release, replacement or retirement of structures, decided through the platform's approval request. */
export interface IStructureChangeRequest extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	status: StructureChangeRequestStatus;
	reason: string;
	proposedEffectiveFrom?: string | null;
	/** The approval request of type `STRUCTURE_CHANGE`; who decided, when and why are read there. */
	requestApprovalId?: ID | null;
	/** As they were when it was submitted. */
	comparison?: IStructureComparison[] | null;
	costSimulation?: IStructureCostSimulation | null;
	impact?: IStructureImpact[] | null;
	releasedAt?: Date | string | null;
	lockVersion: number;
	lines?: IStructureChangeRequestLine[];
}

/*
|--------------------------------------------------------------------------
| Designs
|--------------------------------------------------------------------------
*/

/** The item a build creates for a node that names none. */
export interface IProductDesignNewItem {
	name: string;
	code?: string;
	itemGroupId?: ID;
	unitId?: ID;
}

/** Where the 3D model of a node sits in its assembly: a column-major 4 by 4 matrix. */
export type ProductDesignPlacement = number[];

/** An assembly or a part of a design. */
export interface IProductDesignNode extends IBasePerTenantAndOrganizationEntityModel {
	designId: ID;
	parentNodeId?: ID | null;
	/** Unique in the design. */
	path: string;
	kind: ProductDesignNodeKind;
	variantId?: ID | null;
	newItem?: IProductDesignNewItem | null;
	quantity: DecimalString;
	unitId?: ID | null;
	rate?: DecimalString | null;
	isPhantom: boolean;
	/** Imported from the design file; a re-import updates it, and it is not removed by hand. */
	fromFile: boolean;
	/** What identifies it in the file. */
	fileKey?: string | null;
	modelFileId?: ID | null;
	placement?: ProductDesignPlacement | null;
	/** Sanitized HTML. */
	instruction?: string | null;
	operationRef?: ID | null;
	/** The structure the build made for it. */
	billOfMaterialsId?: ID | null;
	outcome?: ProductDesignNodeOutcome | null;
	error?: string | null;
}

export interface IProductDesignOperation extends IBasePerTenantAndOrganizationEntityModel {
	designId: ID;
	sequence: number;
	operationId?: ID | null;
	workCentreGroupId?: ID | null;
	minutes: DecimalString;
	/** The node it yields. */
	outputNodeId?: ID | null;
	/** The nodes it takes as materials. */
	materialNodeIds?: ID[] | null;
}

/** How a build of a design went. */
export interface IProductDesignBuildReport {
	createdCount: number;
	linkedCount: number;
	failedCount: number;
}

/** A tree of assemblies and parts that structures are built from, in one revision. */
export interface IProductDesign extends IBasePerTenantAndOrganizationEntityModel {
	/** The same in every revision. */
	number: string;
	name: string;
	/** From 1. */
	revision: number;
	previousRevisionId?: ID | null;
	status: ProductDesignStatus;
	fileId?: ID | null;
	fileFormat?: ProductDesignFileFormat | null;
	importedAt?: Date | string | null;
	/** Whether the build releases the structures it makes, rather than leaving drafts. */
	buildAsReleased: boolean;
	buildReport?: IProductDesignBuildReport | null;
	lockVersion: number;
	nodes?: IProductDesignNode[];
	operations?: IProductDesignOperation[];
}

/*
|--------------------------------------------------------------------------
| Payloads of the background operations
|--------------------------------------------------------------------------
*/

/** Costs every structure of the organization, level by level from the bottom. */
export interface IManufacturingCostRefreshPayload {
	/** Whether operation rates are read from their work centers again. */
	refreshRates: boolean;
}

/** Puts one structure in the place of another in every parent that uses it. */
export interface IManufacturingStructureReplacePayload {
	fromId: ID;
	toId: ID;
}

/** Builds the items and structures of a confirmed design. */
export interface IManufacturingDesignBuildPayload {
	designId: ID;
}

/*
|--------------------------------------------------------------------------
| Ports: what the structures read from other features
|--------------------------------------------------------------------------
*/

/** Every port answers for the tenant and organization it is given. */
export interface IManufacturingScope {
	tenantId: ID;
	organizationId: ID;
}

/** What the structures read of an item. */
export interface IManufacturingItem {
	productId: ID;
	variantId: ID;
	/** The item code, which the default number of a structure starts with. */
	code: string;
	name: string;
	stockUnitId?: ID | null;
	isStockItem: boolean;
	isFixedAsset: boolean;
	isDisabled: boolean;
	endOfLifeOn?: string | null;
	allowsAlternatives: boolean;
	/** Whether the item is sold as a kit, whose components are kept on the kit. */
	hasActiveKit: boolean;
}

export interface IManufacturingItemAlternative {
	variantId: ID;
	/** How much of it replaces one unit of the item. */
	ratio: DecimalString;
}

/** The catalog, which the structures cannot do without. */
export interface IManufacturingCatalogPort {
	/** The items of the scope or shared with it; one it may not use is left out. */
	findItems(scope: IManufacturingScope, variantIds: ID[]): Promise<IManufacturingItem[]>;
	alternativesOf(scope: IManufacturingScope, variantId: ID): Promise<IManufacturingItemAlternative[]>;
	/** The quantity in the stock unit of the variant, or none when the unit does not convert to it. */
	toStockQuantity(
		scope: IManufacturingScope,
		variantId: ID,
		quantity: DecimalString,
		unitId: ID
	): Promise<DecimalString | null>;
	/** Whether the unit takes whole quantities only. */
	isWholeUnit(scope: IManufacturingScope, unitId: ID): Promise<boolean>;
	/** Records the default structure on the item, or clears it. */
	setDefaultStructure(scope: IManufacturingScope, variantId: ID, billOfMaterialsId: ID | null): Promise<void>;
	/** Creates a missing item with the organization's item defaults, for a design build. */
	createItem(scope: IManufacturingScope, item: IProductDesignNewItem): Promise<IManufacturingItem>;
}

/** The unit cost of one variant, in a currency, with where it was read. */
export interface IManufacturingRate {
	variantId: ID;
	unitCost: DecimalString;
	currency: CurrencyCode;
	source: StructureRateSource;
}

/** Stock valuation. Without it, the variant's cost price is the rate. */
export interface IManufacturingValuationPort {
	ratesAt(scope: IManufacturingScope, variantIds: ID[], date: string): Promise<IManufacturingRate[]>;
	/** Proposes a dated standard cost; only a user with the valuation permission applies it. */
	proposeStandardCost(
		scope: IManufacturingScope,
		proposal: { variantId: ID; unitCost: DecimalString; currency: CurrencyCode; effectiveFrom: string }
	): Promise<void>;
}

/** The unit cost of the latest goods receipt at or before a date. Without it, the basis is not offered. */
export interface IManufacturingPurchasePricePort {
	lastPurchaseRates(scope: IManufacturingScope, variantIds: ID[], date: string): Promise<IManufacturingRate[]>;
}

/** Buying price lists. Without it, the basis is not offered. */
export interface IManufacturingPriceListPort {
	pricesOf(
		scope: IManufacturingScope,
		priceListId: ID,
		variantIds: ID[],
		date: string
	): Promise<IManufacturingRate[]>;
	/** The exchange rate of the date, or none when there is none. */
	exchangeRate(
		scope: IManufacturingScope,
		from: CurrencyCode,
		to: CurrencyCode,
		date: string
	): Promise<DecimalString | null>;
}

/** The numbering series of business documents. Without it, numbers come from the platform's own sequences. */
export interface IManufacturingDocumentPort {
	allocateNumber(scope: IManufacturingScope, seriesId: ID, documentDate: string): Promise<string>;
}

/** Quality management. Without it, an inspection requirement is kept and not enforced. */
export interface IManufacturingQualityPort {
	inspectionTemplateExists(scope: IManufacturingScope, inspectionTemplateId: ID): Promise<boolean>;
}

/** A feature whose records use items or structures: bundles, subcontract services, sales lines. */
export interface IManufacturingUsagePort {
	whereUsed(scope: IManufacturingScope, variantIds: ID[]): Promise<IWhereUsedRow[]>;
	impactOf(scope: IManufacturingScope, billOfMaterialsId: ID): Promise<IStructureImpactRow[]>;
}

/** A work center, or a group of them, with its rate per hour. */
export interface IManufacturingWorkCentre {
	id: ID;
	name: string;
	isActive: boolean;
	hourlyRate: DecimalString;
	labourRate?: DecimalString | null;
	machineRate?: DecimalString | null;
	overheadRate?: DecimalString | null;
	currency: CurrencyCode;
}

/** The shop floor. Without it, operations carry no work center and no rate of one. */
export interface IManufacturingWorkCentrePort {
	findWorkCentres(scope: IManufacturingScope, workCentreIds: ID[]): Promise<IManufacturingWorkCentre[]>;
	findWorkCentreGroups(scope: IManufacturingScope, workCentreGroupIds: ID[]): Promise<IManufacturingWorkCentre[]>;
}

/**
 * What the structures answer other features for an item and a date: the effective structure, its explosion to bought or
 * stocked items for a quantity, its operations and its secondary outputs.
 */
export interface IStructureReader {
	effectiveStructure(scope: IManufacturingScope, variantId: ID, date: string): Promise<IBillOfMaterials | null>;
	explosion(
		scope: IManufacturingScope,
		billOfMaterialsId: ID,
		quantity: DecimalString
	): Promise<IStructureExplosionRow[]>;
	operations(scope: IManufacturingScope, billOfMaterialsId: ID): Promise<IBillOfMaterialsOperation[]>;
	secondaryOutputs(
		scope: IManufacturingScope,
		billOfMaterialsId: ID,
		quantity: DecimalString
	): Promise<IBillOfMaterialsOutput[]>;
}
