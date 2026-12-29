import moment from 'moment-timezone';
import { IPaymentReportData, ReportGroupFilterEnum } from '@gauzy/contracts';
import { CsvReportExporter } from '../export/csv-report-exporter';
import { buildPaymentReportExportTable, flattenPaymentReport, IPaymentReportExportRow } from './payment-report-export';

/*
 * The three shapes `GET /payments/report` answers, one per grouping, for the same two payments: from Acme, on
 * 2026-10-01, for the Apollo project — one with a note, and one without, in another currency.
 */
const apollo = { id: 'p-1', name: 'Apollo' };
const acme = { id: 'c-1', name: 'Acme' };
const payments = [
	{ id: 'x-1', organizationContact: acme, note: 'First invoice', amount: 1234.5, currency: 'EUR' },
	{ id: 'x-2', organizationContact: acme, note: null, amount: '20.00', currency: 'USD' }
];

const byDate = [{ date: '2026-10-01', clients: [{ projects: [{ project: apollo, payments }] }] }];
const byClient = [{ client: acme, dates: [{ date: '2026-10-01', projects: [{ project: apollo, payments }] }] }];
const byProject = [{ project: apollo, dates: [{ date: '2026-10-01', clients: [{ payments }] }] }];

const asReport = (groups: unknown[]) => groups as IPaymentReportData[];

const expectedRows: IPaymentReportExportRow[] = [
	{
		date: '2026-10-01',
		contact: 'Acme',
		project: 'Apollo',
		currency: 'EUR',
		note: 'First invoice',
		amount: 1234.5
	},
	{ date: '2026-10-01', contact: 'Acme', project: 'Apollo', currency: 'USD', note: '', amount: 20 }
];

/** The days are the ones the grid shows, which depend on the time zone: the same one on every machine. */
beforeEach(() => moment.tz.setDefault('UTC'));
afterEach(() => moment.tz.setDefault());

describe('flattenPaymentReport', () => {
	it.each([
		[ReportGroupFilterEnum.date, byDate],
		[ReportGroupFilterEnum.client, byClient],
		[ReportGroupFilterEnum.project, byProject]
	])('reads one row per payment from the %s grouping', (groupBy, report) => {
		expect(flattenPaymentReport(asReport(report), groupBy)).toEqual(expectedRows);
	});

	it('keeps the order of the groups and of the payments in them, as the grid shows them', () => {
		const globex = { id: 'c-2', name: 'Globex' };
		const payment = (note: string, organizationContact: unknown) => ({
			note,
			organizationContact,
			amount: 1,
			currency: 'EUR'
		});
		const report = [
			{
				date: '2026-10-02',
				clients: [
					{
						projects: [
							{ project: apollo, payments: [payment('first', globex), payment('second', globex)] },
							{ project: null, payments: [payment('third', globex)] }
						]
					},
					{ projects: [{ project: apollo, payments: [payment('fourth', acme)] }] }
				]
			},
			{ date: '2026-10-01', clients: [{ projects: [{ project: apollo, payments: [payment('fifth', acme)] }] }] }
		];

		const rows = flattenPaymentReport(asReport(report), ReportGroupFilterEnum.date);

		expect(rows.map(({ date, contact, note }) => [date, contact, note])).toEqual([
			['2026-10-02', 'Globex', 'first'],
			['2026-10-02', 'Globex', 'second'],
			['2026-10-02', 'Globex', 'third'],
			['2026-10-02', 'Acme', 'fourth'],
			['2026-10-01', 'Acme', 'fifth']
		]);
	});

	const anonymous = payments.map((payment) => ({ ...payment, organizationContact: null }));

	it.each([
		[
			ReportGroupFilterEnum.date,
			[{ date: '2026-10-01', clients: [{ projects: [{ project: null, payments: anonymous }] }] }]
		],
		[
			ReportGroupFilterEnum.client,
			[{ client: null, dates: [{ date: '2026-10-01', projects: [{ project: null, payments: anonymous }] }] }]
		],
		[
			ReportGroupFilterEnum.project,
			[{ project: null, dates: [{ date: '2026-10-01', clients: [{ payments: anonymous }] }] }]
		]
	])('leaves the cell empty for a missing contact and project in the %s grouping', (groupBy, report) => {
		expect(flattenPaymentReport(asReport(report), groupBy)).toEqual(
			expectedRows.map((row) => ({ ...row, contact: '', project: '' }))
		);
	});

	it.each([
		[ReportGroupFilterEnum.date, byDate],
		[ReportGroupFilterEnum.client, byClient],
		[ReportGroupFilterEnum.project, byProject]
	])('names the day the grid shows west of UTC in the %s grouping, not the one after it', (groupBy, report) => {
		moment.tz.setDefault('America/New_York');

		const rows = flattenPaymentReport(asReport(report), groupBy);

		expect(rows.map(({ date }) => date)).toEqual(['2026-09-30', '2026-09-30']);
	});

	it('answers no rows for no report', () => {
		expect(flattenPaymentReport(null, ReportGroupFilterEnum.date)).toEqual([]);
		expect(flattenPaymentReport([], ReportGroupFilterEnum.client)).toEqual([]);
	});

	it.each([
		[ReportGroupFilterEnum.date, [{ date: '2026-10-01' }, { date: '2026-10-02', clients: [{}] }]],
		[ReportGroupFilterEnum.client, [{ client: acme }, { client: acme, dates: [{ date: '2026-10-01' }] }]],
		[ReportGroupFilterEnum.project, [{ project: apollo }, { project: apollo, dates: [{ date: '2026-10-01' }] }]]
	])('survives groups of the %s grouping without their nested lists', (groupBy, report) => {
		expect(flattenPaymentReport(asReport(report), groupBy)).toEqual([]);
	});
});

