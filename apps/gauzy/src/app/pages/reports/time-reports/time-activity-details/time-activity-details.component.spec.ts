import { ChangeDetectorRef, ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbDialogRef, NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import {
	IEmployee,
	IGetTimeLogReportInput,
	IOrganizationProject,
	IReportDayTaskRow,
	ITask,
	ITimeLog,
	ReportGroupFilterEnum,
	TimeFormatEnum,
	TimeLogType
} from '@gauzy/contracts';
import { Store, TimesheetService } from '@gauzy/ui-core/core';
import { TimeActivityDetailsComponent } from './time-activity-details.component';
import { ITimeActivityDay } from './time-activity-days';

const ADA = { id: 'employee-1', user: { name: 'Ada' } } as IEmployee;
const BOB = { id: 'employee-2', user: { name: 'Bob' } } as IEmployee;
const PROJECT = { id: 'project-1', name: 'Site' } as IOrganizationProject;
const TASK = { id: 'task-1', title: 'Header' } as ITask;

const log = (id: string, startedAt: string, duration: number, extra: Partial<ITimeLog> = {}): ITimeLog =>
	({
		id,
		startedAt,
		stoppedAt: new Date(new Date(startedAt).getTime() + duration * 1000).toISOString(),
		duration,
		logType: TimeLogType.TRACKED,
		timeSlots: [],
		...extra
	}) as unknown as ITimeLog;

/** Lets the dialog's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TimeActivityDetailsComponent', () => {
	const DAYS: ITimeActivityDay[] = [
		{ date: '2026-11-02', employees: [ADA, BOB] },
		{ date: '2026-11-04', employees: [ADA] }
	];

	const build = (
		logs: ITimeLog[] = [],
		entry: IReportDayTaskRow | null = null,
		previous: ITimeLog[] = []
	) => {
		const dialogRef = { close: jest.fn() };
		// Each entry dialog opened closes on its own stream, as a real one does
		const entryDialogs: Subject<unknown>[] = [];
		const dialogService = {
			open: jest.fn(() => {
				const closed = new Subject<unknown>();
				entryDialogs.push(closed);
				return { onClose: closed.asObservable() };
			})
		};
		// The day's read asks for relations; the day before's asks for none
		const timesheet = {
			getTimeLogs: jest.fn(async (_request: IGetTimeLogReportInput, relations: string[]) =>
				relations.length ? logs : previous
			)
		};
		TestBed.configureTestingModule({
			providers: [
				{ provide: NbDialogRef, useValue: dialogRef },
				{ provide: NbDialogService, useValue: dialogService },
				{ provide: TimesheetService, useValue: timesheet },
				{ provide: TranslateService, useValue: { instant: (key: string) => key, getCurrentLang: () => 'en' } },
				{ provide: Store, useValue: { selectedOrganization: { id: 'org-1', name: 'Org' } } },
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } },
				{ provide: ElementRef, useValue: new ElementRef(document.createElement('div')) }
			]
		});
		const component = TestBed.runInInjectionContext(() => new TimeActivityDetailsComponent());
		component.employee = ADA;
		component.date = '2026-11-02';
		component.entry = entry;
		component.project = entry ? PROJECT : null;
		component.rangeStart = '2026-11-01';
		component.rangeEnd = '2026-11-04';
		component.days = DAYS;
		component.request = {
			timeZone: 'UTC',
			startDate: '2026-11-01 00:00:00',
			endDate: '2026-11-04 23:59:59',
			projectIds: ['project-1'],
			groupBy: ReportGroupFilterEnum.date
		} as IGetTimeLogReportInput;
		component.ngOnInit();
		return { component, dialogRef, entryDialogs, timesheet };
	};

	afterEach(() => TestBed.resetTestingModule());

	it("reads the employee's day with the report's own filters, the grouping left out", async () => {
		const { timesheet } = build();
		await settle();

		const [request, relations] = timesheet.getTimeLogs.mock.calls[0];
		expect(request).toMatchObject({
			startDate: '2026-11-02 00:00:00',
			// The next midnight: the API reads `startedAt < endDate`
			endDate: '2026-11-03 00:00:00',
			employeeIds: ['employee-1'],
			projectIds: ['project-1'],
			includeBreaks: true
		});
		expect(request).not.toHaveProperty('groupBy');
		expect(relations).toContain('timeSlots');
	});

	it('adds up the day, leaving breaks out of the figures, and compares it with the day before', async () => {
		const { component } = build(
			[
				log('a', '2026-11-02T09:00:00.000Z', 3600, {
					isBillable: true,
					timeSlots: [{ overall: 1800, duration: 3600 }] as unknown as ITimeLog['timeSlots']
				}),
				log('break', '2026-11-02T10:00:00.000Z', 900, { logType: TimeLogType.BREAK }),
				log('b', '2026-11-02T11:00:00.000Z', 1800, { logType: TimeLogType.MANUAL })
			],
			null,
			[log('before', '2026-11-01T09:00:00.000Z', 3600)]
		);
		await settle();

		expect(component.total).toBe(5400);
		expect(component.breaks).toBe(900);
		expect(component.billable).toBe(3600);
		expect(component.billableShare).toBe(67);
		expect(component.activity).toBe(50);
		expect(component.entries.map((entry) => entry.id)).toEqual(['a', 'b']);
		expect(component.types.map((type) => type.type)).toEqual([TimeLogType.TRACKED, TimeLogType.MANUAL]);
		expect(component.previousDelta).toBe(1800);
		// The break is on the timeline, apart
		expect(component.segments.map((segment) => segment.type)).toEqual(['tracked', 'break', 'manual']);
	});

	it('labels the timeline hours in the report time format, and keys only the kinds of time on it', async () => {
		const { component } = build([
			log('a', '2026-11-02T09:00:00.000Z', 3600),
			log('break', '2026-11-02T10:00:00.000Z', 900, { logType: TimeLogType.BREAK })
		]);
		await settle();

		expect([0, 9, 12, 15, 24].map((hour) => component.tickLabel(hour))).toEqual([
			'12 AM',
			'9 AM',
			'12 PM',
			'3 PM',
			'12 AM'
		]);
		component.timeFormat = TimeFormatEnum.FORMAT_24_HOURS;
		expect([0, 9, 24].map((hour) => component.tickLabel(hour))).toEqual(['00:00', '09:00', '24:00']);

		expect(component.timelineKey.map((item) => item.type)).toEqual(['tracked', 'break']);
	});

	it('marks the entry the dialog was opened from by its task, project, notes and duration', async () => {
		const row: IReportDayTaskRow = { task: TASK, description: 'Fix menu', duration: 1800 };
		const { component } = build(
			[
				log('other-task', '2026-11-02T08:00:00.000Z', 1800, { project: PROJECT, description: 'Fix menu' }),
				log('longer', '2026-11-02T09:00:00.000Z', 3600, {
					task: TASK,
					project: PROJECT,
					description: 'Fix menu'
				}),
				log('it', '2026-11-02T11:00:00.000Z', 1800, { task: TASK, project: PROJECT, description: ' Fix menu ' })
			],
			row
		);
		await settle();

		expect(component.currentId).toBe('it');
		expect(component.segments.filter((segment) => segment.current).map((segment) => segment.id)).toEqual(['it']);
	});

	it('steps through the days the employee has time on and the employees of the day, no longer marking the entry', async () => {
		const row: IReportDayTaskRow = { task: TASK, description: null, duration: 1800 };
		const { component } = build([], row);
		await settle();
		// Nothing before the first day the report has for them
		expect(component.hasPreviousDay).toBe(false);
		expect(component.hasNextDay).toBe(true);
		expect(component.hasPreviousEmployee).toBe(false);
		expect(component.hasNextEmployee).toBe(true);

		component.stepEmployee(1);
		expect(component.employee).toBe(BOB);
		expect(component.entry).toBeNull();
		// Bob has no other day in the report
		expect(component.hasNextDay).toBe(false);
		component.stepDay(1);
		expect(component.date).toBe('2026-11-02');

		// Ada's next day skips the empty 3rd
		component.stepEmployee(-1);
		component.stepDay(1);
		expect(component.date).toBe('2026-11-04');
		expect(component.hasNextDay).toBe(false);
		component.stepDay(1);
		expect(component.date).toBe('2026-11-04');

		component.stepDay(-1);
		expect(component.date).toBe('2026-11-02');
		await settle();
	});

	it('tells the report an entry changed, however the dialog is closed', async () => {
		const { component, dialogRef, entryDialogs, timesheet } = build([log('a', '2026-11-02T09:00:00.000Z', 3600)]);
		await settle();
		expect(component.entryChanged).toBe(false);

		// Dismissed without a change
		component.openEntry(component.entries[0]);
		entryDialogs[0].next(null);
		entryDialogs[0].complete();
		expect(component.entryChanged).toBe(false);

		// Opened again, and saved from that second dialog
		component.openEntry(component.entries[0]);
		expect(entryDialogs).toHaveLength(2);
		const markForCheck = TestBed.inject(ChangeDetectorRef).markForCheck as jest.Mock;
		markForCheck.mockClear();
		entryDialogs[1].next({ id: 'a' });
		// The reload shows at once: no PDF of the day being read again
		expect(component.loading).toBe(true);
		expect(component.exportReady).toBe(false);
		expect(markForCheck).toHaveBeenCalled();
		await settle();
		expect(component.entryChanged).toBe(true);
		// Read again: the day, and the day before, twice each
		expect(timesheet.getTimeLogs).toHaveBeenCalledTimes(4);

		component.close();
		expect(dialogRef.close).toHaveBeenCalledWith(true);
	});

	it('makes the PDF only once the day before has answered, and without the comparison when it fails', async () => {
		const day = [log('a', '2026-11-04T09:00:00.000Z', 3600)];
		const { component, timesheet } = build(day);
		await settle();
		expect(component.exportReady).toBe(true);

		// The day before is read last
		let answerPrevious: (logs: ITimeLog[]) => void = () => undefined;
		timesheet.getTimeLogs.mockImplementation((_request: IGetTimeLogReportInput, relations: string[]) =>
			relations.length ? Promise.resolve(day) : new Promise<ITimeLog[]>((resolve) => (answerPrevious = resolve))
		);
		component.stepDay(1);
		await settle();
		expect(component.loading).toBe(false);
		expect(component.exportReady).toBe(false);

		answerPrevious([log('b', '2026-11-03T09:00:00.000Z', 1800)]);
		await settle();
		expect(component.previousSpent).toBe(1800);
		expect(component.exportReady).toBe(true);

		// The day before cannot be read: the PDF is made without the comparison
		const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			timesheet.getTimeLogs.mockImplementation((_request: IGetTimeLogReportInput, relations: string[]) =>
				relations.length ? Promise.resolve(day) : Promise.reject(new Error('timeout'))
			);
			component.stepDay(-1);
			await settle();
			expect(component.previousSpent).toBeNull();
			expect(component.exportReady).toBe(true);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("bounds a day by its own offset in the report's zone, whatever today's is", async () => {
		const { component } = build();
		await settle();
		component.request = {
			...component.request,
			timeZone: 'America/New_York',
			startDate: '2026-07-01 04:00:00',
			endDate: '2026-07-31 03:59:59'
		} as IGetTimeLogReportInput;
		// A summer day is UTC−4, even read in winter (UTC−5)
		const apiBounds = (date: string) =>
			(component as unknown as { apiBounds(date: string): unknown }).apiBounds(date);
		// It ends at the next midnight: the API reads `startedAt < endDate`, so the day's last second is in
		expect(apiBounds('2026-07-15')).toEqual({ startDate: '2026-07-15 04:00:00', endDate: '2026-07-16 04:00:00' });
		// The report's last day stays inside the report's own end
		expect(apiBounds('2026-07-30')).toEqual({ startDate: '2026-07-30 04:00:00', endDate: '2026-07-31 03:59:59' });
	});

	it("gives an entry without a client of its own its project's client, as the report does", async () => {
		const ACME = { id: 'client-1', name: 'Acme' };
		const { component } = build([
			log('a', '2026-11-02T09:00:00.000Z', 3600, {
				project: { ...PROJECT, organizationContact: ACME } as IOrganizationProject
			})
		]);
		await settle();
		expect(component.clients.map(({ id, name }) => [id, name])).toEqual([['client-1', 'Acme']]);
	});

	it('runs a running entry until now in the hours worked', async () => {
		const startedAt = new Date(Date.now() - 3600 * 1000).toISOString();
		const { component } = build([
			{ ...log('running', startedAt, 0), stoppedAt: null, isRunning: true } as unknown as ITimeLog
		]);
		await settle();
		expect(new Date(component.lastStop as string).getTime()).toBeGreaterThan(new Date(startedAt).getTime());
	});

	it('steps to the first employee of the day when the one shown is not among them', async () => {
		const { component } = build();
		await settle();
		component.employee = { id: 'employee-3' } as IEmployee;
		expect(component.hasPreviousEmployee).toBe(false);
		expect(component.hasNextEmployee).toBe(true);
		component.stepEmployee(1);
		expect(component.employee).toBe(ADA);
		await settle();
	});
});
