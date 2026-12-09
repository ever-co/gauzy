import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IRecurrenceRule } from './recurrence.model';

/**
 * What a plugin declares to the report builder in code.
 *
 * Datasets, shipped definitions and dashboard templates are named by a stable key, `<domain>.<name>`,
 * so a user's clone, a dashboard card and a catalogue row keep naming the same declaration across
 * releases. The platform unions what every loaded plugin declares at boot.
 */

/** The caps of the report builder, in one place, so the API, the engine and the screens agree on them. */
export const REPORT_BUILDER_LIMITS = {
	/** Length of a dataset, definition, measure, card or template key (`varchar(96)`). */
	keyLength: 96,
	/** Dimensions one grouping may nest. */
	groupingLevels: 3,
	/** Dimensions a pivot may put on its rows. */
	pivotRowDimensions: 2,
	/** Dimensions a pivot may put on its columns. */
	pivotColumnDimensions: 1,
	/** Distinct column values a pivot shows before the rest fold into "Others". */
	pivotColumnValues: 50,
	/** How deep filter groups may nest inside the top group. */
	filterNestingLevels: 3,
	/** Rows of the unsaved preview. */
	previewRows: 100,
	/** Rows an interactive result pages through; beyond it the reader exports or narrows the filters. */
	interactiveRows: 200_000,
	/** Rows an export streams at once; a larger export runs in the background. */
	streamedExportRows: 50_000,
	/** Rows any export may hold. */
	exportRows: 1_000_000
} as const;

/** The version of the definition document shape this release reads and writes. */
export const REPORT_DEFINITION_DOCUMENT_VERSION = 1;

/** Texts per language: the language code (`en`, `fr`) to the text. */
export type ReportLabels = Readonly<Record<string, string>>;

/** One plain value: a filter operand, a dimension value or a cell of a provider row. */
export type ReportScalar = string | number | boolean | null;

/** A money amount as an exact decimal, with the currency it is in. */
export interface IReportMoneyValue {
	readonly amount: string;
	readonly currency: string;
}

/** The value of one cell of a result. */
export type ReportCellValue = ReportScalar | IReportMoneyValue;

/* -------------------------------------------------------------------------------------------------
 * The semantic layer of a dataset: its fields, measures, dimensions and parameters.
 * ---------------------------------------------------------------------------------------------- */

/** The kind of value a field holds, which decides its operators, its formats and how it totals. */
export enum ReportFieldKind {
	TEXT = 'TEXT',
	NUMBER = 'NUMBER',
	MONEY = 'MONEY',
	PERCENT = 'PERCENT',
	DURATION = 'DURATION',
	DATE = 'DATE',
	DATETIME = 'DATETIME',
	BOOLEAN = 'BOOLEAN',
	REFERENCE = 'REFERENCE',
	ENUM = 'ENUM'
}

/** How a column shows its values. */
export enum ReportValueFormat {
	NUMBER = 'NUMBER',
	MONEY = 'MONEY',
	PERCENT = 'PERCENT',
	DURATION = 'DURATION',
	DATE = 'DATE'
}

/** A field of a dataset. */
export interface IReportFieldDeclaration {
	/** Stable within the dataset; a custom field is `cf.<key>`, a field one reference away `<reference>.<field>`. */
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly kind: ReportFieldKind;
	readonly format?: ReportValueFormat;
	/** For a `REFERENCE` field, the record type it points at. */
	readonly recordType?: string;
	/** For an `ENUM` field, the values it may hold. */
	readonly values?: readonly string[];
	/** For a `MONEY` field, the field holding the currency code of each row. */
	readonly currencyField?: string;
	/** The child collection (lines) the field belongs to, when it is not a field of the parent record. */
	readonly line?: string;
	readonly filterable?: boolean;
	readonly sortable?: boolean;
	readonly groupable?: boolean;
}

/** How a measure folds the rows of a group into one figure. */
export enum ReportAggregate {
	COUNT = 'COUNT',
	DISTINCT_COUNT = 'DISTINCT_COUNT',
	SUM = 'SUM',
	AVERAGE = 'AVERAGE',
	MINIMUM = 'MINIMUM',
	MAXIMUM = 'MAXIMUM',
	RATIO = 'RATIO',
	FORMULA = 'FORMULA'
}

/** A figure, defined once per dataset so it agrees on every report and card. */
export interface IReportMeasureDeclaration {
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly description?: string;
	readonly aggregate: ReportAggregate;
	/** The field the aggregate reads; `COUNT` without a field counts rows. */
	readonly field?: string;
	/** For `RATIO`, the measure divided. */
	readonly numerator?: string;
	/** For `RATIO`, the measure it is divided by. */
	readonly denominator?: string;
	/** For `FORMULA`, an expression of the platform's formula language over other measures. */
	readonly expression?: string;
	readonly format?: ReportValueFormat;
}

/** The calendar steps a date dimension groups by. */
export enum ReportDateGrain {
	DAY = 'DAY',
	WEEK = 'WEEK',
	MONTH = 'MONTH',
	QUARTER = 'QUARTER',
	YEAR = 'YEAR'
}

/** What a dimension groups on. */
export enum ReportDimensionKind {
	FIELD = 'FIELD',
	DATE = 'DATE',
	FISCAL_PERIOD = 'FISCAL_PERIOD',
	HIERARCHY = 'HIERARCHY',
	BUCKET = 'BUCKET'
}

/** One bucket of a bucketed dimension: a numeric range, or a set of values. */
export interface IReportBucket {
	readonly key: string;
	readonly labels?: ReportLabels;
	/** Lower bound, included. */
	readonly from?: number;
	/** Upper bound, excluded. */
	readonly to?: number;
	readonly values?: readonly ReportScalar[];
}

/** An axis a report groups, pivots or filters by. */
export interface IReportDimensionDeclaration {
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly kind: ReportDimensionKind;
	/** The field the dimension reads. */
	readonly field: string;
	/** For a `DATE` dimension, the grains it offers. */
	readonly grains?: readonly ReportDateGrain[];
	/** For a `HIERARCHY` dimension, the field naming each value's parent. */
	readonly parentField?: string;
	/** For a `BUCKET` dimension, its buckets in order. */
	readonly buckets?: readonly IReportBucket[];
}