describe('buildPaymentReportExportTable', () => {
	const translate = (key: string) => `T(${key})`;

	it.each([
		[ReportGroupFilterEnum.date, ['date', 'client', 'project']],
		[ReportGroupFilterEnum.client, ['client', 'date', 'project']],
		[ReportGroupFilterEnum.project, ['project', 'date', 'client']]
	])('puts the %s grouping column first', (groupBy, leading) => {
		const table = buildPaymentReportExportTable([], groupBy, translate);

		expect(table.columns.map((column) => column.key)).toEqual([...leading, 'currency', 'note', 'amount']);
	});

	it('titles the columns with the grid translations', () => {
		const table = buildPaymentReportExportTable([], ReportGroupFilterEnum.date, translate);

		expect(table.columns.map((column) => column.header)).toEqual([
			'T(REPORT_PAGE.DATE)',
			'T(REPORT_PAGE.CONTACT)',
			'T(REPORT_PAGE.PROJECT)',
			'T(REPORT_PAGE.CURRENCY)',
			'T(REPORT_PAGE.NOTE)',
			'T(REPORT_PAGE.AMOUNT)'
		]);
	});

	it('writes the amount as a bare number, apart from its currency', () => {
		const csv = new CsvReportExporter().toCsv(
			buildPaymentReportExportTable(asReport(byClient), ReportGroupFilterEnum.client, translate)
		);

		expect(csv.split('\r\n').slice(1)).toEqual([
			'"Acme","2026-10-01","Apollo","EUR","First invoice",1234.5',
			'"Acme","2026-10-01","Apollo","USD","",20'
		]);
	});

	it('neutralizes a note that a spreadsheet would run as a formula', () => {
		const report = [
			{
				project: apollo,
				dates: [
					{
						date: '2026-10-01',
						clients: [{ payments: [{ note: '=HYPERLINK("x")', amount: 1, currency: 'EUR' }] }]
					}
				]
			}
		];

		const csv = new CsvReportExporter().toCsv(
			buildPaymentReportExportTable(asReport(report), ReportGroupFilterEnum.project, translate)
		);

		expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
	});
});
