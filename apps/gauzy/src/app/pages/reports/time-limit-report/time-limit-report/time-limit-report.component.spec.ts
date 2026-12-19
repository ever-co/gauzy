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

	describe('sections', () => {
		/** A line for an employee with a two-hour limit, unless another is given. */
		const line = (name: string, duration: number, durationPercentage: number, limit = 7200) =>
			({
				employee: { id: name, user: { name } } as IEmployee,
				duration,
				durationPercentage,
				limit
			}) as ITimeLimitRow;

		const EMPLOYEES = [
			line('Ann', 3600, 50),
			line('Bob', 5760, 80), // exactly at the warning threshold
			line('Cid', 7920, 110), // 12 minutes over the limit
			line('Dee', 28800, 0, 0), // no limit set
			line('Eve', 5750, 79.86) // just under the warning threshold
		];

		const readSections = async (periods = [{ date: '2026-11-01', employees: EMPLOYEES }]) => {
			jest.spyOn(TestBed.inject(TimesheetService), 'getTimeLimit').mockResolvedValue(periods as never);
			await readReport();
		};
		const names = (index = 0) => component.sections[index].lines.map((l) => l.row.employee.user.name);
		const byName = (name: string) => component.sections[0].lines.find((l) => l.row.employee.user.name === name);

		it('colours the bar amber from 80% of the limit and red past it', async () => {
			await readSections();
			expect(byName('Ann').status).toBe('success');
			expect(byName('Eve').status).toBe('success');
			expect(byName('Bob').status).toBe('warning');
			expect(byName('Cid').status).toBe('danger');
			expect(byName('Dee').status).toBe('success');
		});

		it('counts overtime only against a limit, and shows no time left without one', async () => {
			await readSections();
			expect(byName('Cid').overtime).toBe(720);
			expect(byName('Cid').remaining).toBe(-720);
			expect(byName('Dee').overtime).toBe(0);
			expect(byName('Dee').remaining).toBe(0);
		});

		it('totals each section and counts who is over the limit', async () => {
			await readSections();
			const [section] = component.sections;
			expect(section.total).toBe(5);
			// Dee has no limit, so her 28800 seconds stay out of "spent of limit".
			expect(section.spent).toBe(3600 + 5760 + 7920 + 5750);
			expect(section.limit).toBe(7200 * 4);
			expect(section.overCount).toBe(1);
		});

		it('keeps only employees past their limit with the filter on, leaving out those with no limit', async () => {
			await readSections();
			component.setOverLimitOnly(true);
			expect(names()).toEqual(['Cid']);
			expect(component.sections[0].total).toBe(5);

			component.setOverLimitOnly(false);
			expect(names()).toEqual(['Ann', 'Bob', 'Cid', 'Dee', 'Eve']);
		});

		it('sorts by a column ascending, then descending on the next click', async () => {
			await readSections();

			component.sortBy('remaining');
			expect(names()).toEqual(['Cid', 'Dee', 'Bob', 'Eve', 'Ann']);
			component.sortBy('remaining');
			expect(names()).toEqual(['Ann', 'Eve', 'Bob', 'Dee', 'Cid']);

			component.sortBy('employee');
			expect(component.sortDirection).toBe('asc');
			expect(names()).toEqual(['Ann', 'Bob', 'Cid', 'Dee', 'Eve']);
			component.sortBy('employee');
			expect(names()).toEqual(['Eve', 'Dee', 'Cid', 'Bob', 'Ann']);
		});

		it('closes every section when one is open, and opens them all when none is', async () => {
			await readSections([
				{ date: '2026-11-01', employees: EMPLOYEES },
				{ date: '2026-11-02', employees: EMPLOYEES }
			]);
			component.toggleDay('2026-11-01');
			expect(component.anyExpanded).toBe(true);

			component.toggleAll();
			expect(component.isCollapsed('2026-11-01')).toBe(true);
			expect(component.isCollapsed('2026-11-02')).toBe(true);
			expect(component.anyExpanded).toBe(false);

			component.toggleAll();
			expect(component.isCollapsed('2026-11-01')).toBe(false);
			expect(component.isCollapsed('2026-11-02')).toBe(false);
		});

		it('gives a weekly section its last day, and a daily one none', async () => {
			component.duration = 'week';
			await readSections();
			expect(component.sections[0].endDate).toBe('2026-11-07');

			component.duration = 'day';
			component.setOverLimitOnly(false);
			expect(component.sections[0].endDate).toBeNull();
		});
	});
});