/** The kinds of value a parameter or a prompt asks for. */
export enum ReportParameterKind {
	DATE_RANGE = 'DATE_RANGE',
	LIST = 'LIST',
	REFERENCE = 'REFERENCE',
	NUMBER_RANGE = 'NUMBER_RANGE',
	BOOLEAN = 'BOOLEAN',
	TEXT = 'TEXT'
}

/** The named date ranges a date range prompt offers. */
export enum ReportDatePreset {
	TODAY = 'TODAY',
	YESTERDAY = 'YESTERDAY',
	THIS_WEEK = 'THIS_WEEK',
	LAST_WEEK = 'LAST_WEEK',
	THIS_MONTH = 'THIS_MONTH',
	LAST_MONTH = 'LAST_MONTH',
	THIS_QUARTER = 'THIS_QUARTER',
	LAST_QUARTER = 'LAST_QUARTER',
	THIS_YEAR = 'THIS_YEAR',
	LAST_YEAR = 'LAST_YEAR',
	LAST_7_DAYS = 'LAST_7_DAYS',
	LAST_30_DAYS = 'LAST_30_DAYS'
}

/** A date range: calendar days (`YYYY-MM-DD`) of the organization's time zone, or a preset. */
export interface IReportDateRangeValue {
	readonly from?: string;
	readonly to?: string;
	readonly preset?: ReportDatePreset;
}

/** A number range; a missing bound leaves that side open. */
export interface IReportNumberRangeValue {
	readonly min?: number;
	readonly max?: number;
}

/** The value of a parameter or a prompt. */
export type ReportPromptValue =
	ReportScalar | readonly ReportScalar[] | IReportDateRangeValue | IReportNumberRangeValue;

/** A parameter a computed dataset needs to compute its rows (a period, a presentation currency). */
export interface IReportParameterDeclaration {
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly kind: ReportParameterKind;
	readonly required?: boolean;
	readonly default?: ReportPromptValue;
	/** For a `LIST` parameter, the values offered. */
	readonly values?: readonly ReportScalar[];
	/** For a `REFERENCE` parameter, the record type picked from. */
	readonly recordType?: string;
}

/** Rows a plugin computes from parameters through its provider. */
export interface IReportComputedSource {
	readonly kind: 'computed';
	readonly provider: ReportDatasetProviderType;
}

/** Rows of a registered record type, read through the record views query. */
export interface IReportRecordTypeSource {
	readonly kind: 'recordType';
	readonly recordType: string;
	/** The child collections (lines) a definition may read one row per line. */
	readonly lines?: readonly string[];
}

/** Where a dataset's rows come from. */
export type ReportDatasetSource = IReportComputedSource | IReportRecordTypeSource;

/** What a reader of the dataset is filtered by. */
export interface IReportDatasetScope {
	/** Rows belong to an organization, and a reader sees the organizations they are a member of. */
	readonly organization: boolean;
	/** The field holding each row's scope value (an employee, owner or team id). */
	readonly scopeField?: string;
}

/** A column only the holders of a permission see. */
export interface IReportSensitiveField {
	readonly field: string;
	readonly permission: string;
}

/** Groups smaller than `size` show as "fewer than `size`" to readers without `unlessPermission`. */
export interface IReportMinGroupSize {
	readonly size: number;
	readonly unlessPermission?: string;
}

/** The records behind a figure are records of this type. */
export interface IReportRecordDrillTarget {
	readonly recordType: string;
}

/** Where a figure drills to: records of a type, or rows the provider answers through `drill`. */
export type ReportDrillTarget = IReportRecordDrillTarget | 'provider';

/**
 * A dataset: a source of rows a report reads.
 */
export interface IReportDatasetDeclaration {
	/** Stable key, `<domain>.<name>`; a record type dataset uses its record type key. */
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly source?: ReportDatasetSource;
	readonly parameters?: readonly IReportParameterDeclaration[];
	readonly fields?: readonly IReportFieldDeclaration[];
	readonly measures?: readonly IReportMeasureDeclaration[];
	readonly dimensions?: readonly IReportDimensionDeclaration[];
	readonly scope?: IReportDatasetScope;
	readonly sensitive?: readonly IReportSensitiveField[];
	readonly minGroupSize?: IReportMinGroupSize;
	/** The fields a background run splits on and runs in parallel (`organizationId`, `month`). */
	readonly partitions?: readonly string[];
	/** The events after which figures of the dataset are stale. */
	readonly invalidatedBy?: readonly string[];
	readonly drill?: ReportDrillTarget;
	/** The tenant feature without which the dataset is not offered. */
	readonly featureKey?: string;
	/** A reader needs one of these permissions to use the dataset. */
	readonly permissions?: readonly string[];
}

/* -------------------------------------------------------------------------------------------------
 * The definition document: what a report reads, how it filters, groups and shows it.
 * ---------------------------------------------------------------------------------------------- */

/** How the conditions of a filter group combine. */
export enum ReportFilterMatch {
	ALL = 'ALL',
	ANY = 'ANY'
}

/** The comparison a filter condition makes. */
export enum ReportFilterOperator {
	EQ = 'EQ',
	NE = 'NE',
	IN = 'IN',
	NOT_IN = 'NOT_IN',
	GT = 'GT',
	GTE = 'GTE',
	LT = 'LT',
	LTE = 'LTE',
	BETWEEN = 'BETWEEN',
	CONTAINS = 'CONTAINS',
	STARTS_WITH = 'STARTS_WITH',
	IS_EMPTY = 'IS_EMPTY',
	IS_NOT_EMPTY = 'IS_NOT_EMPTY',
	/** A date inside a window relative to the run date (`relative`). */
	RELATIVE = 'RELATIVE',
	/** A value under a node of a hierarchy, the node included. */
	UNDER = 'UNDER'
}

/** Values the engine resolves for the reader at run time. */
export enum ReportViewerReference {
	ME = 'ME',
	MY_TEAMS = 'MY_TEAMS',
	MY_REPORTS = 'MY_REPORTS'
}

/** Which way a relative date window reaches from the run date. */
export enum ReportRelativeDirection {
	CURRENT = 'CURRENT',
	PAST = 'PAST',
	NEXT = 'NEXT'
}

