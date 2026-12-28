import moment from 'moment-timezone';
import { IExpenseReportData, ReportGroupFilterEnum } from '@gauzy/contracts';
import { CsvReportExporter } from '../export/csv-report-exporter';
import {
	buildExpensesReportExportTable,
	flattenExpensesReport,
	IExpensesReportExportRow
} from './expenses-report-export';

/*
 * The three shapes `GET /expense/report` answers, one per grouping, for the same two expenses: Ada, on
 * 2026-10-01, on the Apollo project — a train ticket and an expense without a category, in another currency.
 */
const ada = { id: 'e-1', fullName: 'Ada Lovelace', user: { name: 'Ada Lovelace' } };
const apollo = { id: 'p-1', name: 'Apollo' };
const expanse = [
	{ id: 'x-1', category: { name: 'Travel' }, purpose: 'Train to Vienna', amount: 1234.5, currency: 'EUR' },
	{ id: 'x-2', category: null, purpose: null, amount: '20.00', currency: 'USD' }
];

const byDate = [{ date: '2026-10-01', employees: [{ employee: ada, projects: [{ project: apollo, expanse }] }] }];
const byEmployee = [{ employee: ada, dates: [{ date: '2026-10-01', projects: [{ project: apollo, expanse }] }] }];
const byProject = [{ project: apollo, dates: [{ date: '2026-10-01', employees: [{ employee: ada, expanse }] }] }];

const asReport = (groups: unknown[]) => groups as IExpenseReportData[];

const expectedRows: IExpensesReportExportRow[] = [
	{
		date: '2026-10-01',
		employee: 'Ada Lovelace',
		project: 'Apollo',
		category: 'Travel',
		description: 'Train to Vienna',
		currency: 'EUR',
		amount: 1234.5
	},
	{
		date: '2026-10-01',
		employee: 'Ada Lovelace',
		project: 'Apollo',
		category: '',
		description: '',
		currency: 'USD',
		amount: 20
	}
];

/** The days are the ones the grid shows, which depend on the time zone: the same one on every machine. */
beforeEach(() => moment.tz.setDefault('UTC'));
afterEach(() => moment.tz.setDefault());

describe('flattenExpensesReport', () => {
	it.each([
		[ReportGroupFilterEnum.date, byDate],
		[ReportGroupFilterEnum.employee, byEmployee],
		[ReportGroupFilterEnum.project, byProject]
	])('reads one row per expense from the %s grouping', (groupBy, report) => {
		expect(flattenExpensesReport(asReport(report), groupBy)).toEqual(expectedRows);
	});

	it('keeps the order of the groups and of the expenses in them, as the grid shows them', () => {
		const grace = { id: 'e-2', user: { firstName: 'Grace', lastName: 'Hopper' } };
		const expense = (purpose: string) => ({ purpose, amount: 1, currency: 'EUR' });
		const report = [
			{
				date: '2026-10-02',
				employees: [
					{
						employee: grace,
						projects: [
							{ project: apollo, expanse: [expense('first'), expense('second')] },
							{ project: null, expanse: [expense('third')] }
						]
					},
					{ employee: ada, projects: [{ project: apollo, expanse: [expense('fourth')] }] }
				]
			},
			{
				date: '2026-10-01',
				employees: [{ employee: ada, projects: [{ project: apollo, expanse: [expense('fifth')] }] }]
			}
		];

		const rows = flattenExpensesReport(asReport(report), ReportGroupFilterEnum.date);

		expect(rows.map(({ date, employee, description }) => [date, employee, description])).toEqual([
			['2026-10-02', 'Grace Hopper', 'first'],
			['2026-10-02', 'Grace Hopper', 'second'],
			['2026-10-02', 'Grace Hopper', 'third'],
			['2026-10-02', 'Ada Lovelace', 'fourth'],
			['2026-10-01', 'Ada Lovelace', 'fifth']
		]);
	});

	it.each([
		[
			ReportGroupFilterEnum.date,
			[{ date: '2026-10-01', employees: [{ employee: null, projects: [{ project: null, expanse }] }] }]
		],
		[
			ReportGroupFilterEnum.employee,
			[{ employee: null, dates: [{ date: '2026-10-01', projects: [{ project: null, expanse }] }] }]
		],
		[
			ReportGroupFilterEnum.project,
			[{ project: null, dates: [{ date: '2026-10-01', employees: [{ employee: null, expanse }] }] }]
		]
	])('leaves the cell empty for a missing employee and project in the %s grouping', (groupBy, report) => {
		expect(flattenExpensesReport(asReport(report), groupBy)).toEqual(
			expectedRows.map((row) => ({ ...row, employee: '', project: '' }))
		);
	});

	it.each([
		[ReportGroupFilterEnum.date, byDate],
		[ReportGroupFilterEnum.employee, byEmployee],
		[ReportGroupFilterEnum.project, byProject]
	])('names the day the grid shows west of UTC in the %s grouping, not the one after it', (groupBy, report) => {
		moment.tz.setDefault('America/New_York');

		const rows = flattenExpensesReport(asReport(report), groupBy);

		expect(rows.map(({ date }) => date)).toEqual(['2026-09-30', '2026-09-30']);
	});

	it('answers no rows for no report', () => {
		expect(flattenExpensesReport(null, ReportGroupFilterEnum.date)).toEqual([]);
		expect(flattenExpensesReport([], ReportGroupFilterEnum.project)).toEqual([]);
	});

	it.each([
		[ReportGroupFilterEnum.date, [{ date: '2026-10-01' }, { date: '2026-10-02', employees: [{ employee: ada }] }]],
		[ReportGroupFilterEnum.employee, [{ employee: ada }, { employee: ada, dates: [{ date: '2026-10-01' }] }]],
		[ReportGroupFilterEnum.project, [{ project: apollo }, { project: apollo, dates: [{ date: '2026-10-01' }] }]]
	])('survives groups of the %s grouping without their nested lists', (groupBy, report) => {
		expect(flattenExpensesReport(asReport(report), groupBy)).toEqual([]);
	});
});

