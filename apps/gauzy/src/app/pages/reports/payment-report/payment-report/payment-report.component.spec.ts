import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbThemeService } from '@nebular/theme';
import moment from 'moment';
import { NEVER } from 'rxjs';
import { IOrganization, IPaymentReportData, ReportGroupFilterEnum } from '@gauzy/contracts';
import { DateRangePickerBuilderService, DEFAULT_DATE_PICKER_CONFIG, PaymentService } from '@gauzy/ui-core/core';
import {
	IPaymentReportExportRow,
	IReportExportTable,
	ReportExportService,
	TimeZoneService
} from '@gauzy/ui-core/shared';
import { PaymentReportComponent } from './payment-report.component';
import { PaymentReportModule } from '../payment-report.module';

/** The day the grid shows for 2026-10-01: it depends on the time zone of the machine. */
const shownDay = moment(new Date('2026-10-01')).format('YYYY-MM-DD');

/** Lets the grid's `await` continuations run. */
const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('PaymentReportComponent', () => {
	let component: PaymentReportComponent;
	let fixture: ComponentFixture<PaymentReportComponent>;
	let reportExportService: { export: jest.Mock };
	beforeEach(async () => {
		reportExportService = { export: jest.fn() };
		await TestBed.configureTestingModule({
			// Not standalone: import the NgModule that declares it, for the template's real scope.
			imports: [PaymentReportModule],
			providers: [{ provide: ReportExportService, useValue: reportExportService }],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		// In the app the page's route data sets this before the page renders; the template reads
		// `(datePickerConfig$ | async).isSaveDatePicker`, which is null until something does.
		TestBed.inject(DateRangePickerBuilderService).setDatePickerConfig(DEFAULT_DATE_PICKER_CONFIG);
		// The test theme has no chart colors, which the page's chart reads
		jest.spyOn(TestBed.inject(NbThemeService), 'getJsTheme').mockReturnValue(NEVER);
		fixture = TestBed.createComponent(PaymentReportComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	/** The Export to CSV action: the rows the grid shows, in its grouping, for the selected range. */
	describe('Export to CSV', () => {
		/** The report as the client grouping answers it, with one payment. */
		const report = [
			{
				client: { id: 'c-1', name: 'Acme' },
				dates: [
					{
						date: '2026-10-01',
						projects: [
							{
								project: { id: 'p-1', name: 'Apollo' },
								payments: [{ id: 'x-1', note: 'First invoice', amount: 1234.5, currency: 'EUR' }]
							}
						]
					}
				]
			}
		] as unknown as IPaymentReportData[];

		const button = (): HTMLButtonElement => fixture.nativeElement.querySelector('.export-csv-button');

		/** The grid's report requests, each answered when the test says so. */
		let answers: ((data: IPaymentReportData[]) => void)[];

		beforeEach(() => {
			answers = [];
			jest.spyOn(TestBed.inject(PaymentService), 'getPaymentsReport').mockImplementation(
				() => new Promise<IPaymentReportData[]>((resolve) => answers.push(resolve))
			);
		});

		/** Selects a date range, as the header's selectors do: the grid requests the report for it. */
		const selectOctober = () => {
			const range = { startDate: new Date(2026, 9, 1), endDate: new Date(2026, 9, 31, 23, 59, 59) };
			component.reportGrid.organization = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
			component.reportGrid.request = { ...component.reportGrid.request, ...range };
			// What the page's filters emit once they are ready: the page hands them to its grid
			component.filtersChange(range);
			fixture.detectChanges();
		};

		/** Answers the grid's report request at this position. */
		const answer = async (index: number, data: IPaymentReportData[]) => {
			answers[index](data);
			await flush();
			fixture.detectChanges();
		};

		it('shows the action, disabled while the grid is loading and when it has no rows', async () => {
			selectOctober();
			expect(component.reportGrid.loading).toBe(true);
			expect(button()).not.toBeNull();
			expect(button().disabled).toBe(true);

			await answer(0, []);
			expect(component.reportGrid.loading).toBe(false);
			expect(button().disabled).toBe(true);

			component.exportToCsv();
			expect(reportExportService.export).not.toHaveBeenCalled();
		});

		it('exports the loaded rows, in the grid grouping, named after the selected range', async () => {
			component.reportGrid.groupBy = ReportGroupFilterEnum.client;
			selectOctober();
			await answer(0, report);

			expect(button().disabled).toBe(false);
			button().click();

			// The rows on screen are exported: no second request
			expect(answers).toHaveLength(1);
			expect(reportExportService.export).toHaveBeenCalledTimes(1);
			const [table, options] = reportExportService.export.mock.calls[0] as [
				IReportExportTable<IPaymentReportExportRow>,
				{ fileName: string; format: string }
			];
			expect(options).toEqual({ fileName: 'payments_2026-10-01_2026-10-31', format: 'csv' });
			// The client grouping puts its own column first
			expect(table.columns[0].key).toBe('client');
			expect(table.rows).toEqual([
				{
					date: shownDay,
					contact: 'Acme',
					project: 'Apollo',
					currency: 'EUR',
					note: 'First invoice',
					amount: 1234.5
				}
			]);
		});

		it('is disabled again as soon as another time zone is chosen, until the report for it is in', async () => {
			// A known first zone: on a machine that is in Tokyo itself, choosing it would change nothing
			TestBed.inject(TimeZoneService).setTimeZone('Etc/UTC');
			component.reportGrid.groupBy = ReportGroupFilterEnum.client;
			selectOctober();
			await answer(0, report);
			expect(button().disabled).toBe(false);

			// What the time zone filter does: the page then hands its grid the new filters
			TestBed.inject(TimeZoneService).setTimeZone('Asia/Tokyo');
			component.filtersChange({ ...component.filters });
			fixture.detectChanges();

			expect(answers).toHaveLength(2);
			expect(button().disabled).toBe(true);

			await answer(1, report);
			expect(button().disabled).toBe(false);
		});
	});
});