/** A date window relative to the run date: this month, the past 7 days, the next 2 quarters. */
export interface IReportRelativeDate {
	readonly unit: ReportDateGrain;
	/** How many units; not read for `CURRENT`. */
	readonly amount?: number;
	readonly direction: ReportRelativeDirection;
}

/**
 * One condition. Its operand is exactly one of `value`, `prompt`, `reference` and `relative`; `IS_EMPTY` and
 * `IS_NOT_EMPTY` take none.
 */
export interface IReportFilterCondition {
	readonly field: string;
	readonly operator: ReportFilterOperator;
	/** A list for `IN` and `NOT_IN`, two bounds for `BETWEEN`, one value otherwise. */
	readonly value?: ReportScalar | readonly ReportScalar[];
	/** The key of the prompt whose run-time value is the operand. */
	readonly prompt?: string;
	readonly reference?: ReportViewerReference;
	/** For `RELATIVE`, the window. */
	readonly relative?: IReportRelativeDate;
}

/** Conditions and groups combined by `match`, the whole group negated by `negate`. */
export interface IReportFilterGroup {
	readonly match: ReportFilterMatch;
	readonly negate?: boolean;
	readonly conditions: readonly ReportFilterNode[];
}

export type ReportFilterNode = IReportFilterCondition | IReportFilterGroup;

/** A value the reader sets when they run the report. */
export interface IReportPrompt {
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly kind: ReportParameterKind;
	readonly required?: boolean;
	readonly default?: ReportPromptValue;
	/** For a `LIST` prompt, the values offered. */
	readonly values?: readonly ReportScalar[];
	/** For a `REFERENCE` prompt, the record type picked from. */
	readonly recordType?: string;
	/** For a `DATE_RANGE` prompt, the presets offered. */
	readonly presets?: readonly ReportDatePreset[];
}

/** One column of the result: a field, a measure or a formula, exactly one of them. */
export interface IReportColumn {
	/** Unique in the document; sorting, formatting and charts name the column by it. */
	readonly key: string;
	readonly field?: string;
	/** A measure of the dataset, or one of the document's `measures`. */
	readonly measure?: string;
	/** The key of one of the document's `formulas`. */
	readonly formula?: string;
	readonly labels?: ReportLabels;
	readonly format?: ReportValueFormat;
	/** Width in pixels. */
	readonly width?: number;
	readonly hidden?: boolean;
	/** Shows the running total of the measure instead of its value; a measure column only. */
	readonly runningTotal?: boolean;
	/** Shows the measure as a share of the total; a measure column only. */
	readonly shareOfTotal?: boolean;
}

/** A computed column, written in the platform's formula language over the other columns. */
export interface IReportFormulaColumn {
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly expression: string;
	readonly format?: ReportValueFormat;
}

/** A dimension a grouping or a pivot uses, at a grain for a date dimension. */
export interface IReportDimensionRef {
	readonly dimension: string;
	readonly grain?: ReportDateGrain;
}

/** Up to three nested groups with subtotals per level. */
export interface IReportGrouping {
	readonly dimensions: readonly IReportDimensionRef[];
	readonly subtotals?: boolean;
	readonly grandTotal?: boolean;
}

/** One or two dimensions on rows, one on columns and one or more measures as values. */
export interface IReportPivot {
	readonly rows: readonly IReportDimensionRef[];
	readonly columns: readonly IReportDimensionRef[];
	/** Column keys of the measures shown in the cells. */
	readonly values: readonly string[];
	readonly rowTotals?: boolean;
	readonly columnTotals?: boolean;
}

export enum ReportSortDirection {
	ASC = 'ASC',
	DESC = 'DESC'
}

export interface IReportSort {
	/** A column key. */
	readonly column: string;
	readonly direction: ReportSortDirection;
}

export enum ReportTopNDirection {
	TOP = 'TOP',
	BOTTOM = 'BOTTOM'
}

/** Keeps the top or bottom `count` groups by a measure; the rest fold into "Others". */
export interface IReportTopN {
	/** A column key of a measure. */
	readonly column: string;
	readonly count: number;
	readonly direction: ReportTopNDirection;
}

/** The period a measure is compared with. */
export enum ReportComparisonKind {
	PREVIOUS_PERIOD = 'PREVIOUS_PERIOD',
	PREVIOUS_YEAR = 'PREVIOUS_YEAR',
	FIXED_RANGE = 'FIXED_RANGE'
}

/** What a comparison column shows. */
export enum ReportComparisonDisplay {
	VALUE = 'VALUE',
	DIFFERENCE = 'DIFFERENCE',
	PERCENT = 'PERCENT'
}

export interface IReportComparison {
	readonly kind: ReportComparisonKind;
	/** The date dimension the periods are read on. */
	readonly dimension: string;
	/** For `FIXED_RANGE`, the range compared with. */
	readonly range?: IReportDateRangeValue;
	readonly display: readonly ReportComparisonDisplay[];
}

/** The date a converted amount takes its rate on. */
export enum ReportRateDate {
	ROW_DATE = 'ROW_DATE',
	REPORT_DATE = 'REPORT_DATE'
}

/** Money is totalled per currency, and converted to `convertTo` when it is set. */
export interface IReportCurrencyOptions {
	readonly convertTo?: string;
	readonly rateDate?: ReportRateDate;
}

/** When a formatting rule applies. */
export enum ReportFormattingOperator {
	ABOVE = 'ABOVE',
	BELOW = 'BELOW',
	BETWEEN = 'BETWEEN',
	TOP_N = 'TOP_N'
}

/** The colour role of a formatting rule; the screen picks the colour of its palette. */
export enum ReportFormattingStyle {
	POSITIVE = 'POSITIVE',
	NEGATIVE = 'NEGATIVE',
	WARNING = 'WARNING',
	NEUTRAL = 'NEUTRAL'
}

/** Whether a formatting rule colours the cell or its whole row. */
export enum ReportFormattingTarget {
	CELL = 'CELL',
	ROW = 'ROW'
}

export interface IReportFormattingRule {
	/** A column key of a measure. */
	readonly column: string;
	readonly operator: ReportFormattingOperator;
	/** The threshold of `ABOVE` and `BELOW`, the two bounds of `BETWEEN`. */
	readonly value?: number | readonly number[];
	/** For `TOP_N`, how many. */
	readonly count?: number;
	readonly style: ReportFormattingStyle;
	readonly target?: ReportFormattingTarget;
}

