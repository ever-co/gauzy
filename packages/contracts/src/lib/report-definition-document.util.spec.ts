import {
	IReportDefinitionDocument,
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
	ReportParameterKind,
	ReportRelativeDirection,
	ReportSortDirection,
	ReportTopNDirection,
	ReportViewerReference
} from './report-builder.model';
import { validateReportDefinitionDocument } from './report-definition-document.util';

/** "Pipeline by owner": deals grouped by owner and pivoted by stage, as a stacked bar chart. */
function pipelineByOwner(): IReportDefinitionDocument {
	return {
		schemaVersion: REPORT_DEFINITION_DOCUMENT_VERSION,
		datasetKey: 'sales.deals',
		prompts: [{ key: 'period', kind: ReportParameterKind.DATE_RANGE, required: true, labels: { en: 'Period' } }],
		filters: {
			match: ReportFilterMatch.ALL,
			conditions: [
				{ field: 'closeDate', operator: ReportFilterOperator.BETWEEN, prompt: 'period' },
				{ field: 'ownerId', operator: ReportFilterOperator.IN, reference: ReportViewerReference.MY_TEAMS },
				{
					match: ReportFilterMatch.ANY,
					negate: true,
					conditions: [
						{ field: 'stage', operator: ReportFilterOperator.IN, value: ['LOST', 'ON_HOLD'] },
						{ field: 'cf.region', operator: ReportFilterOperator.IS_EMPTY }
					]
				}
			]
		},
		columns: [
			{ key: 'owner', field: 'ownerName', labels: { en: 'Owner', fr: 'Owner (fr)' } },
			{ key: 'stage', field: 'stage' },
			{ key: 'region', field: 'cf.region' },
			{ key: 'value', measure: 'value_sum' },
			{ key: 'margin', formula: 'margin' }
		],
		measures: [{ key: 'value_sum', aggregate: ReportAggregate.SUM, field: 'value' }],
		formulas: [{ key: 'margin', expression: 'value * 0.2' }],
		grouping: { dimensions: [{ dimension: 'owner' }], subtotals: true, grandTotal: true },
		pivot: { rows: [{ dimension: 'owner' }], columns: [{ dimension: 'stage' }], values: ['value'] },
		sort: [{ column: 'value', direction: ReportSortDirection.DESC }],
		limit: 500,
		topN: { column: 'value', count: 10, direction: ReportTopNDirection.TOP },
		comparison: {
			kind: ReportComparisonKind.PREVIOUS_YEAR,
			dimension: 'closeDate',
			display: [ReportComparisonDisplay.DIFFERENCE, ReportComparisonDisplay.PERCENT]
		},
		formatting: [
			{
				column: 'value',
				operator: ReportFormattingOperator.ABOVE,
				value: 10000,
				style: ReportFormattingStyle.POSITIVE
			}
		],
		chart: { kind: ReportChartKind.STACKED, category: 'owner', series: ['value'], stackBy: 'stage' }
	};
}

/** The document with some of its members replaced, as a client might send it. */
function withMembers(members: Record<string, unknown>): unknown {
	return { ...pipelineByOwner(), ...members };
}

/** Only the problem paths and codes, in order. */
function problemsOf(document: unknown): string[] {
	return validateReportDefinitionDocument(document).map((problem) => `${problem.path} ${problem.code}`);
}

