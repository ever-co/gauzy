import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbDialogRef, NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { IEmployee, IGetTimeLimitReportInput, ITimeLog, TimeLogType } from '@gauzy/contracts';
import { Store, TimesheetService } from '@gauzy/ui-core/core';
import { ITimeLimitPeriod, ITimeLimitRow, TimeLimitDetailsComponent } from './time-limit-details.component';

const EMPLOYEE = { id: 'employee-1', user: { name: 'Ada' } } as IEmployee;
const line = (duration: number): ITimeLimitRow => ({ employee: EMPLOYEE, duration, durationPercentage: 0, limit: 40 });
const log = (id: string, startedAt: string, duration: number): ITimeLog =>
	({
		id,
		startedAt,
		stoppedAt: new Date(new Date(startedAt).getTime() + duration * 1000).toISOString(),
		duration,
		logType: TimeLogType.TRACKED,
		timeSlots: []
	}) as unknown as ITimeLog;

/** Lets the dialog's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TimeLimitDetailsComponent', () => {
	/** A day period in another zone, for the timeline. */
	interface IPeriodOptions {
		date: string;
		duration: 'day' | 'week' | 'month';
		rangeEnd: string;
		timeZone: string;
	}
	const WEEKS: IPeriodOptions = { date: '2026-11-01', duration: 'week', rangeEnd: '2026-11-21', timeZone: 'UTC' };

	const build = (logs: ITimeLog[] = [], periods: ITimeLimitPeriod[] = [], options: IPeriodOptions = WEEKS) => {
		const dialogRef = { close: jest.fn() };
		// Each entry dialog closes on its own: the last one opened
		const entryDialogs: Subject<unknown>[] = [];
		const entryClosed = (result: unknown) => entryDialogs[entryDialogs.length - 1].next(result);
		const dialogService = {
			open: jest.fn(() => {
				entryDialogs.push(new Subject<unknown>());
				return { onClose: entryDialogs[entryDialogs.length - 1].asObservable() };
			})
		};
		const timesheet = {
			getTimeLogs: jest.fn(async () => logs),
			getTimeLimit: jest.fn(async (): Promise<ITimeLimitPeriod[]> => [])
		};
		TestBed.configureTestingModule({
			providers: [
				{ provide: NbDialogRef, useValue: dialogRef },
				{ provide: NbDialogService, useValue: dialogService },
				{ provide: TimesheetService, useValue: timesheet },
				{ provide: TranslateService, useValue: { instant: (key: string) => key, getCurrentLang: () => 'en' } },
				{ provide: Store, useValue: { selectedOrganization: { id: 'org-1', name: 'Org' } } },
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } }
			]
		});
		const component = TestBed.runInInjectionContext(() => new TimeLimitDetailsComponent());
		component.row = periods[0]?.employees[0] ?? line(3600);
		component.date = options.date;
		component.duration = options.duration;
		component.rangeStart = options.date;
		component.rangeEnd = options.rangeEnd;
		component.periods = periods;
		component.request = {
			timeZone: options.timeZone,
			startDate: `${options.date} 00:00:00`,
			endDate: `${options.rangeEnd} 23:59:59`
		} as IGetTimeLimitReportInput;
		component.ngOnInit();
		return { component, dialogRef, entryClosed, timesheet };
	};

	afterEach(() => TestBed.resetTestingModule());

	it('steps one week at a time inside the report range, opening a week nobody worked on the limit with nothing spent', async () => {
		const periods = [
			{ date: '2026-11-01', employees: [line(3600)] },
			{ date: '2026-11-15', employees: [line(7200)] }
		];
		const { component } = build([], periods);
		expect(component.hasPreviousPeriod).toBe(false);
		expect(component.hasNextPeriod).toBe(true);

		component.stepPeriod(1);
		expect(component.date).toBe('2026-11-08');
		expect(component.row).toMatchObject({ employee: EMPLOYEE, duration: 0, limit: 40 });

		component.stepPeriod(1);
		expect(component.date).toBe('2026-11-15');
		expect(component.row.duration).toBe(7200);
		expect(component.hasNextPeriod).toBe(false);

		component.stepPeriod(1);
		expect(component.date).toBe('2026-11-15');
		component.stepPeriod(-2);
		expect(component.date).toBe('2026-11-01');
		await settle();
	});

	it('counts an entry that starts just outside the period on its nearest day, so the days add up', async () => {
		const { component } = build([
			log('edge', '2026-10-31T23:30:00.000Z', 1800),
			log('inside', '2026-11-03T09:00:00.000Z', 3600)
		]);
		await settle();

		expect(component.days[0]).toEqual({ date: '2026-11-01', duration: 1800 });
		expect(component.days.find((day) => day.date === '2026-11-03')?.duration).toBe(3600);
		expect(component.breakdownTotal).toBe(5400);
	});

	it('tells the report an entry changed, however the dialog is closed', async () => {
		const { component, dialogRef, entryClosed, timesheet } = build();
		await settle();
		expect(component.entryChanged).toBe(false);

		component.openEntry(log('entry', '2026-11-03T09:00:00.000Z', 3600));
		entryClosed(false);
		expect(component.entryChanged).toBe(false);

		component.openEntry(log('entry', '2026-11-03T09:00:00.000Z', 3600));
		entryClosed(true);
		expect(component.entryChanged).toBe(true);
		expect(timesheet.getTimeLogs).toHaveBeenCalledTimes(2);

		component.close();
		expect(dialogRef.close).toHaveBeenCalledWith(true);
		await settle();
	});
	it('puts an entry under its clock time on a day of 23 hours (a DST change)', async () => {
		// New York springs forward on 2026-03-08: noon to 13:00 local is 16:00 to 17:00 UTC.
		const { component } = build([log('noon', '2026-03-08T16:00:00.000Z', 3600)], [], {
			date: '2026-03-08',
			duration: 'day',
			rangeEnd: '2026-03-08',
			timeZone: 'America/New_York'
		});
		await settle();

		const [segment] = component.timeline[0].segments;
		expect(segment.left).toBeCloseTo(50, 5);
		expect(segment.width).toBeCloseTo(100 / 24, 5);
	});

	it('keeps an entry its width across the repeated hour of a fall-back day (a DST change)', async () => {
		// New York falls back on 2026-11-01 at 02:00 EDT (06:00 UTC): 01:50 EDT to 01:10 EST is 20 minutes.
		const { component } = build([log('repeat', '2026-11-01T05:50:00.000Z', 1200)], [], {
			date: '2026-11-01',
			duration: 'day',
			rangeEnd: '2026-11-01',
			timeZone: 'America/New_York'
		});
		await settle();

		const segments = component.timeline[0].segments;
		expect(segments).toHaveLength(2);
		expect(segments[0].left).toBeCloseTo((110 * 60) / 864, 5); // 01:50
		expect(segments[1].left).toBeCloseTo((60 * 60) / 864, 5); // 01:00, the second time
		expect(segments[0].width + segments[1].width).toBeCloseTo((100 * 20) / 1440, 5);
		expect(new Set(segments.map((segment) => segment.id)).size).toBe(2);
	});

	it('keeps an entry its width when it ends just where the clocks fall back', async () => {
		// 01:50 EDT to 01:00 EST (06:00 UTC, the change itself) is 10 minutes.
		const { component } = build([log('edge', '2026-11-01T05:50:00.000Z', 600)], [], {
			date: '2026-11-01',
			duration: 'day',
			rangeEnd: '2026-11-01',
			timeZone: 'America/New_York'
		});
		await settle();

		const [segment] = component.timeline[0].segments;
		expect(segment.left).toBeCloseTo((110 * 60) / 864, 5); // 01:50
		expect(segment.width).toBeCloseTo((100 * 10) / 1440, 5);
	});

	it('reads the line anew after an entry changed, so the headline figures follow it', async () => {
		const periods = [{ date: '2026-11-01', employees: [line(3600)] }];
		const { component, entryClosed, timesheet } = build([], periods);
		await settle();
		timesheet.getTimeLimit.mockResolvedValueOnce([{ date: '2026-11-01', employees: [line(1800)] }]);

		component.openEntry(log('entry', '2026-11-03T09:00:00.000Z', 1800));
		entryClosed(true);
		await settle();

		expect(component.row.duration).toBe(1800);
		expect(component.periods[0].employees[0].duration).toBe(1800);
		expect(timesheet.getTimeLimit).toHaveBeenCalledWith(
			expect.objectContaining({ employeeIds: [EMPLOYEE.id], startDate: '2026-11-01 00:00:00' })
		);
	});

	describe('after an entry changed', () => {
		const changeEntry = (entryClosed: (result: unknown) => void, component: TimeLimitDetailsComponent) => {
			component.openEntry(log('entry', '2026-11-03T09:00:00.000Z', 1800));
			entryClosed(true);
		};

		it('keeps the newest read of the line when two reads answer out of order', async () => {
			const periods = [{ date: '2026-11-01', employees: [line(3600)] }];
			const { component, entryClosed, timesheet } = build([], periods);
			await settle();
			let answerFirst: (value: ITimeLimitPeriod[]) => void = () => undefined;
			timesheet.getTimeLimit
				.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve))) // the first change's read
				.mockResolvedValueOnce([]) // its period before
				.mockResolvedValueOnce([{ date: '2026-11-01', employees: [line(900)] }]) // the second change's read
				.mockResolvedValueOnce([]);

			changeEntry(entryClosed, component);
			changeEntry(entryClosed, component);
			await settle();
			expect(component.row.duration).toBe(900);

			answerFirst([{ date: '2026-11-01', employees: [line(1800)] }]);
			await settle();
			expect(component.row.duration).toBe(900);
			expect(component.periods[0].employees[0].duration).toBe(900);
		});

		it('keeps the change for its own period when the dialog moved on before the line was read', async () => {
			const periods = [
				{ date: '2026-11-01', employees: [line(3600)] },
				{ date: '2026-11-08', employees: [line(7200)] }
			];
			const { component, entryClosed, timesheet } = build([], periods);
			await settle();
			let answer: (value: ITimeLimitPeriod[]) => void = () => undefined;
			timesheet.getTimeLimit.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));

			changeEntry(entryClosed, component);
			component.stepPeriod(1);
			await settle();
			expect(component.row.duration).toBe(7200);

			answer([{ date: '2026-11-01', employees: [line(1800)] }]);
			await settle();
			expect(component.row.duration).toBe(7200); // the period shown is not the one read

			component.stepPeriod(-1);
			await settle();
			expect(component.row.duration).toBe(1800);
		});

		it('reads again the line an entry was moved to, holding its PDF back until then', async () => {
			const OTHER = { id: 'employee-2', user: { name: 'Grace' } } as IEmployee;
			const periods = [
				{ date: '2026-11-01', employees: [line(3600)] },
				{ date: '2026-11-08', employees: [line(7200), { ...line(1800), employee: OTHER }] }
			];
			const { component, entryClosed, timesheet } = build([], periods);
			await settle();
			let answer: (value: ITimeLimitPeriod[]) => void = () => undefined;
			timesheet.getTimeLimit
				.mockResolvedValueOnce([{ date: '2026-11-01', employees: [line(1800)] }]) // the line shown
				.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve))); // the line moved to

			component.openEntry(log('entry', '2026-11-03T09:00:00.000Z', 1800));
			// Saved to Grace, in the next week
			entryClosed({
				...log('entry', '2026-11-10T09:00:00.000Z', 1800),
				employeeId: OTHER.id
			});
			expect(timesheet.getTimeLimit).toHaveBeenCalledWith(
				expect.objectContaining({ employeeIds: [OTHER.id], startDate: '2026-11-08 00:00:00' })
			);

			component.stepPeriod(1);
			component.stepEmployee(1);
			await settle();
			expect(component.row.employee.id).toBe(OTHER.id);
			expect(component.exportReady).toBe(false);

			answer([{ date: '2026-11-08', employees: [{ ...line(3600), employee: OTHER }] }]);
			await settle();
			expect(component.row.duration).toBe(3600);
			expect(component.exportReady).toBe(true);
		});

		it('reads the line of a period with nothing in it yet when an entry moved there', async () => {
			const periods = [{ date: '2026-11-01', employees: [line(3600)] }];
			const { component, entryClosed, timesheet } = build([], periods);
			await settle();
			let answer: (value: ITimeLimitPeriod[]) => void = () => undefined;
			timesheet.getTimeLimit
				.mockResolvedValueOnce([{ date: '2026-11-01', employees: [line(1800)] }]) // the line shown
				.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve))); // the week moved to

			component.openEntry(log('entry', '2026-11-03T09:00:00.000Z', 1800));
			entryClosed(log('entry', '2026-11-10T09:00:00.000Z', 1800)); // its date moved to the next week
			expect(timesheet.getTimeLimit).toHaveBeenCalledWith(
				expect.objectContaining({ employeeIds: [EMPLOYEE.id], startDate: '2026-11-08 00:00:00' })
			);

			component.stepPeriod(1);
			await settle();
			expect(component.row.duration).toBe(0);
			expect(component.exportReady).toBe(false);

			answer([{ date: '2026-11-08', employees: [line(1800)] }]);
			await settle();
			expect(component.row.duration).toBe(1800);
			expect(component.exportReady).toBe(true);
		});

		it('holds the PDF back while the line is read, and offers to read it again when that fails', async () => {
			const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
			const periods = [{ date: '2026-11-01', employees: [line(3600)] }];
			const { component, entryClosed, timesheet } = build([], periods);
			await settle();
			expect(component.exportReady).toBe(true);
			timesheet.getTimeLimit.mockRejectedValueOnce(new Error('down'));

			changeEntry(entryClosed, component);
			expect(component.exportReady).toBe(false);
			await settle();
			expect(component.rowStale).toBe(true);
			expect(component.exportReady).toBe(false);

			timesheet.getTimeLimit.mockResolvedValueOnce([{ date: '2026-11-01', employees: [line(1800)] }]);
			component.retryRow();
			await settle();
			expect(component.rowStale).toBe(false);
			expect(component.exportReady).toBe(true);
			expect(component.row.duration).toBe(1800);
			error.mockRestore();
		});
	});
});