export enum ReportChartKind {
	BAR = 'BAR',
	COLUMN = 'COLUMN',
	STACKED = 'STACKED',
	STACKED_PERCENT = 'STACKED_PERCENT',
	LINE = 'LINE',
	AREA = 'AREA',
	BAR_LINE = 'BAR_LINE',
	PIE = 'PIE',
	DONUT = 'DONUT',
	SCATTER = 'SCATTER',
	HEATMAP = 'HEATMAP',
	FUNNEL = 'FUNNEL',
	GAUGE = 'GAUGE'
}

/** The periods a time chart draws. */
export interface IReportTimeAxis {
	readonly grain: ReportDateGrain;
	/** The last `lastPeriods` periods up to the run date. */
	readonly lastPeriods?: number;
	/** A fixed range instead of `lastPeriods`; an axis sets one of them at most. */
	readonly range?: IReportDateRangeValue;
}

export interface IReportChart {
	readonly kind: ReportChartKind;
	/** The column on the category axis, or the slices of a pie. */
	readonly category?: string;
	/** Column keys of the measures drawn. */
	readonly series: readonly string[];
	/** The column whose values split each bar into stacks. */
	readonly stackBy?: string;
	/** For a time chart, the periods drawn; gaps are drawn as zero. */
	readonly time?: IReportTimeAxis;
	/** Groups drawn before the rest fold into "Others". */
	readonly groupLimit?: number;
	readonly categoryAxisTitle?: ReportLabels;
	readonly valueAxisTitle?: ReportLabels;
	readonly valueLabels?: boolean;
	readonly targetLine?: number;
}

export interface IReportPrintSettings {
	readonly templateKey?: string;
	readonly letterheadKey?: string;
}

/**
 * A report definition: the dataset it reads, its filters and prompts, its columns, grouping and pivot, and the
 * chart it is shown as. Stored as JSON text on the definition and its versions.
 */
export interface IReportDefinitionDocument {
	/** {@link REPORT_DEFINITION_DOCUMENT_VERSION} for a document this release wrote. */
	readonly schemaVersion: number;
	readonly datasetKey: string;
	/** Fixed values of the dataset's parameters. */
	readonly parameters?: Readonly<Record<string, ReportPromptValue>>;
	readonly prompts?: readonly IReportPrompt[];
	readonly filters?: IReportFilterGroup;
	readonly columns: readonly IReportColumn[];
	/** Measures the document defines for itself, beside the dataset's. */
	readonly measures?: readonly IReportMeasureDeclaration[];
	readonly formulas?: readonly IReportFormulaColumn[];
	readonly grouping?: IReportGrouping;
	readonly pivot?: IReportPivot;
	readonly sort?: readonly IReportSort[];
	/** The most rows the result holds. */
	readonly limit?: number;
	readonly topN?: IReportTopN;
	readonly comparison?: IReportComparison;
	readonly currency?: IReportCurrencyOptions;
	readonly formatting?: readonly IReportFormattingRule[];
	readonly chart?: IReportChart;
	readonly print?: IReportPrintSettings;
}

/** Where a problem of a document sits (`columns.2.field`), and what it is. */
export interface IReportDocumentProblem {
	readonly path: string;
	readonly code: ReportDocumentProblemCode;
}

export enum ReportDocumentProblemCode {
	/** A member the document must have is missing. */
	REQUIRED = 'REQUIRED',
	/** A member holds a value of the wrong type. */
	INVALID_TYPE = 'INVALID_TYPE',
	/** A member holds a value outside its list (an operator, a kind, a direction). */
	UNKNOWN_VALUE = 'UNKNOWN_VALUE',
	/** A number outside its range, or a list longer than its cap. */
	OUT_OF_RANGE = 'OUT_OF_RANGE',
	/** A key another member of the same list already holds. */
	DUPLICATE_KEY = 'DUPLICATE_KEY',
	/**
	 * A reference to a column, prompt, measure or formula the document does not hold, or to a column of a field or a
	 * formula where a measure column is needed.
	 */
	UNKNOWN_REFERENCE = 'UNKNOWN_REFERENCE',
	/** Members that cannot be set together, or none of a set where exactly one is needed. */
	CONFLICT = 'CONFLICT',
	/** A document written by a later release. */
	UNSUPPORTED_VERSION = 'UNSUPPORTED_VERSION'
}

/* -------------------------------------------------------------------------------------------------
 * Cards and dashboard templates.
 * ---------------------------------------------------------------------------------------------- */

/** How a card shows its definition. */
export enum ReportCardVisual {
	TABLE = 'TABLE',
	PIVOT = 'PIVOT',
	CHART = 'CHART',
	METRIC = 'METRIC'
}

/** The period a metric card compares its figure with. */
export enum ReportMetricComparison {
	DAY = 'DAY',
	WEEK = 'WEEK',
	MONTH = 'MONTH',
	QUARTER = 'QUARTER',
	YEAR = 'YEAR'
}

/** One measure as a figure, with its change against a previous period. */
export interface IReportMetricCard {
	/** A column key of a measure. */
	readonly column: string;
	readonly compareWith?: ReportMetricComparison;
	readonly colorRule?: IReportFormattingRule;
	/** `1.2k` instead of `1,234`. */
	readonly abbreviate?: boolean;
}

/** A card's place on the canvas, in grid cells. */
export interface IReportCardPosition {
	readonly x: number;
	readonly y: number;
	readonly cols: number;
	readonly rows: number;
}

/** A definition shown on a dashboard. */
export interface IReportCard {
	/** Unique in its template or definition. */
	readonly key: string;
	readonly definitionKey: string;
	readonly visual: ReportCardVisual;
	readonly labels?: ReportLabels;
	readonly prompts?: Readonly<Record<string, ReportPromptValue>>;
	/** A chart other than the definition's own. */
	readonly chart?: IReportChart;
	readonly metric?: IReportMetricCard;
	/** Filter bar keys the card does not follow. */
	readonly optOutFilters?: readonly string[];
	readonly position?: IReportCardPosition;
}