describe('validateReportDefinitionDocument', () => {
	it('accepts a complete, well formed document', () => {
		expect(validateReportDefinitionDocument(pipelineByOwner())).toEqual([]);
	});

	it('accepts the smallest document: a version, a dataset and one column', () => {
		const smallest = {
			schemaVersion: 1,
			datasetKey: 'time.activity',
			columns: [{ key: 'hours', measure: 'duration' }]
		};
		expect(validateReportDefinitionDocument(smallest)).toEqual([]);
	});

	it('refuses what is not an object', () => {
		expect(problemsOf(null)).toEqual([' INVALID_TYPE']);
		expect(problemsOf([])).toEqual([' INVALID_TYPE']);
		expect(problemsOf('{"schemaVersion":1}')).toEqual([' INVALID_TYPE']);
	});

	it('names every missing required member', () => {
		expect(problemsOf({})).toEqual(['schemaVersion REQUIRED', 'datasetKey REQUIRED', 'columns REQUIRED']);
		expect(problemsOf(withMembers({ columns: [] }))).toContain('columns REQUIRED');
		expect(problemsOf(withMembers({ datasetKey: '  ' }))).toContain('datasetKey REQUIRED');
	});

	it('stops at a document written by a later release', () => {
		const later = { schemaVersion: REPORT_DEFINITION_DOCUMENT_VERSION + 1, columns: 'whatever comes next' };
		expect(problemsOf(later)).toEqual(['schemaVersion UNSUPPORTED_VERSION']);
	});

	it('refuses a version that is not a positive whole number', () => {
		expect(problemsOf(withMembers({ schemaVersion: '1' }))).toEqual(['schemaVersion INVALID_TYPE']);
		expect(problemsOf(withMembers({ schemaVersion: 0 }))).toEqual(['schemaVersion INVALID_TYPE']);
	});

	it('refuses a key longer than a key column holds', () => {
		expect(problemsOf(withMembers({ datasetKey: 'a'.repeat(97) }))).toEqual(['datasetKey OUT_OF_RANGE']);
		expect(problemsOf(withMembers({ datasetKey: 'a'.repeat(96) }))).toEqual([]);
	});

	it('counts the length of a key in characters, as the key column does', () => {
		const letter = '\u{1D400}';
		const measures = [{ key: letter.repeat(49), aggregate: ReportAggregate.COUNT }];

		expect(problemsOf(withMembers({ measures }))).toEqual([]);
		expect(problemsOf(withMembers({ datasetKey: letter.repeat(96) }))).toEqual([]);
		expect(problemsOf(withMembers({ datasetKey: letter.repeat(97) }))).toEqual(['datasetKey OUT_OF_RANGE']);
	});

	it('refuses a key holding a NUL character, which a key column cannot store', () => {
		const measures = [{ key: 'value\u0000sum', aggregate: ReportAggregate.SUM, field: 'value' }];

		expect(problemsOf(withMembers({ datasetKey: 'sales.\u0000deals' }))).toEqual(['datasetKey INVALID_TYPE']);
		expect(problemsOf(withMembers({ measures }))).toEqual(['measures.0.key INVALID_TYPE']);
	});

	it('refuses two columns, prompts, measures or formulas with one key', () => {
		const document = withMembers({
			prompts: [
				{ key: 'period', kind: ReportParameterKind.DATE_RANGE },
				{ key: 'period', kind: ReportParameterKind.TEXT }
			],
			measures: [
				{ key: 'value_sum', aggregate: ReportAggregate.SUM, field: 'value' },
				{ key: 'value_sum', aggregate: ReportAggregate.COUNT }
			],
			formulas: [
				{ key: 'margin', expression: 'value * 0.2' },
				{ key: 'margin', expression: 'value * 0.3' }
			],
			columns: [
				{ key: 'value', measure: 'value_sum' },
				{ key: 'value', field: 'value' },
				{ key: 'margin', formula: 'margin' },
				{ key: 'owner', field: 'ownerName' },
				{ key: 'stage', field: 'stage' }
			]
		});
		expect(problemsOf(document)).toEqual([
			'prompts.1.key DUPLICATE_KEY',
			'formulas.1.key DUPLICATE_KEY',
			'measures.1.key DUPLICATE_KEY',
			'columns.1.key DUPLICATE_KEY'
		]);
	});

	it('wants exactly one source per column', () => {
		const columns = [
			{ key: 'owner', field: 'ownerName' },
			{ key: 'stage', field: 'stage', measure: 'value_sum' },
			{ key: 'value', labels: { en: 'Value' } },
			{ key: 'margin', formula: 'unknown' }
		];
		expect(problemsOf(withMembers({ columns }))).toEqual([
			'columns.1 CONFLICT',
			'columns.2 CONFLICT',
			'columns.3.formula UNKNOWN_REFERENCE'
		]);
	});

	it('takes a running total or a share of the total on a measure column only', () => {
		const columns = [
			{ key: 'owner', field: 'ownerName', runningTotal: true },
			{ key: 'stage', field: 'stage', runningTotal: false, shareOfTotal: false },
			{ key: 'region', field: 'cf.region' },
			{ key: 'value', measure: 'value_sum', runningTotal: true, shareOfTotal: true },
			{ key: 'margin', formula: 'margin', shareOfTotal: true }
		];
		expect(problemsOf(withMembers({ columns }))).toEqual([
			'columns.0.runningTotal CONFLICT',
			'columns.4.shareOfTotal CONFLICT'
		]);
	});

	it('refuses labels that are not texts per language', () => {
		const columns = [...pipelineByOwner().columns, { key: 'count', measure: 'count', labels: { en: 3 } }];
		expect(problemsOf(withMembers({ columns }))).toEqual(['columns.5.labels INVALID_TYPE']);
	});

	it('checks the measures a document defines for itself', () => {
		const measures = [
			{ key: 'win_rate', aggregate: ReportAggregate.RATIO, numerator: 'won_count' },
			{ key: 'weighted', aggregate: ReportAggregate.FORMULA },
			{ key: 'median', aggregate: 'MEDIAN' }
		];
		expect(problemsOf(withMembers({ measures }))).toEqual([
			'measures.0.denominator REQUIRED',
			'measures.1.expression REQUIRED',
			'measures.2.aggregate UNKNOWN_VALUE'
		]);
	});

	it('accepts an empty description of a measure', () => {
		const measures = [{ key: 'value_sum', aggregate: ReportAggregate.SUM, field: 'value', description: '' }];
		expect(problemsOf(withMembers({ measures }))).toEqual([]);
	});

	it('asks an aggregate that reads a field for its field, and lets a count count rows', () => {
		const measures = [
			{ key: 'revenue', aggregate: ReportAggregate.SUM },
			{ key: 'customers', aggregate: ReportAggregate.DISTINCT_COUNT, field: ' ' },
			{ key: 'average', aggregate: ReportAggregate.AVERAGE },
			{ key: 'lowest', aggregate: ReportAggregate.MINIMUM },
			{ key: 'highest', aggregate: ReportAggregate.MAXIMUM },
			{ key: 'deals', aggregate: ReportAggregate.COUNT }
		];
		expect(problemsOf(withMembers({ measures }))).toEqual([
			'measures.0.field REQUIRED',
			'measures.1.field REQUIRED',
			'measures.2.field REQUIRED',
			'measures.3.field REQUIRED',
			'measures.4.field REQUIRED'
		]);
	});

	it('asks a list prompt for its values and a reference prompt for its record type', () => {
		const prompts = [
			{ key: 'period', kind: ReportParameterKind.DATE_RANGE, presets: ['THIS_MONTH', 'NEXT_CENTURY'] },
			{ key: 'stage', kind: ReportParameterKind.LIST },
			{ key: 'customer', kind: ReportParameterKind.REFERENCE },
			{ key: 'flag', kind: 'SLIDER' }
		];
		expect(problemsOf(withMembers({ prompts }))).toEqual([
			'prompts.0.presets.1 UNKNOWN_VALUE',
			'prompts.1.values REQUIRED',
			'prompts.2.recordType REQUIRED',
			'prompts.3.kind UNKNOWN_VALUE'
		]);
	});

	describe('filters', () => {
		function problemsOfConditions(conditions: unknown[]): string[] {
			return problemsOf(withMembers({ filters: { match: ReportFilterMatch.ALL, conditions } }));
		}

		it('wants a known match and a list of conditions', () => {
			expect(problemsOf(withMembers({ filters: { match: 'SOME', conditions: [] } }))).toEqual([
				'filters.match UNKNOWN_VALUE'
			]);
			expect(problemsOf(withMembers({ filters: { match: ReportFilterMatch.ALL } }))).toEqual([
				'filters.conditions REQUIRED'
			]);
		});

		it('wants exactly one operand, and none for the emptiness operators', () => {
			expect(
				problemsOfConditions([
					{ field: 'stage', operator: ReportFilterOperator.EQ },
					{ field: 'stage', operator: ReportFilterOperator.EQ, value: 'WON', prompt: 'period' },
					{ field: 'stage', operator: ReportFilterOperator.IS_EMPTY, value: 'WON' },
					{ field: 'stage', operator: ReportFilterOperator.IS_NOT_EMPTY }
				])
			).toEqual([
				'filters.conditions.0.value REQUIRED',
				'filters.conditions.1 CONFLICT',
				'filters.conditions.2 CONFLICT'
			]);
		});

		it('wants a list for IN and two bounds for BETWEEN', () => {
			expect(
				problemsOfConditions([
					{ field: 'stage', operator: ReportFilterOperator.IN, value: 'WON' },
					{ field: 'value', operator: ReportFilterOperator.BETWEEN, value: [1, 2, 3] },
					{ field: 'value', operator: ReportFilterOperator.BETWEEN, value: [1000, 5000] },
					{ field: 'value', operator: ReportFilterOperator.GT, value: [1000] },
					{ field: 'stage', operator: ReportFilterOperator.NOT_IN, value: ['LOST', { id: 1 }] }
				])
			).toEqual([
				'filters.conditions.0.value INVALID_TYPE',
				'filters.conditions.1.value OUT_OF_RANGE',
				'filters.conditions.3.value INVALID_TYPE',
				'filters.conditions.4.value INVALID_TYPE'
			]);
		});

		it('wants a window for RELATIVE, and a window only for RELATIVE', () => {
			const lastThirtyDays = { unit: ReportDateGrain.DAY, amount: 30, direction: ReportRelativeDirection.PAST };
			expect(
				problemsOfConditions([
					{ field: 'closeDate', operator: ReportFilterOperator.RELATIVE, relative: lastThirtyDays },
					{
						field: 'closeDate',
						operator: ReportFilterOperator.RELATIVE,
						relative: { unit: ReportDateGrain.MONTH, direction: ReportRelativeDirection.CURRENT }
					},
					{ field: 'closeDate', operator: ReportFilterOperator.RELATIVE },
					{ field: 'closeDate', operator: ReportFilterOperator.EQ, relative: lastThirtyDays },
					{
						field: 'closeDate',
						operator: ReportFilterOperator.RELATIVE,
						relative: { unit: ReportDateGrain.WEEK, direction: ReportRelativeDirection.NEXT }
					}
				])
			).toEqual([
				'filters.conditions.2.relative REQUIRED',
				'filters.conditions.3 CONFLICT',
				'filters.conditions.4.relative.amount REQUIRED'
			]);
		});

		it('refuses a prompt the document does not define, and an unknown operator or reference', () => {
			expect(
				problemsOfConditions([
					{ field: 'closeDate', operator: ReportFilterOperator.BETWEEN, prompt: 'quarter' },
					{ field: 'ownerId', operator: 'NEAR', value: 'x' },
					{ field: 'ownerId', operator: ReportFilterOperator.EQ, reference: 'MY_MANAGER' },
					{ operator: ReportFilterOperator.EQ, value: 'x' }
				])
			).toEqual([
				'filters.conditions.0.prompt UNKNOWN_REFERENCE',
				'filters.conditions.1.operator UNKNOWN_VALUE',
				'filters.conditions.2.reference UNKNOWN_VALUE',
				'filters.conditions.3.field REQUIRED'
			]);
		});

		it('refuses groups nested deeper than three levels', () => {
			const condition = { field: 'stage', operator: ReportFilterOperator.EQ, value: 'WON' };
			const nest = (depth: number): unknown => {
				if (depth === 0) {
					return condition;
				}
				return { match: ReportFilterMatch.ANY, conditions: [nest(depth - 1)] };
			};
			expect(problemsOfConditions([nest(3)])).toEqual([]);
			expect(problemsOfConditions([nest(4)])).toEqual([
				'filters.conditions.0.conditions.0.conditions.0.conditions.0 OUT_OF_RANGE'
			]);
		});
	});

	it('caps grouping at three levels and a pivot at two row and one column dimensions', () => {
		const dimension = { dimension: 'owner' };
		const document = withMembers({
			grouping: { dimensions: [dimension, dimension, dimension, dimension] },
			pivot: { rows: [dimension, dimension, dimension], columns: [dimension, dimension], values: ['value'] }
		});
		expect(problemsOf(document)).toEqual([
			'grouping.dimensions OUT_OF_RANGE',
			'pivot.rows OUT_OF_RANGE',
			'pivot.columns OUT_OF_RANGE'
		]);
	});

	it('wants a pivot to have values that are columns of the document', () => {
		const pivot = {
			rows: [{ dimension: 'owner', grain: 'FORTNIGHT' }],
			columns: [{ dimension: 'stage' }],
			values: ['revenue']
		};
		expect(problemsOf(withMembers({ pivot }))).toEqual([
			'pivot.rows.0.grain UNKNOWN_VALUE',
			'pivot.values.0 UNKNOWN_REFERENCE'
		]);
		expect(problemsOf(withMembers({ pivot: { rows: [], columns: [{ dimension: 'stage' }], values: [] } }))).toEqual(
			['pivot.rows REQUIRED', 'pivot.values REQUIRED']
		);
	});

	it('refuses a sort, a top N, a formatting rule or a chart naming a column the document does not hold', () => {
		const document = withMembers({
			sort: [{ column: 'revenue', direction: ReportSortDirection.ASC }],
			topN: { column: 'revenue', count: 10, direction: ReportTopNDirection.BOTTOM },
			formatting: [
				{
					column: 'revenue',
					operator: ReportFormattingOperator.BELOW,
					value: 0,
					style: ReportFormattingStyle.NEGATIVE
				}
			],
			chart: { kind: ReportChartKind.LINE, category: 'month', series: ['revenue'] }
		});
		expect(problemsOf(document)).toEqual([
			'sort.0.column UNKNOWN_REFERENCE',
			'topN.column UNKNOWN_REFERENCE',
			'formatting.0.column UNKNOWN_REFERENCE',
			'chart.category UNKNOWN_REFERENCE',
			'chart.series.0 UNKNOWN_REFERENCE'
		]);
	});

	it('wants pivot values, chart series, a top N and a formatting rule to name a measure column', () => {
		const document = withMembers({
			pivot: { rows: [{ dimension: 'owner' }], columns: [{ dimension: 'stage' }], values: ['value', 'owner'] },
			topN: { column: 'owner', count: 10, direction: ReportTopNDirection.TOP },
			formatting: [
				{
					column: 'margin',
					operator: ReportFormattingOperator.ABOVE,
					value: 100,
					style: ReportFormattingStyle.POSITIVE
				}
			],
			chart: { kind: ReportChartKind.STACKED, category: 'owner', series: ['region'], stackBy: 'stage' }
		});
		expect(problemsOf(document)).toEqual([
			'pivot.values.1 UNKNOWN_REFERENCE',
			'topN.column UNKNOWN_REFERENCE',
			'formatting.0.column UNKNOWN_REFERENCE',
			'chart.series.0 UNKNOWN_REFERENCE'
		]);
	});

	it('checks the operand of each formatting rule', () => {
		const formatting = [
			{
				column: 'value',
				operator: ReportFormattingOperator.BETWEEN,
				value: [1, 2, 3],
				style: ReportFormattingStyle.WARNING
			},
			{ column: 'value', operator: ReportFormattingOperator.TOP_N, style: ReportFormattingStyle.POSITIVE },
			{
				column: 'value',
				operator: ReportFormattingOperator.ABOVE,
				value: 'high',
				style: ReportFormattingStyle.POSITIVE
			},
			{ column: 'value', operator: ReportFormattingOperator.ABOVE, value: 5, style: 'GLOWING' }
		];
		expect(problemsOf(withMembers({ formatting }))).toEqual([
			'formatting.0.value OUT_OF_RANGE',
			'formatting.1.count REQUIRED',
			'formatting.2.value INVALID_TYPE',
			'formatting.3.style UNKNOWN_VALUE'
		]);
	});

	it('wants a fixed range for a fixed range comparison, and something to display', () => {
		const comparison = { kind: ReportComparisonKind.FIXED_RANGE, dimension: 'closeDate', display: [] };
		expect(problemsOf(withMembers({ comparison }))).toEqual([
			'comparison.range REQUIRED',
			'comparison.display REQUIRED'
		]);
	});

	it('refuses a limit above the export cap and a count that is not a positive whole number', () => {
		expect(problemsOf(withMembers({ limit: 1_000_001 }))).toEqual(['limit OUT_OF_RANGE']);
		expect(problemsOf(withMembers({ limit: 2.5 }))).toEqual(['limit INVALID_TYPE']);
		expect(
			problemsOf(withMembers({ topN: { column: 'value', count: 0, direction: ReportTopNDirection.TOP } }))
		).toEqual(['topN.count INVALID_TYPE']);
	});

	it('checks the time axis of a time chart', () => {
		const chart = { kind: ReportChartKind.COLUMN, series: ['value'], time: { grain: 'DECADE', lastPeriods: -2 } };
		expect(problemsOf(withMembers({ chart }))).toEqual([
			'chart.time.grain UNKNOWN_VALUE',
			'chart.time.lastPeriods INVALID_TYPE'
		]);
	});

	it('takes either the last periods or a fixed range on a time axis, not both', () => {
		const chartWithTime = (time: Record<string, unknown>) =>
			withMembers({ chart: { kind: ReportChartKind.LINE, series: ['value'], time } });
		const range = { from: '2026-01-01', to: '2026-06-30' };

		expect(problemsOf(chartWithTime({ grain: ReportDateGrain.MONTH, lastPeriods: 12, range }))).toEqual([
			'chart.time CONFLICT'
		]);
		expect(problemsOf(chartWithTime({ grain: ReportDateGrain.MONTH, lastPeriods: 12 }))).toEqual([]);
		expect(problemsOf(chartWithTime({ grain: ReportDateGrain.MONTH, range }))).toEqual([]);
	});

	it('reads a calendar day of a year below 100 as that year', () => {
		const chartWithRange = (range: Record<string, unknown>) => {
			const time = { grain: ReportDateGrain.DAY, range };
			return withMembers({ chart: { kind: ReportChartKind.LINE, series: ['value'], time } });
		};

		expect(problemsOf(chartWithRange({ from: '0099-02-28', to: '0099-03-01' }))).toEqual([]);
		expect(problemsOf(chartWithRange({ from: '0096-02-29' }))).toEqual([]);
		expect(problemsOf(chartWithRange({ from: '0099-02-29' }))).toEqual(['chart.time.range.from INVALID_TYPE']);
	});

	describe('the type of every declared member', () => {
		const base = pipelineByOwner();
		const withPrompt = (prompt: Record<string, unknown>) =>
			withMembers({ prompts: [...(base.prompts ?? []), prompt] });

		it('refuses a list prompt whose values are not plain values, and a required flag that is not a flag', () => {
			const prompt = { key: 'p', kind: ReportParameterKind.LIST, values: [{}], required: 'false' };
			expect(problemsOf(withPrompt(prompt))).toEqual([
				'prompts.1.required INVALID_TYPE',
				'prompts.1.values INVALID_TYPE'
			]);
		});

		it.each([
			[
				'values that are not a list',
				{ key: 'p', kind: ReportParameterKind.TEXT, values: 'A,B' },
				'prompts.1.values INVALID_TYPE'
			],
			[
				'a record type that is not a text',
				{ key: 'p', kind: ReportParameterKind.TEXT, recordType: 7 },
				'prompts.1.recordType INVALID_TYPE'
			],
			[
				'a date range default that is a text',
				{ key: 'p', kind: ReportParameterKind.DATE_RANGE, default: 'last month' },
				'prompts.1.default INVALID_TYPE'
			],
			[
				'an empty date range default',
				{ key: 'p', kind: ReportParameterKind.DATE_RANGE, default: {} },
				'prompts.1.default INVALID_TYPE'
			],
			[
				'a date range bound that is no calendar day',
				{ key: 'p', kind: ReportParameterKind.DATE_RANGE, default: { from: '2026-02-30' } },
				'prompts.1.default.from INVALID_TYPE'
			],
			[
				'a date range that ends before it starts',
				{ key: 'p', kind: ReportParameterKind.DATE_RANGE, default: { from: '2026-03-01', to: '2026-02-01' } },
				'prompts.1.default OUT_OF_RANGE'
			],
			[
				'an unknown date range preset',
				{ key: 'p', kind: ReportParameterKind.DATE_RANGE, default: { preset: 'NEXT_CENTURY' } },
				'prompts.1.default.preset UNKNOWN_VALUE'
			],
			[
				'a date range with both a preset and days',
				{
					key: 'p',
					kind: ReportParameterKind.DATE_RANGE,
					default: { preset: 'THIS_MONTH', from: '2026-01-01' }
				},
				'prompts.1.default CONFLICT'
			],
			[
				'a number range bound that is a text',
				{ key: 'p', kind: ReportParameterKind.NUMBER_RANGE, default: { min: '5' } },
				'prompts.1.default.min INVALID_TYPE'
			],
			[
				'a number range whose minimum passes its maximum',
				{ key: 'p', kind: ReportParameterKind.NUMBER_RANGE, default: { min: 10, max: 1 } },
				'prompts.1.default OUT_OF_RANGE'
			],
			[
				'a number range default that is a number',
				{ key: 'p', kind: ReportParameterKind.NUMBER_RANGE, default: 5 },
				'prompts.1.default INVALID_TYPE'
			],
			[
				'a yes or no default that is a text',
				{ key: 'p', kind: ReportParameterKind.BOOLEAN, default: 'yes' },
				'prompts.1.default INVALID_TYPE'
			],
			[
				'a text default that is a number',
				{ key: 'p', kind: ReportParameterKind.TEXT, default: 3 },
				'prompts.1.default INVALID_TYPE'
			],
			[
				'a list default holding an object',
				{ key: 'p', kind: ReportParameterKind.LIST, values: ['A'], default: [{}] },
				'prompts.1.default INVALID_TYPE'
			],
			[
				'a reference default that is a number',
				{ key: 'p', kind: ReportParameterKind.REFERENCE, recordType: 'Customer', default: 7 },
				'prompts.1.default INVALID_TYPE'
			]
		])('refuses a prompt with %s', (_name, prompt, problem) => {
			expect(problemsOf(withPrompt(prompt))).toEqual([problem]);
		});

		it('refuses column flags that are not flags', () => {
			const column = { key: 'flags', field: 'stage', hidden: 'no', runningTotal: 1, shareOfTotal: 'yes' };
			expect(problemsOf(withMembers({ columns: [...base.columns, column] }))).toEqual([
				'columns.5.hidden INVALID_TYPE',
				'columns.5.runningTotal INVALID_TYPE',
				'columns.5.shareOfTotal INVALID_TYPE'
			]);
		});

		it('refuses measure members that are not texts, whatever the aggregate', () => {
			const measure = {
				key: 'm',
				aggregate: ReportAggregate.SUM,
				description: 3,
				field: 3,
				numerator: 3,
				denominator: false,
				expression: 1
			};
			expect(problemsOf(withMembers({ measures: [...(base.measures ?? []), measure] }))).toEqual([
				'measures.1.description INVALID_TYPE',
				'measures.1.field INVALID_TYPE',
				'measures.1.numerator INVALID_TYPE',
				'measures.1.denominator INVALID_TYPE',
				'measures.1.expression INVALID_TYPE'
			]);
		});

		it('refuses an amount of a current window that is not a positive whole number', () => {
			const relative = { unit: ReportDateGrain.MONTH, direction: ReportRelativeDirection.CURRENT, amount: -1 };
			const filters = {
				match: ReportFilterMatch.ALL,
				conditions: [{ field: 'closeDate', operator: ReportFilterOperator.RELATIVE, relative }]
			};
			expect(problemsOf(withMembers({ filters, prompts: [] }))).toEqual([
				'filters.conditions.0.relative.amount INVALID_TYPE'
			]);
		});

		it('refuses pivot totals that are not flags', () => {
			const pivot = { ...base.pivot, rowTotals: 'yes', columnTotals: 1 };
			expect(problemsOf(withMembers({ pivot }))).toEqual([
				'pivot.rowTotals INVALID_TYPE',
				'pivot.columnTotals INVALID_TYPE'
			]);
		});

		it('refuses a comparison range that is no date range, whatever the comparison kind', () => {
			const fixed = {
				kind: ReportComparisonKind.FIXED_RANGE,
				dimension: 'closeDate',
				range: { from: 'yesterday' },
				display: [ReportComparisonDisplay.VALUE]
			};
			const previous = {
				kind: ReportComparisonKind.PREVIOUS_YEAR,
				dimension: 'closeDate',
				range: 'last year',
				display: [ReportComparisonDisplay.VALUE]
			};
			expect(problemsOf(withMembers({ comparison: fixed }))).toEqual(['comparison.range.from INVALID_TYPE']);
			expect(problemsOf(withMembers({ comparison: previous }))).toEqual(['comparison.range INVALID_TYPE']);
		});

		it('refuses a formatting count or value of the wrong type, whatever the operator', () => {
			const above = {
				column: 'value',
				operator: ReportFormattingOperator.ABOVE,
				value: 1,
				count: 'ten',
				style: ReportFormattingStyle.POSITIVE
			};
			const topN = {
				column: 'value',
				operator: ReportFormattingOperator.TOP_N,
				count: 3,
				value: 'x',
				style: ReportFormattingStyle.POSITIVE
			};
			expect(problemsOf(withMembers({ formatting: [above] }))).toEqual(['formatting.0.count INVALID_TYPE']);
			expect(problemsOf(withMembers({ formatting: [topN] }))).toEqual(['formatting.0.value INVALID_TYPE']);
		});

		it('refuses chart titles that are not texts per language, a target that is no number and a time range that is no date range', () => {
			const chart = {
				...base.chart,
				categoryAxisTitle: 'Owner',
				valueAxisTitle: { en: 1 },
				targetLine: '100',
				time: { grain: ReportDateGrain.MONTH, range: { to: 5 } }
			};
			expect(problemsOf(withMembers({ chart }))).toEqual([
				'chart.categoryAxisTitle INVALID_TYPE',
				'chart.valueAxisTitle INVALID_TYPE',
				'chart.targetLine INVALID_TYPE',
				'chart.time.range.to INVALID_TYPE'
			]);
		});

		it('refuses parameter values that are no prompt values', () => {
			const parameters = {
				asOf: { from: 'x' },
				presentation: { code: 'EUR' },
				stages: ['A', {}],
				currency: 'EUR',
				limits: { min: 'low' }
			};
			expect(problemsOf(withMembers({ parameters }))).toEqual([
				'parameters.asOf.from INVALID_TYPE',
				'parameters.presentation INVALID_TYPE',
				'parameters.stages INVALID_TYPE',
				'parameters.limits.min INVALID_TYPE'
			]);
		});

		it('accepts every optional member in its declared type', () => {
			const document = withMembers({
				parameters: {
					asOf: { from: '2026-01-01', to: '2026-12-31' },
					period: { preset: ReportDatePreset.THIS_YEAR },
					range: { min: 0, max: 10 },
					stages: ['WON', 'LOST'],
					currency: 'EUR',
					nothing: null
				},
				prompts: [
					...(base.prompts ?? []),
					{ key: 'won', kind: ReportParameterKind.BOOLEAN, required: false, default: true },
					{
						key: 'stage',
						kind: ReportParameterKind.LIST,
						values: ['WON', 'LOST', 3, null],
						default: ['WON']
					},
					{ key: 'amount', kind: ReportParameterKind.NUMBER_RANGE, default: { min: 1000 } },
					{ key: 'customer', kind: ReportParameterKind.REFERENCE, recordType: 'Customer', default: ['c-1'] },
					{ key: 'note', kind: ReportParameterKind.TEXT, default: 'urgent' },
					{
						key: 'span',
						kind: ReportParameterKind.DATE_RANGE,
						default: { preset: ReportDatePreset.LAST_MONTH },
						presets: [ReportDatePreset.LAST_MONTH]
					}
				],
				columns: [
					...base.columns,
					{ key: 'share', measure: 'value_sum', hidden: false, runningTotal: true, shareOfTotal: true }
				],
				measures: [
					...(base.measures ?? []),
					{
						key: 'win_rate',
						aggregate: ReportAggregate.RATIO,
						numerator: 'won',
						denominator: 'all',
						description: 'Won over all'
					}
				],
				pivot: { ...base.pivot, rowTotals: true, columnTotals: false },
				comparison: {
					kind: ReportComparisonKind.FIXED_RANGE,
					dimension: 'closeDate',
					range: { from: '2025-01-01', to: '2025-12-31' },
					display: [ReportComparisonDisplay.VALUE]
				},
				formatting: [
					{
						column: 'value',
						operator: ReportFormattingOperator.TOP_N,
						count: 3,
						style: ReportFormattingStyle.POSITIVE
					}
				],
				chart: {
					...base.chart,
					categoryAxisTitle: { en: 'Owner' },
					valueAxisTitle: { en: 'Value' },
					targetLine: 50000,
					time: { grain: ReportDateGrain.MONTH, range: { from: '2026-01-01' } }
				}
			});
			expect(validateReportDefinitionDocument(document)).toEqual([]);
		});
	});

	it('does not read the dataset: an unknown field or dataset measure passes the shape check', () => {
		const columns = [
			{ key: 'anything', field: 'noSuchField' },
			{ key: 'figure', measure: 'noSuchMeasure' }
		];
		const document = { schemaVersion: 1, datasetKey: 'no.such.dataset', columns };
		expect(validateReportDefinitionDocument(document)).toEqual([]);
	});

	it('leaves the document it checks unchanged', () => {
		const document = pipelineByOwner();
		const before = JSON.stringify(document);
		validateReportDefinitionDocument(document);
		expect(JSON.stringify(document)).toBe(before);
	});

	it('reads a code for every problem it reports', () => {
		const codes = validateReportDefinitionDocument({}).map((problem) => problem.code);
		expect(codes.every((code) => Object.values(ReportDocumentProblemCode).includes(code))).toBe(true);
	});
});
