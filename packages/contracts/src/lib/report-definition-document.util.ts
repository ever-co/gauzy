import {
	IReportDocumentProblem,
	REPORT_BUILDER_LIMITS,
	REPORT_DEFINITION_DOCUMENT_VERSION,
	ReportAggregate,
	ReportChartKind,
	ReportComparisonDisplay,
	ReportComparisonKind,
	ReportDateGrain,
	ReportDatePreset,
	ReportDocumentProblemCode,
	ReportFilterMatch,
	ReportFilterOperator,
	ReportFormattingOperator,
	ReportFormattingStyle,
	ReportFormattingTarget,
	ReportParameterKind,
	ReportRateDate,
	ReportRelativeDirection,
	ReportSortDirection,
	ReportTopNDirection,
	ReportValueFormat,
	ReportViewerReference
} from './report-builder.model';

type DocumentMembers = Record<string, unknown>;

/** The operators that compare with no operand. */
const OPERATORS_WITHOUT_OPERAND: readonly unknown[] = [
	ReportFilterOperator.IS_EMPTY,
	ReportFilterOperator.IS_NOT_EMPTY
];

/** The operators whose literal operand is a list. */
const LIST_OPERATORS: readonly unknown[] = [ReportFilterOperator.IN, ReportFilterOperator.NOT_IN];

/** The aggregates that read a field; `COUNT` without a field counts rows. */
const FIELD_AGGREGATES: readonly unknown[] = [
	ReportAggregate.DISTINCT_COUNT,
	ReportAggregate.SUM,
	ReportAggregate.AVERAGE,
	ReportAggregate.MINIMUM,
	ReportAggregate.MAXIMUM
];

/** A character PostgreSQL cannot store in a text column, so no key column holds one. */
const NUL = '\u0000';

/** The operand members of a filter condition; a condition sets exactly one of them. */
const OPERAND_MEMBERS = ['value', 'prompt', 'reference', 'relative'] as const;

/**
 * Checks the shape of a report definition document: required members, the type of every member the contract
 * declares (flags, texts, plain values, date and number ranges, prompt values per prompt kind), known values, caps,
 * unique keys and the references between its own parts (a sort or a chart category naming a column, pivot values,
 * chart series, a top N or a formatting rule naming a measure column, a filter naming a prompt). It does not read the dataset: whether a field or a measure exists there is checked when the document is
 * saved and run against the dataset the reader may use.
 *
 * @param document A parsed document, as stored or as sent by a client.
 * @returns Every problem found, in document order; empty when the document is well formed.
 */
export function validateReportDefinitionDocument(document: unknown): IReportDocumentProblem[] {
	const checker = new ReportDocumentChecker();
	checker.checkDocument(document);
	return checker.problems;
}

class ReportDocumentChecker {
	readonly problems: IReportDocumentProblem[] = [];

	private readonly columnKeys = new Set<string>();
	/** The columns that read a field or a formula, which a measure list or a rule on a measure cannot name. */
	private readonly otherThanMeasureColumnKeys = new Set<string>();
	private readonly promptKeys = new Set<string>();
	private readonly formulaKeys = new Set<string>();
	private readonly measureKeys = new Set<string>();