/** The `options` of a dashboard widget that shows a report card. */
export interface IReportCardWidgetOptions {
	readonly kind: 'report-card';
	readonly definitionKey: string;
	readonly visual: ReportCardVisual;
	readonly prompts?: Readonly<Record<string, ReportPromptValue>>;
	readonly optOutFilters?: readonly string[];
}

/** A prompt of a dashboard's filter bar: every card using `dimension` follows it. */
export interface IReportFilterBarItem {
	readonly key: string;
	readonly labels?: ReportLabels;
	readonly kind: ReportParameterKind;
	readonly dimension: string;
	readonly default?: ReportPromptValue;
}

/**
 * A report definition a plugin ships.
 */
export interface IReportDefinitionDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;

	/**
	 * Positive whole number, bumped whenever the shipped definition changes, so that the clones made
	 * from an earlier version are offered the change.
	 */
	readonly version: number;

	/** The `slug` of the catalogue report the definition opens from, when it has one. */
	readonly catalogueSlug?: string;

	readonly labels?: ReportLabels;
	/** The catalogue category the definition is listed under. */
	readonly category?: string;
	/** A statutory definition: run and exported exactly as shipped, never edited, and its clones say so. */
	readonly locked?: boolean;
	readonly document?: IReportDefinitionDocument;
	/** The cards the definition offers for dashboards. */
	readonly cards?: readonly IReportCard[];
}

/**
 * A dashboard template a plugin ships.
 */
export interface IDashboardTemplateDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;

	/**
	 * Positive whole number, bumped whenever the shipped template changes, so that the dashboards made
	 * from an earlier version are offered the change.
	 */
	readonly version: number;

	readonly labels?: ReportLabels;
	readonly description?: ReportLabels;
	readonly cards?: readonly IReportCard[];
	readonly filterBar?: readonly IReportFilterBarItem[];
}

/* -------------------------------------------------------------------------------------------------
 * What the report builder stores, as its API answers it.
 * ---------------------------------------------------------------------------------------------- */

/** Who reads a definition besides the people, teams and roles it is shared with. */
export enum ReportDefinitionVisibility {
	PRIVATE = 'PRIVATE',
	ORGANIZATION = 'ORGANIZATION'
}

export enum ReportDefinitionStatus {
	ACTIVE = 'ACTIVE',
	/** A field, measure or prompt it uses no longer exists; the rest still runs. */
	INVALID = 'INVALID',
	/** The plugin serving its dataset is not loaded or its feature is off. */
	UNAVAILABLE = 'UNAVAILABLE'
}

/** A definition a user saved; a user definition's key is `u:<uuid>`. */
export interface IReportDefinition extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	name: string;
	labels?: ReportLabels;
	description?: string;
	categoryKey?: string;
	datasetKey: string;
	document: IReportDefinitionDocument;
	visibility: ReportDefinitionVisibility;
	ownerUserId?: ID;
	/** The definition it was cloned from, and the version it was cloned at. */
	baseKey?: string;
	baseVersion?: number;
	isHeavy: boolean;
	status: ReportDefinitionStatus;
	/** The durations of its last three runs, in milliseconds. */
	lastRunMs: number[];
	version: number;
}

/** A saved state of a definition. */
export interface IReportDefinitionVersion extends IBasePerTenantAndOrganizationEntityModel {
	definitionId: ID;
	version: number;
	document: IReportDefinitionDocument;
	changedByUserId?: ID;
}

export enum ReportMeasureKind {
	MEASURE = 'MEASURE',
	DIMENSION = 'DIMENSION'
}

/** A measure or bucketed dimension a tenant adds to a dataset. */
export interface IReportMeasure extends IBasePerTenantAndOrganizationEntityModel {
	datasetKey: string;
	key: string;
	kind: ReportMeasureKind;
	labels?: ReportLabels;
	description?: string;
	/** A formula over the dataset's base measures, or the bucket rules of a dimension. */
	expression: string;
	format?: ReportValueFormat;
	ownerUserId?: ID;
	isCertified: boolean;
	certifiedByUserId?: ID;
	certifiedAt?: Date;
}

/** How a reader last left the viewer of a definition. */
export interface IReportViewerLayout {
	readonly viewMode?: ReportViewMode;
	readonly columns?: ReadonlyArray<{ readonly key: string; readonly width?: number; readonly hidden?: boolean }>;
	readonly sort?: readonly IReportSort[];
	readonly grouping?: IReportGrouping;
}

/** A user's own prompts and layout of one definition, kept on every device. */
export interface IReportUserSetting extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	definitionKey: string;
	prompts?: Readonly<Record<string, ReportPromptValue>>;
	layout?: IReportViewerLayout;
}

/** How a run was made. */
export enum ReportRunMode {
	LIVE = 'LIVE',
	BACKGROUND = 'BACKGROUND',
	EXPORT = 'EXPORT',
	PRINT = 'PRINT',
	DRILL = 'DRILL',
	CARD = 'CARD',
	SCHEDULE = 'SCHEDULE'
}

/** Where a run was asked from. */
export enum ReportRunSource {
	VIEWER = 'VIEWER',
	DASHBOARD = 'DASHBOARD',
	SCHEDULE = 'SCHEDULE',
	MCP = 'MCP',
	API = 'API'
}

/** How a run ended; a background run still open has none (its live status is its operation's). */
export enum ReportRunOutcome {
	COMPLETED = 'COMPLETED',
	FAILED = 'FAILED',
	CANCELLED = 'CANCELLED',
	TIMED_OUT = 'TIMED_OUT',
	EXPIRED = 'EXPIRED'
}

export enum ReportExportFormat {
	CSV = 'CSV',
	XLSX = 'XLSX',
	PDF = 'PDF',
	JSON = 'JSON'
}

/** One entry of the run log: every run, export, print and delivery. */
export interface IReportRun extends IBasePerTenantAndOrganizationEntityModel {
	definitionKey: string;
	definitionVersion?: number;
	datasetKey: string;
	mode: ReportRunMode;
	source: ReportRunSource;
	outcome?: ReportRunOutcome | null;
	prompts?: Readonly<Record<string, ReportPromptValue>>;
	/** The column keys the reader got. */
	columns?: string[];
	accessHash: string;
	operationId?: ID;
	partitions?: number;
	rowCount?: number;
	durationMs?: number;
	resultFileId?: ID;
	resultFormat?: ReportExportFormat;
	expiresAt?: Date;
	error?: string;
	requestedByUserId: ID;
}

