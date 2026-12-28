import { ComponentFixture, TestBed } from '@angular/core/testing';
import moment from 'moment';
import { IGetTimeLogReportInput, IOrganization, IExpenseReportData, ReportGroupFilterEnum } from '@gauzy/contracts';
import { ExpensesService } from '@gauzy/ui-core/core';
import { IReportExportTable, ReportExportService } from '../export';
import { IExpensesReportExportRow } from './expenses-report-export';
import { ExpensesReportGridComponent } from './expenses-report-grid.component';

/** One report request the grid sent, answered when the test says so. */
interface IPendingReport {
	payload: IGetTimeLogReportInput;
	resolve: (data: IExpenseReportData[]) => void;
	reject: (error: unknown) => void;
}

/** The day the grid shows for 2026-10-01: it depends on the time zone of the machine. */
const shownDay = moment(new Date('2026-10-01')).format('YYYY-MM-DD');

/** Lets the grid's `await` continuations run. */
const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('ExpensesReportGridComponent', () => {
	let component: ExpensesReportGridComponent;
	let fixture: ComponentFixture<ExpensesReportGridComponent>;
	let reportExportService: { export: jest.Mock };
	let requests: IPendingReport[];

	beforeEach(async () => {
		reportExportService = { export: jest.fn() };
		requests = [];
		const expensesService = {
			getDailyExpensesReport: jest.fn(
				(payload: IGetTimeLogReportInput) =>
					new Promise<IExpenseReportData[]>((resolve, reject) => requests.push({ payload, resolve, reject }))
			)
		};
		await TestBed.configureTestingModule({
			declarations: [ExpensesReportGridComponent],
			providers: [
				{ provide: ReportExportService, useValue: reportExportService },
				{ provide: ExpensesService, useValue: expensesService }
			],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		fixture = TestBed.createComponent(ExpensesReportGridComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	const ada = { id: 'e-1', fullName: 'Ada Lovelace' };
	const projects = (purpose: string) => [
		{ project: { id: 'p-1', name: 'Apollo' }, expanse: [{ id: 'x-1', purpose, amount: 1234.5, currency: 'EUR' }] }
	];

	/** The report as the date grouping answers it. */
	const byDate = (purpose: string) =>
		[
			{ date: '2026-10-01', employees: [{ employee: ada, projects: projects(purpose) }] }
		] as unknown as IExpenseReportData[];

	/** The report as the employee grouping answers it. */
	const byEmployee = (purpose: string) =>
		[
			{ employee: ada, dates: [{ date: '2026-10-01', projects: projects(purpose) }] }
		] as unknown as IExpenseReportData[];

	/** Selects an organization, a date range and filters, as the page does: the grid requests the report. */
	const load = () => {
		component.organization = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
		component.request = {
			...component.request,
			startDate: new Date(2026, 9, 1),
			endDate: new Date(2026, 9, 31, 23, 59, 59)
		};
		component.filters = { startDate: component.request.startDate, endDate: component.request.endDate };
	};

	/** Chooses a grouping, as the select does: the value first, then its change event. */
	const group = (groupBy: ReportGroupFilterEnum) => {
		component.groupBy = groupBy;
		component.groupByChange();
	};

	/** Answers the report request at this position, and lets the grid apply (or drop) the answer. */
	const answer = async (index: number, data: IExpenseReportData[]) => {
		requests[index].resolve(data);
		await flush();
	};

	const exported = () =>
		reportExportService.export.mock.calls[0] as [
			IReportExportTable<IExpensesReportExportRow>,
			{ fileName: string; format: string }
		];

	describe('reportLoaded', () => {
		it('hands over the expenses of the latest request only, with that request', async () => {
			const loaded = jest.fn();
			component.reportLoaded.subscribe(loaded);
			load();
			group(ReportGroupFilterEnum.employee);
			expect(requests.map(({ payload }) => payload.groupBy)).toEqual([
				ReportGroupFilterEnum.date,
				ReportGroupFilterEnum.employee
			]);

			// The older request answers last: its rows are not the grid's
			await answer(1, byEmployee('Newer'));
			await answer(0, byDate('Older'));

			expect(loaded).toHaveBeenCalledTimes(1);
			expect(loaded).toHaveBeenCalledWith({ request: requests[1].payload, data: byEmployee('Newer') });
			expect(component.dailyData).toEqual(byEmployee('Newer'));
			expect(component.loading).toBe(false);
		});

		it('emits nothing when the latest request fails, and leaves nothing to export', async () => {
			const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
			try {
				const loaded = jest.fn();
				component.reportLoaded.subscribe(loaded);
				load();

				requests[0].reject(new Error('timeout'));
				await flush();

				expect(loaded).not.toHaveBeenCalled();
				expect(component.loading).toBe(false);
				expect(component.canExport).toBe(false);
				expect(consoleError).toHaveBeenCalledTimes(1);
			} finally {
				consoleError.mockRestore();
			}
		});
	});

	describe('export', () => {
		it('has nothing to export while the report is loading or found no expenses', async () => {
			load();
			expect(component.loading).toBe(true);
			expect(component.canExport).toBe(false);
			component.exportReport();

			await answer(0, []);
			expect(component.loading).toBe(false);
			expect(component.canExport).toBe(false);
			component.exportReport();

			expect(reportExportService.export).not.toHaveBeenCalled();
		});

		it('exports its rows as a CSV file named after the report and the selected range, without a new request', async () => {
			load();
			await answer(0, byDate('Train to Vienna'));

			component.exportReport();

			expect(requests).toHaveLength(1);
			expect(reportExportService.export).toHaveBeenCalledTimes(1);
			const [table, options] = exported();
			expect(options).toEqual({ fileName: 'expenses_2026-10-01_2026-10-31', format: 'csv' });
			expect(table.columns[0].key).toBe('date');
			expect(table.rows).toEqual([
				expect.objectContaining({ description: 'Train to Vienna', currency: 'EUR', amount: 1234.5 })
			]);
		});

		it('exports the newer grouping, never reading an older answer in the new shape', async () => {
			load();
			group(ReportGroupFilterEnum.employee);

			// The date grouping's answer lands after the grouping changed: it is not the employee report
			await answer(0, byDate('Older'));
			expect(component.loading).toBe(true);
			expect(component.canExport).toBe(false);

			await answer(1, byEmployee('Newer'));
			component.exportReport();

			const [table] = exported();
			expect(table.columns[0].key).toBe('employee');
			expect(table.rows).toEqual([
				expect.objectContaining({ date: shownDay, project: 'Apollo', description: 'Newer' })
			]);
		});

		it('hands a format a plugin registered through to the export service', async () => {
			load();
			await answer(0, byDate('Train to Vienna'));

			component.exportReport('xlsx');

			expect(exported()[1].format).toBe('xlsx');
		});
	});
});