describe('buildExpensesReportExportTable', () => {
	const translate = (key: string) => `T(${key})`;

	it.each([
		[ReportGroupFilterEnum.date, ['date', 'employee', 'project']],
		[ReportGroupFilterEnum.employee, ['employee', 'date', 'project']],
		[ReportGroupFilterEnum.project, ['project', 'date', 'employee']]
	])('puts the %s grouping column first', (groupBy, leading) => {
		const table = buildExpensesReportExportTable([], groupBy, translate);

		expect(table.columns.map((column) => column.key)).toEqual([
			...leading,
			'category',
			'description',
			'currency',
			'amount'
		]);
	});

	it('titles the columns with the grid translations', () => {
		const table = buildExpensesReportExportTable([], ReportGroupFilterEnum.date, translate);

		expect(table.columns.map((column) => column.header)).toEqual([
			'T(REPORT_PAGE.DATE)',
			'T(REPORT_PAGE.EMPLOYEE)',
			'T(REPORT_PAGE.PROJECT)',
			'T(REPORT_PAGE.CATEGORY)',
			'T(REPORT_PAGE.DESCRIPTION)',
			'T(REPORT_PAGE.CURRENCY)',
			'T(REPORT_PAGE.AMOUNT)'
		]);
	});

	it('writes the amount as a bare number, beside its currency', () => {
		const csv = new CsvReportExporter().toCsv(
			buildExpensesReportExportTable(asReport(byDate), ReportGroupFilterEnum.date, translate)
		);

		expect(csv.split('\r\n').slice(1)).toEqual([
			'"2026-10-01","Ada Lovelace","Apollo","Travel","Train to Vienna","EUR",1234.5',
			'"2026-10-01","Ada Lovelace","Apollo","","","USD",20'
		]);
	});

	it('neutralizes a description that a spreadsheet would run as a formula', () => {
		const report = [
			{
				employee: ada,
				dates: [
					{
						date: '2026-10-01',
						projects: [
							{ project: apollo, expanse: [{ purpose: '=HYPERLINK("x")', amount: 1, currency: 'EUR' }] }
						]
					}
				]
			}
		];

		const csv = new CsvReportExporter().toCsv(
			buildExpensesReportExportTable(asReport(report), ReportGroupFilterEnum.employee, translate)
		);

		expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
	});
});