export enum ReportSnapshotGrain {
	DAY = 'DAY',
	WEEK = 'WEEK',
	MONTH = 'MONTH'
}

export enum ReportSnapshotRefresh {
	HOURLY = 'HOURLY',
	DAILY = 'DAILY',
	WEEKLY = 'WEEKLY',
	EVENTS = 'EVENTS'
}

export enum ReportSnapshotStatus {
	BUILDING = 'BUILDING',
	READY = 'READY',
	STALE = 'STALE',
	FAILED = 'FAILED'
}

/** Maintained aggregates of a dataset by chosen dimensions and grain. */
export interface IReportSnapshot extends IBasePerTenantAndOrganizationEntityModel {
	datasetKey: string;
	name: string;
	dimensions: IReportDimensionRef[];
	grain: ReportSnapshotGrain;
	/** Measure keys. */
	measures: string[];
	refresh: ReportSnapshotRefresh;
	status: ReportSnapshotStatus;
	asOf?: Date;
	watermark?: string;
	lastError?: string;
	rowCount?: number;
}

/** The additive partials of one measure, from which sums, counts, averages, minimums and maximums are rebuilt. */
export interface IReportMeasurePartial {
	readonly sum?: string;
	readonly count?: number;
	readonly min?: ReportScalar;
	readonly max?: ReportScalar;
}

/** One aggregate row of a snapshot: a period, a combination of dimension values and a scope value. */
export interface IReportSnapshotRow extends IBasePerTenantAndOrganizationEntityModel {
	snapshotId: ID;
	periodKey: string;
	dimensionHash: string;
	dimensions: Readonly<Record<string, ReportScalar>>;
	/** The dataset's scope value of the rows (an employee, owner or team id), or `*` for a dataset without one. */
	scopeKey: string;
	measures: Readonly<Record<string, IReportMeasurePartial>>;
}

/** One definition of a schedule's pack. */
export interface IReportScheduleItem {
	readonly definitionKey: string;
	/** Values, or ranges relative to the run date. */
	readonly prompts?: Readonly<Record<string, ReportPromptValue>>;
	readonly formats: readonly ReportScheduleFormat[];
}

/** What a scheduled item is sent as: in the email body, or as a file. */
export enum ReportScheduleFormat {
	EMAIL_BODY = 'EMAIL_BODY',
	CSV = 'CSV',
	XLSX = 'XLSX',
	PDF = 'PDF'
}

export enum ReportRecipientKind {
	USER = 'USER',
	TEAM = 'TEAM',
	ROLE = 'ROLE',
	/** An address outside the tenant. */
	EMAIL = 'EMAIL'
}

export interface IReportScheduleRecipient {
	readonly kind: ReportRecipientKind;
	/** A user, team or role id, or an email address. */
	readonly key: string;
}

/** When a schedule runs: the platform's recurrence rule, at a time of day of the schedule's time zone. */
export interface IReportScheduleRecurrence {
	readonly rule: IRecurrenceRule;
	/** `HH:mm`. */
	readonly time: string;
}

/** Each internal recipient gets the pack with their own access, or every recipient gets the owner's. */
export enum ReportScheduleDeliveryMode {
	PER_RECIPIENT = 'PER_RECIPIENT',
	OWNER = 'OWNER'
}

/** Whether an assistant writes a commentary, and whether the owner reviews it before it goes. */
export enum ReportScheduleCommentary {
	OFF = 'OFF',
	ON = 'ON',
	REVIEW = 'REVIEW'
}

export enum ReportScheduleStatus {
	ACTIVE = 'ACTIVE',
	PAUSED = 'PAUSED'
}

/** When and to whom a pack of definitions goes. */
export interface IReportSchedule extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	ownerUserId: ID;
	items: IReportScheduleItem[];
	recurrence: IReportScheduleRecurrence;
	timeZone: string;
	nextRunAt?: Date;
	lastRunAt?: Date;
	recipients: IReportScheduleRecipient[];
	deliveryMode: ReportScheduleDeliveryMode;
	skipWhenEmpty: boolean;
	rowLimit?: number;
	introduction?: string;
	commentary: ReportScheduleCommentary;
	status: ReportScheduleStatus;
	consecutiveFailures: number;
	pausedReason?: string;
}

export enum ReportScheduleRunStatus {
	RUNNING = 'RUNNING',
	AWAITING_REVIEW = 'AWAITING_REVIEW',
	SENT = 'SENT',
	PARTIAL = 'PARTIAL',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED'
}

/** One period of a schedule, claimed once however often it is retried. */
export interface IReportScheduleRun extends IBasePerTenantAndOrganizationEntityModel {
	scheduleId: ID;
	periodKey: string;
	status: ReportScheduleRunStatus;
	/** The measured value of a conditional schedule. */
	conditionValue?: ReportCellValue;
	commentary?: string;
	approvedByUserId?: ID;
	fileIds: ID[];
	operationId?: ID;
	finishedAt?: Date;
}

export enum ReportDeliveryRecipientKind {
	USER = 'USER',
	EMAIL = 'EMAIL'
}

export enum ReportDeliveryChannel {
	EMAIL = 'EMAIL',
	INBOX = 'INBOX'
}

export enum ReportDeliveryStatus {
	SENT = 'SENT',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED'
}

/** The outcome of one recipient on one channel for one period of a schedule. */
export interface IReportDelivery extends IBasePerTenantAndOrganizationEntityModel {
	scheduleRunId: ID;
	recipientKind: ReportDeliveryRecipientKind;
	recipientKey: string;
	channel: ReportDeliveryChannel;
	status: ReportDeliveryStatus;
	reason?: string;
	inboxItemId?: ID;
	emailSentId?: ID;
	sentAt?: Date;
}

/** What the report builder adds to a dashboard. */
export interface IReportDashboardSetting extends IBasePerTenantAndOrganizationEntityModel {
	dashboardId: ID;
	filterBar: IReportFilterBarItem[];
	crossFilter: boolean;
	refreshSeconds?: number;
	/** The template the dashboard was copied from, at its version then. */
	templateKey?: string;
	templateVersion?: number;
	wallDisplay: boolean;
}

