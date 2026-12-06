import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogService } from '@nebular/theme';
import { Subject } from 'rxjs';
import { IEmployee, IGetTimeLimitReportInput, IOrganization, ITimeLogFilters } from '@gauzy/contracts';
import { TimeLimitReportComponent } from './time-limit-report.component';
import { TimeLimitReportModule } from '../time-limit-report.module';
import { ITimeLimitRow, TimeLimitDetailsComponent } from '../time-limit-details/time-limit-details.component';
import { DateRangePickerBuilderService, DEFAULT_DATE_PICKER_CONFIG, TimesheetService } from '@gauzy/ui-core/core';

/** Lets the page's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ROW = {
	employee: { id: 'employee-1' } as IEmployee,
	duration: 3600,
	durationPercentage: 0,
	limit: 8
} as ITimeLimitRow;
const PAYLOAD = {
	organizationId: 'org-1',
	startDate: '2026-11-01 00:00:00',
	endDate: '2026-11-07 23:59:59',
	duration: 'day'
} as IGetTimeLimitReportInput;
describe('TimeLimitReportComponent', () => {
	let component: TimeLimitReportComponent;
	let fixture: ComponentFixture<TimeLimitReportComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			// Not standalone: import the NgModule that declares it, for the template's real scope.
			imports: [TimeLimitReportModule],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		// In the app the page's route data sets this before the page renders; the template reads
		// `(datePickerConfig$ | async).isSaveDatePicker`, which is null until something does.
		TestBed.inject(DateRangePickerBuilderService).setDatePickerConfig(DEFAULT_DATE_PICKER_CONFIG);
		fixture = TestBed.createComponent(TimeLimitReportComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	/** The page with an organization and a range, as the selectors give them, and its first read under way. */
	const readReport = async (payload: IGetTimeLimitReportInput = PAYLOAD) => {
		component.organization = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
		component.request = { startDate: '2026-11-01', endDate: '2026-11-07' } as unknown as ITimeLogFilters;
		component.payloads$.next(payload);
		await settle();
	};

	it('reloads the report after an entry changed in the details, however they were closed', async () => {
		const getTimeLimit = jest
			.spyOn(TestBed.inject(TimesheetService), 'getTimeLimit')
			.mockResolvedValue([] as never);
		const closes: Subject<unknown>[] = [];
		const details = { entryChanged: false };
		jest.spyOn(TestBed.inject(NbDialogService), 'open').mockImplementation(() => {
			closes.push(new Subject<unknown>());
			return { onClose: closes[closes.length - 1].asObservable(), componentRef: { instance: details } } as never;
		});
		await readReport();
		expect(getTimeLimit).toHaveBeenCalledTimes(1);

		component.openDetails('2026-11-01', ROW);
		closes[0].next(undefined); // Esc, nothing changed
		await settle();
		expect(getTimeLimit).toHaveBeenCalledTimes(1);

		component.openDetails('2026-11-01', ROW);
		details.entryChanged = true;
		closes[1].next(undefined); // Esc after an entry was changed
		await settle();
		expect(getTimeLimit).toHaveBeenCalledTimes(2);
	});

	it('opens the details with the request that produced the rows, not newer filters whose read failed', async () => {
		const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
		const rows = [{ date: '2026-11-01', employees: [ROW] }];
		jest.spyOn(TestBed.inject(TimesheetService), 'getTimeLimit')
			.mockResolvedValueOnce(rows as never)
			.mockRejectedValueOnce(new Error('down'));
		const open = jest.spyOn(TestBed.inject(NbDialogService), 'open').mockReturnValue({
			onClose: new Subject<unknown>().asObservable(),
			componentRef: { instance: {} }
		} as never);
		await readReport();
		component.payloads$.next({ ...PAYLOAD, employeeIds: ['employee-2'] } as IGetTimeLimitReportInput);
		await settle();

		component.openDetails('2026-11-01', ROW);
		expect(open).toHaveBeenCalledWith(
			TimeLimitDetailsComponent,
			expect.objectContaining({
				context: expect.objectContaining({ request: PAYLOAD, periods: rows, rangeStart: '2026-11-01' })
			})
		);
		error.mockRestore();
	});
});