	checkDocument(document: unknown): void {
		if (!isMembers(document)) {
			this.report('', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const isReadable = this.checkSchemaVersion(document['schemaVersion']);
		if (!isReadable) {
			return;
		}
		this.checkKey('datasetKey', document['datasetKey']);
		this.checkParameters(document['parameters']);
		this.checkList('prompts', document['prompts'], false, (path, prompt) => this.checkPrompt(path, prompt));
		this.checkList('formulas', document['formulas'], false, (path, formula) => this.checkFormula(path, formula));
		this.checkList('measures', document['measures'], false, (path, measure) => this.checkMeasure(path, measure));
		this.checkList('columns', document['columns'], true, (path, column) => this.checkColumn(path, column));
		this.checkFilters(document['filters']);
		this.checkGrouping(document['grouping']);
		this.checkPivot(document['pivot']);
		this.checkList('sort', document['sort'], false, (path, sort) => this.checkSort(path, sort));
		this.checkLimit(document['limit']);
		this.checkTopN(document['topN']);
		this.checkComparison(document['comparison']);
		this.checkCurrency(document['currency']);
		this.checkList('formatting', document['formatting'], false, (path, rule) =>
			this.checkFormattingRule(path, rule)
		);
		this.checkChart(document['chart']);
		this.checkPrint(document['print']);
	}

	/** @returns False for a document of a later release, whose members this release cannot judge. */
	private checkSchemaVersion(version: unknown): boolean {
		if (version === undefined) {
			this.report('schemaVersion', ReportDocumentProblemCode.REQUIRED);
			return true;
		}
		if (!isPositiveInteger(version)) {
			this.report('schemaVersion', ReportDocumentProblemCode.INVALID_TYPE);
			return true;
		}
		if (version > REPORT_DEFINITION_DOCUMENT_VERSION) {
			this.report('schemaVersion', ReportDocumentProblemCode.UNSUPPORTED_VERSION);
			return false;
		}
		return true;
	}

	private checkParameters(parameters: unknown): void {
		if (parameters === undefined) {
			return;
		}
		if (!isMembers(parameters)) {
			this.report('parameters', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		for (const [key, value] of Object.entries(parameters)) {
			this.checkAnyPromptValue(join('parameters', key), value);
		}
	}

	private checkPrompt(path: string, prompt: DocumentMembers): void {
		const kind = prompt['kind'];
		this.checkUniqueKey(path, prompt['key'], this.promptKeys);
		this.checkLabels(path, prompt['labels']);
		this.checkEnum(join(path, 'kind'), kind, ReportParameterKind, true);
		this.checkOptionalBoolean(join(path, 'required'), prompt['required']);
		this.checkPromptValues(join(path, 'values'), kind, prompt['values']);
		this.checkStringWhen(join(path, 'recordType'), prompt['recordType'], kind === ReportParameterKind.REFERENCE);
		this.checkPromptValue(join(path, 'default'), kind, prompt['default']);
		this.checkEnumList(join(path, 'presets'), prompt['presets'], ReportDatePreset);
	}

	/** The values a prompt offers: required for a list prompt, plain values whenever they are given. */
	private checkPromptValues(path: string, kind: unknown, values: unknown): void {
		const isListPrompt = kind === ReportParameterKind.LIST;
		if (isListPrompt) {
			this.checkRequiredArray(path, values);
		}
		if (Array.isArray(values)) {
			this.checkScalarList(path, values);
			return;
		}
		if (isListPrompt) {
			return;
		}
		if (values !== undefined) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	/** A prompt value as the prompt's kind reads it; a prompt of an unknown kind is reported on its kind. */
	private checkPromptValue(path: string, kind: unknown, value: unknown): void {
		if (value === undefined) {
			return;
		}
		if (kind === ReportParameterKind.DATE_RANGE) {
			this.checkDateRange(path, value);
			return;
		}
		if (kind === ReportParameterKind.NUMBER_RANGE) {
			this.checkNumberRange(path, value);
			return;
		}
		if (kind === ReportParameterKind.BOOLEAN) {
			this.checkOptionalBoolean(path, value);
			return;
		}
		if (kind === ReportParameterKind.TEXT) {
			this.checkType(path, typeof value === 'string');
			return;
		}
		if (kind === ReportParameterKind.REFERENCE) {
			this.checkTextOrTextList(path, value);
			return;
		}
		if (kind === ReportParameterKind.LIST) {
			this.checkScalarOrScalarList(path, value);
		}
	}

	/** A value of a parameter, whose kind the dataset declares: a plain value, a list of them, or a range. */
	private checkAnyPromptValue(path: string, value: unknown): void {
		if (!isMembers(value)) {
			this.checkScalarOrScalarList(path, value);
			return;
		}
		const isNumberRange = 'min' in value || 'max' in value;
		if (isNumberRange) {
			this.checkNumberRange(path, value);
			return;
		}
		this.checkDateRange(path, value);
	}

	/** Calendar days or a preset, never both; a range that bounds nothing is not a range. */
	private checkDateRange(path: string, range: unknown): void {
		if (!isMembers(range)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const from = range['from'];
		const to = range['to'];
		const preset = range['preset'];
		const hasDays = from !== undefined || to !== undefined;
		const hasPreset = preset !== undefined;
		if (!hasDays && !hasPreset) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkCalendarDay(join(path, 'from'), from);
		this.checkCalendarDay(join(path, 'to'), to);
		this.checkEnum(join(path, 'preset'), preset, ReportDatePreset, false);
		if (hasDays && hasPreset) {
			this.report(path, ReportDocumentProblemCode.CONFLICT);
			return;
		}
		const hasBothDays = isCalendarDay(from) && isCalendarDay(to);
		if (hasBothDays) {
			this.checkOrder(path, String(from) <= String(to));
		}
	}

	/** Open on the side of a missing bound; a range that bounds nothing is not a range. */
	private checkNumberRange(path: string, range: unknown): void {
		if (!isMembers(range)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const min = range['min'];
		const max = range['max'];
		const hasBound = min !== undefined || max !== undefined;
		if (!hasBound) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkOptionalNumber(join(path, 'min'), min);
		this.checkOptionalNumber(join(path, 'max'), max);
		const hasBothBounds = isFiniteNumber(min) && isFiniteNumber(max);
		if (hasBothBounds) {
			this.checkOrder(path, Number(min) <= Number(max));
		}
	}

	private checkOrder(path: string, isInOrder: boolean): void {
		if (!isInOrder) {
			this.report(path, ReportDocumentProblemCode.OUT_OF_RANGE);
		}
	}

	private checkCalendarDay(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		this.checkType(path, isCalendarDay(value));
	}

	private checkFormula(path: string, formula: DocumentMembers): void {
		this.checkUniqueKey(path, formula['key'], this.formulaKeys);
		this.checkLabels(path, formula['labels']);
		this.checkRequiredString(join(path, 'expression'), formula['expression']);
		this.checkEnum(join(path, 'format'), formula['format'], ReportValueFormat, false);
	}

	private checkMeasure(path: string, measure: DocumentMembers): void {
		this.checkUniqueKey(path, measure['key'], this.measureKeys);
		this.checkLabels(path, measure['labels']);
		this.checkEnum(join(path, 'aggregate'), measure['aggregate'], ReportAggregate, true);
		this.checkOptionalText(join(path, 'description'), measure['description']);
		const readsField = FIELD_AGGREGATES.includes(measure['aggregate']);
		this.checkStringWhen(join(path, 'field'), measure['field'], readsField);
		const isRatio = measure['aggregate'] === ReportAggregate.RATIO;
		this.checkStringWhen(join(path, 'numerator'), measure['numerator'], isRatio);
		this.checkStringWhen(join(path, 'denominator'), measure['denominator'], isRatio);
		const isFormula = measure['aggregate'] === ReportAggregate.FORMULA;
		this.checkStringWhen(join(path, 'expression'), measure['expression'], isFormula);
		this.checkEnum(join(path, 'format'), measure['format'], ReportValueFormat, false);
	}

	private checkColumn(path: string, column: DocumentMembers): void {
		const isNewColumn = this.checkUniqueKey(path, column['key'], this.columnKeys);
		this.checkLabels(path, column['labels']);
		const sources = [column['field'], column['measure'], column['formula']].filter(
			(source) => source !== undefined
		);
		if (sources.length !== 1) {
			this.report(path, ReportDocumentProblemCode.CONFLICT);
		}
		const readsOtherThanMeasure = column['measure'] === undefined && sources.length > 0;
		if (isNewColumn && readsOtherThanMeasure) {
			this.otherThanMeasureColumnKeys.add(String(column['key']));
		}
		this.checkOptionalString(join(path, 'field'), column['field']);
		this.checkOptionalString(join(path, 'measure'), column['measure']);
		this.checkReference(join(path, 'formula'), column['formula'], this.formulaKeys);
		this.checkEnum(join(path, 'format'), column['format'], ReportValueFormat, false);
		this.checkOptionalPositiveInteger(join(path, 'width'), column['width']);
		this.checkOptionalBoolean(join(path, 'hidden'), column['hidden']);
		this.checkMeasureFlag(join(path, 'runningTotal'), column['runningTotal'], readsOtherThanMeasure);
		this.checkMeasureFlag(join(path, 'shareOfTotal'), column['shareOfTotal'], readsOtherThanMeasure);
	}

	/** A flag that works on the measure a column shows, so a column of a field or a formula cannot turn it on. */
	private checkMeasureFlag(path: string, flag: unknown, readsOtherThanMeasure: boolean): void {
		this.checkOptionalBoolean(path, flag);
		const isOnWithoutMeasure = flag === true && readsOtherThanMeasure;
		if (isOnWithoutMeasure) {
			this.report(path, ReportDocumentProblemCode.CONFLICT);
		}
	}

	private checkFilters(filters: unknown): void {
		if (filters === undefined) {
			return;
		}
		this.checkFilterGroup('filters', filters, 0);
	}

	private checkFilterGroup(path: string, group: unknown, depth: number): void {
		if (!isMembers(group)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		if (depth > REPORT_BUILDER_LIMITS.filterNestingLevels) {
			this.report(path, ReportDocumentProblemCode.OUT_OF_RANGE);
			return;
		}
		this.checkEnum(join(path, 'match'), group['match'], ReportFilterMatch, true);
		this.checkOptionalBoolean(join(path, 'negate'), group['negate']);
		const conditionsPath = join(path, 'conditions');
		const conditions = group['conditions'];
		if (!Array.isArray(conditions)) {
			this.report(conditionsPath, problemOfMissingOrWrong(conditions));
			return;
		}
		conditions.forEach((node, index) => this.checkFilterNode(join(conditionsPath, index), node, depth));
	}

	private checkFilterNode(path: string, node: unknown, depth: number): void {
		const isGroup = isMembers(node) && 'conditions' in node;
		if (isGroup) {
			this.checkFilterGroup(path, node, depth + 1);
			return;
		}
		this.checkFilterCondition(path, node);
	}

	private checkFilterCondition(path: string, condition: unknown): void {
		if (!isMembers(condition)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkRequiredString(join(path, 'field'), condition['field']);
		const operatorIsKnown = this.checkEnum(
			join(path, 'operator'),
			condition['operator'],
			ReportFilterOperator,
			true
		);
		this.checkReference(join(path, 'prompt'), condition['prompt'], this.promptKeys);
		this.checkEnum(join(path, 'reference'), condition['reference'], ReportViewerReference, false);
		this.checkRelativeDate(join(path, 'relative'), condition['relative']);
		if (operatorIsKnown) {
			this.checkOperand(path, condition);
		}
	}

	private checkOperand(path: string, condition: DocumentMembers): void {
		const operands = OPERAND_MEMBERS.filter((member) => condition[member] !== undefined);
		const takesNoOperand = OPERATORS_WITHOUT_OPERAND.includes(condition['operator']);
		if (takesNoOperand) {
			if (operands.length > 0) {
				this.report(path, ReportDocumentProblemCode.CONFLICT);
			}
			return;
		}
		const isRelative = condition['operator'] === ReportFilterOperator.RELATIVE;
		if (isRelative) {
			this.checkRelativeOperand(path, condition, operands.length);
			return;
		}
		if (operands.length === 0) {
			this.report(join(path, 'value'), ReportDocumentProblemCode.REQUIRED);
			return;
		}
		const setsRelative = condition['relative'] !== undefined;
		const hasSeveralOperands = operands.length > 1;
		if (hasSeveralOperands || setsRelative) {
			this.report(path, ReportDocumentProblemCode.CONFLICT);
			return;
		}
		this.checkLiteralOperand(join(path, 'value'), condition['operator'], condition['value']);
	}

	private checkRelativeOperand(path: string, condition: DocumentMembers, operandCount: number): void {
		if (condition['relative'] === undefined) {
			this.report(join(path, 'relative'), ReportDocumentProblemCode.REQUIRED);
			return;
		}
		if (operandCount > 1) {
			this.report(path, ReportDocumentProblemCode.CONFLICT);
		}
	}

	private checkLiteralOperand(path: string, operator: unknown, value: unknown): void {
		if (value === undefined) {
			return;
		}
		if (LIST_OPERATORS.includes(operator)) {
			this.checkScalarList(path, value);
			return;
		}
		if (operator === ReportFilterOperator.BETWEEN) {
			this.checkBounds(path, value);
			return;
		}
		if (!isScalar(value)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	private checkScalarList(path: string, value: unknown): void {
		if (!Array.isArray(value)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		if (!value.every(isScalar)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	private checkBounds(path: string, value: unknown): void {
		this.checkScalarList(path, value);
		const isPair = Array.isArray(value) && value.length === 2;
		if (Array.isArray(value) && !isPair) {
			this.report(path, ReportDocumentProblemCode.OUT_OF_RANGE);
		}
	}

	private checkRelativeDate(path: string, relative: unknown): void {
		if (relative === undefined) {
			return;
		}
		if (!isMembers(relative)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkEnum(join(path, 'unit'), relative['unit'], ReportDateGrain, true);
		this.checkEnum(join(path, 'direction'), relative['direction'], ReportRelativeDirection, true);
		const reachesAway = relative['direction'] !== ReportRelativeDirection.CURRENT;
		if (reachesAway) {
			this.checkRequiredPositiveInteger(join(path, 'amount'), relative['amount']);
			return;
		}
		this.checkOptionalPositiveInteger(join(path, 'amount'), relative['amount']);
	}

	private checkGrouping(grouping: unknown): void {
		if (grouping === undefined) {
			return;
		}
		if (!isMembers(grouping)) {
			this.report('grouping', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkDimensionList('grouping.dimensions', grouping['dimensions'], REPORT_BUILDER_LIMITS.groupingLevels);
		this.checkOptionalBoolean('grouping.subtotals', grouping['subtotals']);
		this.checkOptionalBoolean('grouping.grandTotal', grouping['grandTotal']);
	}

	private checkPivot(pivot: unknown): void {
		if (pivot === undefined) {
			return;
		}
		if (!isMembers(pivot)) {
			this.report('pivot', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkDimensionList('pivot.rows', pivot['rows'], REPORT_BUILDER_LIMITS.pivotRowDimensions);
		this.checkDimensionList('pivot.columns', pivot['columns'], REPORT_BUILDER_LIMITS.pivotColumnDimensions);
		this.checkMeasureColumnReferences('pivot.values', pivot['values']);
		this.checkOptionalBoolean('pivot.rowTotals', pivot['rowTotals']);
		this.checkOptionalBoolean('pivot.columnTotals', pivot['columnTotals']);
	}

	private checkDimensionList(path: string, dimensions: unknown, max: number): void {
		if (!Array.isArray(dimensions)) {
			this.report(path, problemOfMissingOrWrong(dimensions));
			return;
		}
		if (dimensions.length === 0) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return;
		}
		if (dimensions.length > max) {
			this.report(path, ReportDocumentProblemCode.OUT_OF_RANGE);
		}
		dimensions.forEach((dimension, index) => this.checkDimensionRef(join(path, index), dimension));
	}

	private checkDimensionRef(path: string, dimension: unknown): void {
		if (!isMembers(dimension)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkRequiredString(join(path, 'dimension'), dimension['dimension']);
		this.checkEnum(join(path, 'grain'), dimension['grain'], ReportDateGrain, false);
	}

	private checkMeasureColumnReferences(path: string, columns: unknown): void {
		if (!Array.isArray(columns)) {
			this.report(path, problemOfMissingOrWrong(columns));
			return;
		}
		if (columns.length === 0) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return;
		}
		columns.forEach((column, index) => this.checkMeasureColumnReference(join(path, index), column));
	}

	/** A reference to a column that shows a measure; a column of a field or a formula is not one. */
	private checkMeasureColumnReference(path: string, reference: unknown): void {
		const namesColumn = this.checkRequiredReference(path, reference, this.columnKeys);
		if (!namesColumn) {
			return;
		}
		if (this.otherThanMeasureColumnKeys.has(String(reference))) {
			this.report(path, ReportDocumentProblemCode.UNKNOWN_REFERENCE);
		}
	}

	private checkSort(path: string, sort: DocumentMembers): void {
		this.checkRequiredReference(join(path, 'column'), sort['column'], this.columnKeys);
		this.checkEnum(join(path, 'direction'), sort['direction'], ReportSortDirection, true);
	}

	private checkLimit(limit: unknown): void {
		if (limit === undefined) {
			return;
		}
		if (!isPositiveInteger(limit)) {
			this.report('limit', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		if (limit > REPORT_BUILDER_LIMITS.exportRows) {
			this.report('limit', ReportDocumentProblemCode.OUT_OF_RANGE);
		}
	}

	private checkTopN(topN: unknown): void {
		if (topN === undefined) {
			return;
		}
		if (!isMembers(topN)) {
			this.report('topN', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkMeasureColumnReference('topN.column', topN['column']);
		this.checkRequiredPositiveInteger('topN.count', topN['count']);
		this.checkEnum('topN.direction', topN['direction'], ReportTopNDirection, true);
	}

	private checkComparison(comparison: unknown): void {
		if (comparison === undefined) {
			return;
		}
		if (!isMembers(comparison)) {
			this.report('comparison', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkEnum('comparison.kind', comparison['kind'], ReportComparisonKind, true);
		this.checkRequiredString('comparison.dimension', comparison['dimension']);
		this.checkComparisonRange(comparison['kind'] === ReportComparisonKind.FIXED_RANGE, comparison['range']);
		this.checkRequiredArray('comparison.display', comparison['display']);
		this.checkEnumList('comparison.display', comparison['display'], ReportComparisonDisplay);
	}

	/** Required for a fixed range comparison, and a date range whenever it is given. */
	private checkComparisonRange(needsRange: boolean, range: unknown): void {
		if (range !== undefined) {
			this.checkDateRange('comparison.range', range);
			return;
		}
		if (needsRange) {
			this.report('comparison.range', ReportDocumentProblemCode.REQUIRED);
		}
	}

	private checkCurrency(currency: unknown): void {
		if (currency === undefined) {
			return;
		}
		if (!isMembers(currency)) {
			this.report('currency', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkOptionalString('currency.convertTo', currency['convertTo']);
		this.checkEnum('currency.rateDate', currency['rateDate'], ReportRateDate, false);
	}

	private checkFormattingRule(path: string, rule: DocumentMembers): void {
		this.checkMeasureColumnReference(join(path, 'column'), rule['column']);
		const operatorIsKnown = this.checkEnum(
			join(path, 'operator'),
			rule['operator'],
			ReportFormattingOperator,
			true
		);
		this.checkEnum(join(path, 'style'), rule['style'], ReportFormattingStyle, true);
		this.checkEnum(join(path, 'target'), rule['target'], ReportFormattingTarget, false);
		if (operatorIsKnown) {
			this.checkFormattingOperand(path, rule);
		}
	}

	private checkFormattingOperand(path: string, rule: DocumentMembers): void {
		const valuePath = join(path, 'value');
		if (rule['operator'] === ReportFormattingOperator.TOP_N) {
			this.checkRequiredPositiveInteger(join(path, 'count'), rule['count']);
			this.checkOptionalNumberOrNumbers(valuePath, rule['value']);
			return;
		}
		this.checkOptionalPositiveInteger(join(path, 'count'), rule['count']);
		if (rule['operator'] === ReportFormattingOperator.BETWEEN) {
			this.checkNumberPair(valuePath, rule['value']);
			return;
		}
		if (rule['value'] === undefined) {
			this.report(valuePath, ReportDocumentProblemCode.REQUIRED);
			return;
		}
		if (!isFiniteNumber(rule['value'])) {
			this.report(valuePath, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	private checkOptionalNumberOrNumbers(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		if (Array.isArray(value)) {
			this.checkType(path, value.every(isFiniteNumber));
			return;
		}
		this.checkType(path, isFiniteNumber(value));
	}

	private checkNumberPair(path: string, value: unknown): void {
		if (value === undefined) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return;
		}
		const isNumberList = Array.isArray(value) && value.every(isFiniteNumber);
		if (!isNumberList) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		if (value.length !== 2) {
			this.report(path, ReportDocumentProblemCode.OUT_OF_RANGE);
		}
	}

	private checkChart(chart: unknown): void {
		if (chart === undefined) {
			return;
		}
		if (!isMembers(chart)) {
			this.report('chart', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkEnum('chart.kind', chart['kind'], ReportChartKind, true);
		this.checkReference('chart.category', chart['category'], this.columnKeys);
		this.checkMeasureColumnReferences('chart.series', chart['series']);
		this.checkReference('chart.stackBy', chart['stackBy'], this.columnKeys);
		this.checkOptionalPositiveInteger('chart.groupLimit', chart['groupLimit']);
		this.checkOptionalBoolean('chart.valueLabels', chart['valueLabels']);
		this.checkLabelsAt('chart.categoryAxisTitle', chart['categoryAxisTitle']);
		this.checkLabelsAt('chart.valueAxisTitle', chart['valueAxisTitle']);
		this.checkOptionalNumber('chart.targetLine', chart['targetLine']);
		this.checkTimeAxis(chart['time']);
	}

	private checkTimeAxis(time: unknown): void {
		if (time === undefined) {
			return;
		}
		if (!isMembers(time)) {
			this.report('chart.time', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkEnum('chart.time.grain', time['grain'], ReportDateGrain, true);
		this.checkOptionalPositiveInteger('chart.time.lastPeriods', time['lastPeriods']);
		if (time['range'] !== undefined) {
			this.checkDateRange('chart.time.range', time['range']);
		}
		const setsBothSpans = time['lastPeriods'] !== undefined && time['range'] !== undefined;
		if (setsBothSpans) {
			this.report('chart.time', ReportDocumentProblemCode.CONFLICT);
		}
	}

	private checkPrint(print: unknown): void {
		if (print === undefined) {
			return;
		}
		if (!isMembers(print)) {
			this.report('print', ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		this.checkOptionalString('print.templateKey', print['templateKey']);
		this.checkOptionalString('print.letterheadKey', print['letterheadKey']);
	}

	/** Checks a list member: each entry must be an object, which `checkEntry` then checks. */
	private checkList(
		path: string,
		list: unknown,
		required: boolean,
		checkEntry: (entryPath: string, entry: DocumentMembers) => void
	): void {
		if (list === undefined) {
			if (required) {
				this.report(path, ReportDocumentProblemCode.REQUIRED);
			}
			return;
		}
		if (!Array.isArray(list)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const isEmptyRequiredList = required && list.length === 0;
		if (isEmptyRequiredList) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return;
		}
		list.forEach((entry, index) => this.checkListEntry(join(path, index), entry, checkEntry));
	}

	private checkListEntry(
		path: string,
		entry: unknown,
		checkEntry: (entryPath: string, entry: DocumentMembers) => void
	): void {
		if (!isMembers(entry)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		checkEntry(path, entry);
	}

	private checkKey(path: string, key: unknown): boolean {
		if (!this.checkRequiredString(path, key)) {
			return false;
		}
		const text = String(key);
		if (text.includes(NUL)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return false;
		}
		if (characterCount(text) > REPORT_BUILDER_LIMITS.keyLength) {
			this.report(path, ReportDocumentProblemCode.OUT_OF_RANGE);
			return false;
		}
		return true;
	}

	/** @returns Whether the key was valid and free, and is now taken. */
	private checkUniqueKey(path: string, key: unknown, taken: Set<string>): boolean {
		const keyPath = join(path, 'key');
		if (!this.checkKey(keyPath, key)) {
			return false;
		}
		const text = String(key);
		if (taken.has(text)) {
			this.report(keyPath, ReportDocumentProblemCode.DUPLICATE_KEY);
			return false;
		}
		taken.add(text);
		return true;
	}

	private checkLabels(path: string, labels: unknown): void {
		this.checkLabelsAt(join(path, 'labels'), labels);
	}

	/** Texts per language: an object whose every member is a text. */
	private checkLabelsAt(path: string, labels: unknown): void {
		if (labels === undefined) {
			return;
		}
		if (!isMembers(labels)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		const everyLabelIsText = Object.values(labels).every((label) => typeof label === 'string');
		this.checkType(path, everyLabelIsText);
	}

	/** @returns Whether the value is one of the enumeration's (an absent optional value passes). */
	private checkEnum(path: string, value: unknown, enumeration: object, required: boolean): boolean {
		if (value === undefined) {
			if (required) {
				this.report(path, ReportDocumentProblemCode.REQUIRED);
			}
			return false;
		}
		if (!Object.values(enumeration).includes(value)) {
			this.report(path, ReportDocumentProblemCode.UNKNOWN_VALUE);
			return false;
		}
		return true;
	}

	private checkEnumList(path: string, values: unknown, enumeration: object): void {
		if (values === undefined) {
			return;
		}
		if (!Array.isArray(values)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return;
		}
		values.forEach((value, index) => this.checkEnum(join(path, index), value, enumeration, true));
	}

	/** An optional reference must name one of `keys`. */
	private checkReference(path: string, reference: unknown, keys: ReadonlySet<string>): void {
		if (reference === undefined) {
			return;
		}
		this.checkRequiredReference(path, reference, keys);
	}

	/** @returns Whether the reference names one of `keys`. */
	private checkRequiredReference(path: string, reference: unknown, keys: ReadonlySet<string>): boolean {
		if (!this.checkRequiredString(path, reference)) {
			return false;
		}
		if (!keys.has(String(reference))) {
			this.report(path, ReportDocumentProblemCode.UNKNOWN_REFERENCE);
			return false;
		}
		return true;
	}

	/** @returns Whether the value is a non-empty string. */
	private checkRequiredString(path: string, value: unknown): boolean {
		if (value === undefined) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return false;
		}
		const isText = typeof value === 'string';
		if (!isText) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
			return false;
		}
		if (value.trim().length === 0) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return false;
		}
		return true;
	}

	private checkOptionalString(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		this.checkRequiredString(path, value);
	}

	/** Free text, which may be empty, unlike a key, a reference or an expression. */
	private checkOptionalText(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		this.checkType(path, typeof value === 'string');
	}

	/** A text that is required when `required` is true, and a text whenever it is given. */
	private checkStringWhen(path: string, value: unknown, required: boolean): void {
		if (required) {
			this.checkRequiredString(path, value);
			return;
		}
		this.checkOptionalString(path, value);
	}

	private checkOptionalNumber(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		this.checkType(path, isFiniteNumber(value));
	}

	private checkScalarOrScalarList(path: string, value: unknown): void {
		if (Array.isArray(value)) {
			this.checkScalarList(path, value);
			return;
		}
		this.checkType(path, isScalar(value));
	}

	private checkTextOrTextList(path: string, value: unknown): void {
		if (Array.isArray(value)) {
			this.checkType(
				path,
				value.every((entry) => typeof entry === 'string')
			);
			return;
		}
		this.checkType(path, typeof value === 'string');
	}

	/** Reports `INVALID_TYPE` unless the value was found of its declared type. */
	private checkType(path: string, isOfType: boolean): void {
		if (!isOfType) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	private checkOptionalBoolean(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		if (typeof value !== 'boolean') {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	private checkRequiredPositiveInteger(path: string, value: unknown): void {
		if (value === undefined) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
			return;
		}
		this.checkOptionalPositiveInteger(path, value);
	}

	private checkOptionalPositiveInteger(path: string, value: unknown): void {
		if (value === undefined) {
			return;
		}
		if (!isPositiveInteger(value)) {
			this.report(path, ReportDocumentProblemCode.INVALID_TYPE);
		}
	}

	private checkRequiredArray(path: string, value: unknown): void {
		if (!Array.isArray(value)) {
			this.report(path, problemOfMissingOrWrong(value));
			return;
		}
		if (value.length === 0) {
			this.report(path, ReportDocumentProblemCode.REQUIRED);
		}
	}

	private report(path: string, code: ReportDocumentProblemCode): void {
		this.problems.push({ path, code });
	}
}

/** `REQUIRED` for a missing member, `INVALID_TYPE` for a member of the wrong type. */
function problemOfMissingOrWrong(value: unknown): ReportDocumentProblemCode {
	if (value === undefined) {
		return ReportDocumentProblemCode.REQUIRED;
	}
	return ReportDocumentProblemCode.INVALID_TYPE;
}

function join(path: string, member: string | number): string {
	if (path === '') {
		return String(member);
	}
	return `${path}.${member}`;
}

function isMembers(value: unknown): value is DocumentMembers {
	const isObject = typeof value === 'object' && value !== null;
	return isObject && !Array.isArray(value);
}

function isScalar(value: unknown): boolean {
	if (value === null) {
		return true;
	}
	const isText = typeof value === 'string';
	const isFlag = typeof value === 'boolean';
	const isNumber = isFiniteNumber(value);
	return isText || isFlag || isNumber;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

/** The length in characters, as a `varchar` column counts it: a character outside the BMP counts once. */
function characterCount(text: string): number {
	return Array.from(text).length;
}

/** A day of the calendar written `YYYY-MM-DD`, one that exists (no 30 February). */
function isCalendarDay(value: unknown): value is string {
	if (typeof value !== 'string') {
		return false;
	}
	const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!parts) {
		return false;
	}
	const day = new Date(0);
	// `setUTCFullYear` takes the year as written, where `Date.UTC` reads 0 to 99 as 1900 to 1999.
	day.setUTCFullYear(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
	return day.toISOString().slice(0, 10) === value;
}

function isPositiveInteger(value: unknown): value is number {
	return Number.isInteger(value) && Number(value) > 0;
}