/** A reader's own arrangement of a shared dashboard. */
export interface IReportDashboardUserLayout extends IBasePerTenantAndOrganizationEntityModel {
	dashboardId: ID;
	userId: ID;
	hiddenWidgetIds: ID[];
	positions: Readonly<Record<ID, IReportCardPosition>>;
}

/** The default dashboard of a role; a user's own default dashboard wins over it. */
export interface IReportHome extends IBasePerTenantAndOrganizationEntityModel {
	roleId: ID;
	dashboardId: ID;
}

/* -------------------------------------------------------------------------------------------------
 * Runs, result pages and drill-down.
 * ---------------------------------------------------------------------------------------------- */

export enum ReportViewMode {
	TABLE = 'TABLE',
	PIVOT = 'PIVOT',
	CHART = 'CHART'
}

export interface IReportPageRequest {
	/** The cursor the previous page answered. */
	readonly cursor?: string;
	readonly limit?: number;
}

/** `POST .../definitions/:key/run`. */
export interface IReportRunRequest {
	readonly prompts?: Readonly<Record<string, ReportPromptValue>>;
	readonly page?: IReportPageRequest;
	readonly viewMode?: ReportViewMode;
	/** Runs in the background even when the run would be quick. */
	readonly background?: boolean;
	readonly source?: ReportRunSource;
}

/** A run continuing in the background: follow its operation, download its result when it is done. */
export interface IReportRunAccepted {
	readonly runId: ID;
	readonly operationId: ID;
}

/** A column of a result, labelled in the reader's language. */
export interface IReportResultColumn {
	readonly key: string;
	readonly label: string;
	readonly kind: ReportFieldKind;
	readonly format?: ReportValueFormat;
	readonly width?: number;
	readonly hidden?: boolean;
}

export enum ReportRowKind {
	ROW = 'ROW',
	SUBTOTAL = 'SUBTOTAL',
	TOTAL = 'TOTAL',
	/** The groups folded by a top N, a pivot column cap or a chart group limit. */
	OTHERS = 'OTHERS',
	/** A group smaller than the dataset's minimum group size. */
	SUPPRESSED = 'SUPPRESSED'
}

export interface IReportResultRow {
	readonly kind: ReportRowKind;
	/** 0 for a detail row or the grand total, the grouping level of a subtotal otherwise. */
	readonly level: number;
	readonly cells: Readonly<Record<string, ReportCellValue>>;
	/** The record the row reads, when it reads one. */
	readonly recordId?: ID;
	/** Drill tokens by column key. */
	readonly drill?: Readonly<Record<string, string>>;
}

/** A total of a column; money totals one entry per currency. */
export interface IReportTotal {
	readonly column: string;
	readonly value: ReportCellValue;
	readonly currency?: string;
}

/** A formula that failed: its cells are empty, and it is listed once per run. */
export interface IReportFormulaError {
	readonly column: string;
	readonly message: string;
	readonly rows: number;
}

export enum ReportResultSource {
	LIVE = 'LIVE',
	SNAPSHOT = 'SNAPSHOT'
}

/** One page of a result. */
export interface IReportResultPage {
	readonly definitionKey?: string;
	readonly definitionVersion?: number;
	readonly columns: readonly IReportResultColumn[];
	readonly rows: readonly IReportResultRow[];
	readonly totals: readonly IReportTotal[];
	/** The cursor of the next page, or null on the last one. */
	readonly nextCursor: string | null;
	readonly computedAt: string;
	readonly source: ReportResultSource;
	/** For a snapshot answer, the time its figures are as of. */
	readonly asOf?: string;
	/** Columns the reader may not see, removed before the run. */
	readonly hiddenColumns: readonly string[];
	readonly formulaErrors: readonly IReportFormulaError[];
	/** The currency pairs without a rate, named instead of totalled. */
	readonly missingRates?: readonly string[];
	/** Items of the definition that no longer exist; the rest ran. */
	readonly invalidItems?: readonly IReportDocumentProblem[];
}

/** What a drill token carries, signed by the server so a reader cannot widen it. */
export interface IReportDrillTokenPayload {
	readonly definitionKey: string;
	readonly definitionVersion: number;
	readonly datasetKey: string;
	readonly prompts: Readonly<Record<string, ReportPromptValue>>;
	readonly column: string;
	/** The dimension values of the cell, the row or the chart point. */
	readonly cell: Readonly<Record<string, ReportScalar>>;
	readonly accessHash: string;
	readonly issuedAt: string;
}

/** `POST .../drill`. */
export interface IReportDrillRequest {
	readonly token: string;
	readonly limit?: number;
}

/** The records behind a figure: a filter over a record type with the link of its list, or provider rows. */
export interface IReportDrillResult {
	readonly recordType?: string;
	readonly filter?: IReportFilterGroup;
	readonly viewLink?: string;
	readonly rows?: readonly IReportProviderRow[];
	/** True when the group is below the dataset's minimum group size for this reader. */
	readonly suppressed?: boolean;
}

/* -------------------------------------------------------------------------------------------------
 * Providers of computed datasets, and the access every run carries.
 * ---------------------------------------------------------------------------------------------- */

/** A reader's record rule for a record type, as conditions a provider adds to its query. */
export interface IReportRecordRule {
	readonly recordType: string;
	readonly filter: IReportFilterGroup;
}

/** What a reader may read, built by the engine for every run. */
export interface IReportAccessContext {
	readonly tenantId: ID;
	readonly userId: ID;
	readonly employeeId?: ID;
	readonly organizationIds: readonly ID[];
	/** True when the reader reads every scope value of the dataset; `scopeValues` is then empty. */
	readonly allScopeValues: boolean;
	readonly scopeValues: readonly string[];
	/** Applied before any grouping by a provider that declares `appliesRecordRules`. */
	readonly recordRules: readonly IReportRecordRule[];
	/** Fields removed for the reader before the run. */
	readonly maskedFields: readonly string[];
	/** The same for every reader with the same access, so caches and runs can be keyed by it. */
	readonly accessHash: string;
}

export interface IReportProviderContext {
	readonly access: IReportAccessContext;
	readonly language: string;
	readonly timeZone: string;
	readonly now: Date;
	readonly signal?: AbortSignal;
}

/** One slice of a partitioned background run. */
export interface IReportPartition {
	readonly key: string;
	readonly values: Readonly<Record<string, ReportScalar>>;
}

/** What the engine asks a provider for. */
export interface IReportProviderQuery {
	readonly datasetKey: string;
	readonly parameters: Readonly<Record<string, ReportPromptValue>>;
	readonly fields: readonly string[];
	readonly filters?: IReportFilterGroup;
	readonly sort?: readonly IReportSort[];
	readonly page?: IReportPageRequest;
	readonly partition?: IReportPartition;
}

/** A query a provider groups itself. */
export interface IReportAggregateQuery extends IReportProviderQuery {
	readonly dimensions: readonly IReportDimensionRef[];
	/** Measure keys. */
	readonly measures: readonly string[];
}

/** One row a provider answers; the record id lets the engine drop rows a record rule denies. */
export interface IReportProviderRow {
	readonly recordId?: ID;
	readonly values: Readonly<Record<string, ReportCellValue>>;
}

export interface IReportProviderPage {
	readonly rows: readonly IReportProviderRow[];
	readonly nextCursor?: string | null;
}

export interface IReportEstimate {
	readonly rows: number;
	readonly durationMs?: number;
}

/** The semantic layer of a dataset as a provider describes it for a reader. */
export interface IReportDatasetDescription {
	readonly parameters: readonly IReportParameterDeclaration[];
	readonly fields: readonly IReportFieldDeclaration[];
	readonly measures: readonly IReportMeasureDeclaration[];
	readonly dimensions: readonly IReportDimensionDeclaration[];
}

/**
 * Computes the rows of a dataset. A provider filters by `ctx.access.organizationIds` and `ctx.access.scopeValues`,
 * and by `ctx.access.recordRules` before any grouping once it declares `appliesRecordRules`; the engine applies
 * masks, sensitive columns and group sizes itself afterwards.
 */
export interface IReportDatasetProvider {
	readonly appliesRecordRules?: boolean;
	describe(ctx: IReportProviderContext): Promise<IReportDatasetDescription>;
	run(
		query: IReportProviderQuery,
		ctx: IReportProviderContext
	): Promise<IReportProviderPage> | AsyncIterable<IReportProviderRow>;
	aggregate?(query: IReportAggregateQuery, ctx: IReportProviderContext): Promise<IReportProviderPage>;
	drill?(payload: IReportDrillTokenPayload, ctx: IReportProviderContext): Promise<IReportDrillResult>;
	partitions?(query: IReportProviderQuery, ctx: IReportProviderContext): Promise<IReportPartition[]>;
	estimate?(query: IReportProviderQuery, ctx: IReportProviderContext): Promise<IReportEstimate>;
}

/** The class of a provider; the report builder resolves it from the plugin's module. */
export type ReportDatasetProviderType = new (...args: never[]) => IReportDatasetProvider;

/* -------------------------------------------------------------------------------------------------
 * Ports the report builder provides when it is loaded. Consumers inject them with `@Optional() @Inject(...)`:
 * when the report builder is off they are absent, and the consumer keeps its own fallback.
 * ---------------------------------------------------------------------------------------------- */

/** The person a port call runs for. */
export interface IReportViewer {
	readonly tenantId: ID;
	readonly userId: ID;
	readonly organizationId?: ID;
	readonly language?: string;
	readonly timeZone?: string;
}

export interface IReportRunsOptions {
	readonly mode: ReportRunMode;
	/** For an export, the file format. */
	readonly format?: ReportExportFormat;
	readonly source?: ReportRunSource;
	readonly page?: IReportPageRequest;
}

/** A page for a live run, a file for an export, or an operation for a run that went to the background. */
export type ReportRunsResult =
	| { readonly kind: 'page'; readonly page: IReportResultPage }
	| { readonly kind: 'file'; readonly fileId: ID; readonly format: ReportExportFormat }
	| { readonly kind: 'operation'; readonly run: IReportRunAccepted };

/** Runs a definition for a viewer, with the viewer's access. */
export interface IReportRuns {
	run(
		definitionKey: string,
		prompts: Readonly<Record<string, ReportPromptValue>>,
		viewer: IReportViewer,
		options: IReportRunsOptions
	): Promise<ReportRunsResult>;
}

/** A card to render: a widget of a dashboard, or a definition and a visual. */
export interface IReportCardRef {
	readonly definitionKey: string;
	readonly visual: ReportCardVisual;
	readonly prompts?: Readonly<Record<string, ReportPromptValue>>;
	readonly widgetId?: ID;
}

export type ReportCardRenderFormat = 'data' | 'html';

export type ReportCardRender =
	{ readonly format: 'data'; readonly page: IReportResultPage } | { readonly format: 'html'; readonly html: string };

/** Renders a card with the viewer's access, as data or as HTML for an email or a digest. */
export interface IReportCards {
	render(
		card: IReportCardRef,
		viewer: IReportViewer,
		options: { readonly format: ReportCardRenderFormat }
	): Promise<ReportCardRender>;
}

/** A saved view, as the report builder reads it to save it as a report or to draw its cards. */
export interface IRecordViewReportSource {
	readonly recordType: string;
	readonly viewId?: ID;
	readonly filters?: IReportFilterGroup;
	readonly columns?: readonly string[];
	readonly grouping?: readonly IReportDimensionRef[];
	readonly measures?: readonly IReportMeasureDeclaration[];
}

/** How a saved view is pinned to a dashboard. */
export type RecordViewPinKind = 'table' | 'chart' | 'metric';

/** What saved views call to become reports and cards. */
export interface IRecordViewsReports {
	saveAsReport(source: IRecordViewReportSource, viewer: IReportViewer): Promise<IReportDefinition>;
	cardsFor(
		recordType: string,
		filters: IReportFilterGroup | undefined,
		viewer: IReportViewer
	): Promise<IReportCard[]>;
	pinToDashboard(
		source: IRecordViewReportSource,
		dashboardId: ID,
		kind: RecordViewPinKind,
		viewer: IReportViewer
	): Promise<ID>;
}

export const REPORT_RUNS = 'REPORT_RUNS';
export const REPORT_CARDS = 'REPORT_CARDS';
export const RECORD_VIEWS_REPORTS = 'RECORD_VIEWS_REPORTS';
