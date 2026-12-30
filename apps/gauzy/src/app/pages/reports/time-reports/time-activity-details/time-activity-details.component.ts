// cspell:ignore untils
import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	ElementRef,
	inject,
	Input,
	OnInit
} from '@angular/core';
import { NbDialogRef, NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService } from '@ngx-translate/core';
import moment from 'moment-timezone';
import { filter, tap } from 'rxjs/operators';
import { omit } from 'underscore';
import {
	IEmployee,
	IGetTimeLogReportInput,
	IOrganizationProject,
	IReportDayTaskRow,
	ITimeLog,
	TimeFormatEnum,
	TimeLogType
} from '@gauzy/contracts';
import { Store, TimesheetService } from '@gauzy/ui-core/core';
import { ViewTimeLogModalComponent } from '@gauzy/ui-core/shared';
import {
	ITimeLimitPrintDocument,
	printTimeLimitDetails
} from '../../time-limit-report/time-limit-details/time-limit-details-print';
import { ITimeActivityDay } from './time-activity-days';

/** A project (or no project) and the time logged against it on the day. */
interface ITimeActivityProject {
	id: string;
	project: IOrganizationProject | null;
	duration: number;
	share: number;
}

/** A client (or no client) and the time logged for it on the day. */
interface ITimeActivityClient {
	id: string;
	name: string | null;
	duration: number;
	share: number;
}

/** A task (or the entries without one, per project) and the time logged against it on the day. */
interface ITimeActivityTask {
	id: string;
	taskId: string | null;
	projectId: string | null;
	title: string | null;
	projectName: string | null;
	duration: number;
	entries: number;
}

/** How the day's time splits by the way it was logged. */
interface ITimeActivityTypeShare {
	type: TimeLogType;
	label: string;
	duration: number;
	share: number;
}

/** One mark on the day's timeline: where a time log falls within the day. */
interface ITimeActivitySegment {
	id: string;
	type: string;
	left: number;
	width: number;
	tooltip: string;
	/** The entry the dialog was opened from. */
	current: boolean;
}

/** How many tasks the dialog lists. */
const MAX_TASKS = 8;

/** Below this average activity a time entry is marked as low (as in the limits report's details). */
const LOW_ACTIVITY = 20;

/** The hour lines of the timeline, every three hours; every sixth hour is labelled. */
const TIMELINE_TICKS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

const API_DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss';

/** The types worked time splits into, in the order the dialog lists them. */
const TYPE_ORDER: { type: TimeLogType; label: string }[] = [
	{ type: TimeLogType.TRACKED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.TRACKED' },
	{ type: TimeLogType.MANUAL, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.MANUAL' },
	{ type: TimeLogType.IDLE, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.IDLE' },
	{ type: TimeLogType.RESUMED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.RESUMED' }
];

/** Seconds as `HH:mm:ss`, the way the report writes durations. */
function formatDuration(seconds: number): string {
	const total = Math.max(Math.round(Number(seconds) || 0), 0);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** A text the report may leave empty, as one value to compare. */
function textOf(value: string | null | undefined): string {
	return (value ?? '').trim();
}

/**
 * The details of one row of the Time & Activity report: the employee's day the entry belongs to - the time, activity,
 * billable share and hours worked, how it compares with the day before, and where the time went on a timeline, by
 * type, project, client and task, entry by entry, with the entry the dialog was opened from marked - and saves all of
 * it as a PDF.
 *
 * Everything is read from the employee's time logs for that day, with the report's own filters, so it agrees with the
 * report. The arrows step to the day before or after (inside the report's range) or to the next employee of that day
 * without closing. Closes with `true` when an entry was changed from here, so the report can reload; a close by Esc
 * or the backdrop has no result, so the report reads `entryChanged` too.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-time-activity-details',
	templateUrl: './time-activity-details.component.html',
	styleUrls: ['./time-activity-details.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false,
	host: {
		'(document:keydown)': 'onKeydown($event)'
	}
})
export class TimeActivityDetailsComponent implements OnInit {
	private readonly _dialogRef = inject<NbDialogRef<TimeActivityDetailsComponent>>(NbDialogRef);
	private readonly _dialogService = inject(NbDialogService);
	private readonly _timesheetService = inject(TimesheetService);
	private readonly _translateService = inject(TranslateService);
	private readonly _store = inject(Store);
	private readonly _cd = inject(ChangeDetectorRef);
	private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);

	/** The employee whose day is shown. */
	@Input() employee: IEmployee | null;
	/** The day shown (YYYY-MM-DD, in the report's zone). */
	@Input() date: string;
	/** The report row the dialog was opened from, and its project: its entry is marked in the lists. */
	@Input() entry: IReportDayTaskRow | null = null;
	@Input() project: IOrganizationProject | null = null;
	/** The request the report was loaded with. */
	@Input() request: IGetTimeLogReportInput;
	/** The first and last day of the report's date range (YYYY-MM-DD). */
	@Input() rangeStart: string | null;
	@Input() rangeEnd: string | null;
	/** The time format the report's filters chose. */
	@Input() timeFormat: TimeFormatEnum | undefined;
	/** Every day of the report and its employees, for the arrows. */
	@Input() days: ITimeActivityDay[] = [];

	public readonly ticks = TIMELINE_TICKS;
	public readonly lowActivity = LOW_ACTIVITY;

	public projects: ITimeActivityProject[] = [];
	public clients: ITimeActivityClient[] = [];
	public tasks: ITimeActivityTask[] = [];
	public types: ITimeActivityTypeShare[] = [];
	public segments: ITimeActivitySegment[] = [];
	/** The day's worked time entries, oldest first. */
	public entries: ITimeLog[] = [];
	/** The time worked on the day, breaks left out. */
	public total = 0;
	public billable = 0;
	/** Time on breaks: shown apart, never counted in the figures. */
	public breaks = 0;
	/** Average activity over the day's time slots, as a whole percentage; `null` with no slots. */
	public activity: number | null = null;
	/** Each entry's own average activity, by log id; missing for an entry without slots. */
	public entryActivity = new Map<string, number>();
	public firstStart: Date | string | null = null;
	public lastStop: Date | string | null = null;
	/** The time worked the day before; `null` until read or when it could not be. */
	public previousSpent: number | null = null;
	/** The id of the entry the dialog was opened from, once found among the day's entries. */
	public currentId: string | null = null;
	public loading = false;
	public failed = false;

	/** An entry was changed from here: the report behind is out of date. */
	private changed = false;
	/** The latest read started: an older one that answers later is dropped. */
	private loadTicket = 0;
	/** An entry is open in its own dialog on top of this one: the arrow keys are its, not ours. */
	private entryOpen = false;
	/** The day before is being read: the PDF waits for its comparison. */
	private previousLoading = false;

	/** Whether an entry was changed from here, however the dialog is closed. */
	get entryChanged(): boolean {
		return this.changed;
	}

	/**
	 * Whether the PDF can be made: the day's entries are in, and the read of the day before has answered (when it
	 * fails, the PDF is made without the comparison, as the dialog shows none).
	 */
	get exportReady(): boolean {
		return !this.loading && !this.failed && !this.previousLoading;
	}

	ngOnInit(): void {
		if (!this.employee || !this.date) {
			return;
		}
		this.load();
	}

	/** The arrow keys step between days, as the arrows in the header do (bound in the component's `host`). */
	onKeydown(event: KeyboardEvent): void {
		const target = event.target as HTMLElement | null;
		if (
			this.entryOpen ||
			target?.closest('input, textarea, select, [contenteditable="true"]') ||
			event.altKey ||
			event.ctrlKey
		) {
			return;
		}
		if (event.key === 'ArrowLeft') {
			this.stepDay(-1);
		} else if (event.key === 'ArrowRight') {
			this.stepDay(1);
		}
	}

	// ── Figures ─────────────────────────────────────────────────────────────

	get timeZone(): string {
		const timeZone = this.request?.timeZone;
		return timeZone && moment.tz.zone(timeZone) ? timeZone : moment.tz.guess();
	}

	get employeeName(): string {
		const user = this.employee?.user;
		return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ');
	}

	/** The change from the day before, in seconds; `null` until known. */
	get previousDelta(): number | null {
		return this.previousSpent === null ? null : this.total - this.previousSpent;
	}

	/** `+` or `−`, for the comparison line. */
	get previousDeltaSign(): string {
		return (this.previousDelta ?? 0) > 0 ? '+' : '−';
	}

	/** The size of the change from the day before, in seconds. */
	get previousDeltaSize(): number {
		return Math.abs(this.previousDelta ?? 0);
	}

	get billableShare(): number {
		return this.percentOf(this.billable, this.total);
	}

	// ── Navigation ──────────────────────────────────────────────────────────

	private get dayEmployees(): IEmployee[] {
		return this.days.find((day) => day.date === this.date)?.employees ?? [];
	}

	private get employeeIndex(): number {
		return this.dayEmployees.findIndex((employee) => employee.id === this.employee?.id);
	}

	get hasPreviousDay(): boolean {
		return this.workedDay(-1) !== null;
	}

	get hasNextDay(): boolean {
		return this.workedDay(1) !== null;
	}

	get hasPreviousEmployee(): boolean {
		return this.employeeIndex > 0;
	}

	/** The next employee of the day; the first one when the employee shown is not among the day's. */
	get hasNextEmployee(): boolean {
		return this.employeeIndex < this.dayEmployees.length - 1;
	}

	/** The day `step` days away. */
	private dayAway(step: number): string {
		return moment(this.date, 'YYYY-MM-DD').add(step, 'day').format('YYYY-MM-DD');
	}

	/** Whether a day is inside the report's range. */
	private inRange(date: string): boolean {
		return (!this.rangeStart || date >= this.rangeStart) && (!this.rangeEnd || date <= this.rangeEnd);
	}

	/**
	 * The nearest day before (`step` < 0) or after the one shown on which the employee has time in the report, inside
	 * its range; `null` when there is none.
	 */
	private workedDay(step: number): string | null {
		const id = this.employee?.id;
		if (!id || !step) {
			return null;
		}
		const worked = (this.days ?? [])
			.filter((day) => this.inRange(day.date) && day.employees.some((employee) => employee.id === id))
			.map((day) => day.date)
			.sort();
		return step > 0
			? worked.find((date) => date > this.date) ?? null
			: [...worked].reverse().find((date) => date < this.date) ?? null;
	}

	/**
	 * Steps back or on to the employee's previous or next day with time in the report, skipping the days without
	 * any: an arrow never opens an empty day.
	 */
	stepDay(step: number): void {
		const date = this.workedDay(step);
		if (!date) {
			return;
		}
		this.date = date;
		this.forgetEntry();
		this.load();
	}

	/**
	 * Steps to the employee before or after, on the same day. When the employee shown is not among the day's, the
	 * next one is the day's first, so the arrows never leave the dialog stuck.
	 */
	stepEmployee(step: number): void {
		const index = this.employeeIndex;
		const employee = index < 0 ? (step > 0 ? this.dayEmployees[0] : undefined) : this.dayEmployees[index + step];
		if (!employee) {
			return;
		}
		this.employee = employee;
		this.forgetEntry();
		this.load();
	}

	/** Off the day the dialog was opened on: no entry of it is marked any more. */
	private forgetEntry(): void {
		this.entry = null;
		this.project = null;
	}

	// ── Links and actions ───────────────────────────────────────────────────

	/** A project's own page; `null` without a project. */
	projectLink(projectId: string | null | undefined): string[] | null {
		return projectId ? ['/pages/organization/projects/view', projectId] : null;
	}

	/** A task's own page; `null` without a task. */
	taskLink(taskId: string | null | undefined): string[] | null {
		return taskId ? ['/pages/tasks/view', taskId] : null;
	}

	/** The employee's timesheet and screenshots, for the day. */
	readonly timesheetLink = ['/pages/employees/timesheets/daily'];
	readonly screenshotsLink = ['/pages/employees/activity/screenshots'];

	get dayParams(): Record<string, string> {
		return { date: this.date, employeeId: this.employee?.id };
	}

	/** What the button that opens an entry reads out: which entry it is, by its time and task. */
	entryLabel(log: ITimeLog): string {
		const t = (key: string) => this._translateService.instant(key);
		const until =
			log.isRunning || !log.stoppedAt ? t('REPORT_PAGE.TIME_LIMIT.DETAILS.RUNNING') : this.clock(log.stoppedAt);
		const task = log.task?.title || t('REPORT_PAGE.NO_TASK');
		return `${t('REPORT_PAGE.TIME_LIMIT.DETAILS.OPEN_ENTRY')}: ${this.clock(log.startedAt)} – ${until}, ${task}`;
	}

	/** An entry's own average activity, as a whole percentage; `null` without slots. */
	activityOf(log: ITimeLog): number | null {
		return this.entryActivity.has(log.id) ? this.entryActivity.get(log.id) : null;
	}

	/**
	 * Opens an entry in the time log dialog, which shows it in full and edits or deletes it for whoever may. A change
	 * made there reloads this dialog, and the report once this one closes.
	 */
	openEntry(log: ITimeLog): void {
		this.entryOpen = true;
		this._dialogService
			.open(ViewTimeLogModalComponent, {
				context: { timeLog: log },
				dialogClass: 'view-log-dialog'
			})
			.onClose.pipe(
				tap(() => (this.entryOpen = false)),
				filter((result) => !!result),
				tap(() => {
					this.changed = true;
					this.load();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Opens the print dialog on a print-only page of everything the dialog shows - the figures, the breakdowns and
	 * every time entry - where it is saved as a PDF (or printed).
	 */
	downloadPdf(): void {
		// Never a PDF of a day still being read, or of one that could not be
		if (!this.exportReady) {
			return;
		}
		const locale = this._translateService.getCurrentLang() || 'en';
		const t = (key: string, params?: Record<string, unknown>) => this._translateService.instant(key, params);
		const d = (key: string, params?: Record<string, unknown>) => t('REPORT_PAGE.TIME_LIMIT.DETAILS.' + key, params);
		const title = t('REPORT_PAGE.TIME_ACTIVITY.DETAILS.TITLE');
		const share = (value: number) => `${value}%`;

		const comparison =
			this.previousDelta === null
				? null
				: this.previousDelta === 0
					? d('SAME_AS_PREVIOUS_DAY')
					: d('VS_PREVIOUS_DAY', { delta: this.previousDeltaSign + formatDuration(this.previousDeltaSize) });

		const pdf: ITimeLimitPrintDocument = {
			lang: locale,
			rtl: ['ar', 'he'].includes(locale),
			title: [title, this.employeeName, this.date].filter(Boolean).join(' - '),
			organization: this._store.selectedOrganization?.name ?? null,
			printedOn: d('PRINTED_ON', { date: moment().locale(locale).format('LL') }),
			heading: `${title} · ${this.employeeName || t('REPORT_PAGE.NO_EMPLOYEE')}`,
			period: moment(this.date, 'YYYY-MM-DD').locale(locale).format('LL'),
			notes: [],
			figures: [
				{ label: t('REPORT_PAGE.TIME'), value: formatDuration(this.total), sub: comparison },
				{ label: d('AVG_ACTIVITY'), value: this.activity !== null ? share(this.activity) : '—' },
				{ label: d('BILLABLE'), value: formatDuration(this.billable), sub: share(this.billableShare) },
				{
					label: d('WORKED_BETWEEN'),
					value: this.firstStart ? `${this.clock(this.firstStart)} – ${this.clock(this.lastStop)}` : '—'
				}
			],
			secondaryFigures: [],
			tables: [
				{
					title: d('TIME_SPLIT'),
					caption: this.breaks > 0 ? d('BREAKS_NOTE', { duration: formatDuration(this.breaks) }) : null,
					columns: [
						{ label: d('TYPE') },
						{ label: t('REPORT_PAGE.DURATION'), numeric: true },
						{ label: '%', numeric: true }
					],
					rows: this.types.map((item) => [t(item.label), formatDuration(item.duration), share(item.share)])
				},
				{
					title: d('BY_PROJECT'),
					columns: [
						{ label: t('REPORT_PAGE.PROJECT') },
						{ label: t('REPORT_PAGE.DURATION'), numeric: true },
						{ label: '%', numeric: true }
					],
					rows: this.projects.map((item) => [
						item.project?.name || t('REPORT_PAGE.NO_PROJECT'),
						formatDuration(item.duration),
						share(item.share)
					])
				},
				{
					title: d('BY_CLIENT'),
					columns: [
						{ label: t('REPORT_PAGE.CLIENT') },
						{ label: t('REPORT_PAGE.DURATION'), numeric: true },
						{ label: '%', numeric: true }
					],
					rows: this.clients.map((item) => [
						item.name || t('REPORT_PAGE.NO_CLIENT'),
						formatDuration(item.duration),
						share(item.share)
					])
				},
				{
					title: d('TOP_TASKS'),
					columns: [
						{ label: d('TASK') },
						{ label: t('REPORT_PAGE.PROJECT') },
						{ label: d('ENTRIES'), numeric: true },
						{ label: t('REPORT_PAGE.DURATION'), numeric: true }
					],
					rows: this.tasks.map((task) => [
						task.title || t('REPORT_PAGE.NO_TASK'),
						task.projectName || t('REPORT_PAGE.NO_PROJECT'),
						String(task.entries),
						formatDuration(task.duration)
					])
				},
				{
					title: d('ENTRIES'),
					caption: String(this.entries.length),
					columns: [
						{ label: t('REPORT_PAGE.TIME') },
						{ label: d('TASK') },
						{ label: d('TYPE') },
						{ label: t('REPORT_PAGE.ACTIVITY'), numeric: true },
						{ label: t('REPORT_PAGE.DURATION'), numeric: true }
					],
					rows: this.entries.map((log) => {
						const activity = this.activityOf(log);
						return [
							`${this.clock(log.startedAt)} – ${log.stoppedAt ? this.clock(log.stoppedAt) : d('RUNNING')}`,
							{
								text: `${log.task?.title || t('REPORT_PAGE.NO_TASK')} · ${
									log.project?.name || t('REPORT_PAGE.NO_PROJECT')
								}`,
								sub: log.description || null
							},
							d(log.logType || TimeLogType.TRACKED),
							{
								text: activity === null ? '—' : share(activity),
								strong: activity !== null && activity < LOW_ACTIVITY
							},
							formatDuration(log.duration)
						];
					})
				}
			]
		};

		printTimeLimitDetails(pdf);
	}

	/** Where an hour mark sits on the timeline. */
	tickPosition(hour: number): number {
		return (hour / 24) * 100;
	}

	/** An hour mark's label, in the time format the report shows: `06:00`, or `6 AM`. */
	tickLabel(hour: number): string {
		const format = this.timeFormat ?? this._store.selectedOrganization?.timeFormat;
		if (format === TimeFormatEnum.FORMAT_24_HOURS) {
			return `${String(hour).padStart(2, '0')}:00`;
		}
		const clock = hour % 12 || 12;
		return `${clock} ${hour % 24 < 12 ? 'AM' : 'PM'}`;
	}

	/** The kinds of time on the timeline, in the order the key lists them, with their labels. */
	get timelineKey(): { type: string; label: string }[] {
		const present = new Set(this.segments.map((segment) => segment.type));
		return [
			...TYPE_ORDER.map(({ type, label }) => ({ type: type.toLowerCase(), label })),
			{ type: TimeLogType.BREAK.toLowerCase(), label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.BREAK' }
		].filter(({ type }) => present.has(type));
	}

	close(): void {
		this._dialogRef.close(this.changed);
	}

	// ── Loading ─────────────────────────────────────────────────────────────

	/** Reads everything shown about the day. */
	private load(): void {
		this.resetBreakdown();
		this.loadBreakdown();
		this.loadPrevious();
	}

	private resetBreakdown(): void {
		this.projects = [];
		this.clients = [];
		this.tasks = [];
		this.types = [];
		this.segments = [];
		this.entries = [];
		this.total = 0;
		this.billable = 0;
		this.breaks = 0;
		this.activity = null;
		this.entryActivity = new Map();
		this.firstStart = null;
		this.lastStop = null;
		this.previousSpent = null;
		this.currentId = null;
	}

	/** A time of day in the report's zone, in the time format the report shows. */
	private clock(value: Date | string): string {
		const locale = this._translateService.getCurrentLang() || 'en';
		const format = this.timeFormat ?? this._store.selectedOrganization?.timeFormat;
		const clock = format === TimeFormatEnum.FORMAT_24_HOURS ? 'HH:mm' : 'hh:mm A';
		return moment.utc(value).tz(this.timeZone).locale(locale).format(clock);
	}

	/**
	 * The UTC bounds the API is asked for, for one local day, kept inside the report's own. The day's midnights are
	 * read in the report's zone with that day's own offset, so a day across a DST change keeps its hours. The day ends
	 * at the next midnight: the API reads `startedAt < endDate`, so an entry started in the day's last second is in.
	 */
	private apiBounds(date: string, clamp = true): { startDate: string; endDate: string } {
		const dayStart = moment.tz(date, 'YYYY-MM-DD', this.timeZone).startOf('day');
		const nextDayStart = dayStart.clone().add(1, 'day');
		let startDate = dayStart.clone().utc().format(API_DATE_FORMAT);
		let endDate = nextDayStart.clone().utc().format(API_DATE_FORMAT);
		if (clamp && typeof this.request.startDate === 'string' && this.request.startDate > startDate) {
			startDate = this.request.startDate;
		}
		if (clamp && typeof this.request.endDate === 'string' && this.request.endDate < endDate) {
			endDate = this.request.endDate;
		}
		return { startDate, endDate };
	}

	/** The report's own filters, for the employee and one day; the grouping is not a log filter. */
	private dayRequest(date: string, clamp = true): IGetTimeLogReportInput {
		return {
			...omit(this.request, 'groupBy'),
			...this.apiBounds(date, clamp),
			employeeIds: [this.employee.id]
		};
	}

	/**
	 * Reads the employee's time logs of the day - breaks included, to show them apart - with their slots' activity,
	 * and folds them into the dialog's figures, timeline and lists.
	 */
	private async loadBreakdown(): Promise<void> {
		if (!this.employee?.id || !this.request) {
			return;
		}

		const ticket = ++this.loadTicket;
		this.loading = true;
		this.failed = false;
		// A reload can start outside this view's events (a change saved in the entry's own dialog): show it now
		this._cd.markForCheck();

		try {
			// Breaks too, to show them apart (a report filter, which the log read takes as the limits report's does)
			const request: IGetTimeLogReportInput = { ...this.dayRequest(this.date), includeBreaks: true };
			const logs = await this._timesheetService.getTimeLogs(request, [
				'project',
				// The client a log without its own takes from its project, as the report does
				'project.organizationContact',
				'task',
				'organizationContact',
				'employee.user',
				'timeSlots'
			]);
			if (ticket !== this.loadTicket) {
				return;
			}
			this.buildBreakdown(logs || []);
			this.revealCurrent();
		} catch (error) {
			if (ticket !== this.loadTicket) {
				return;
			}
			console.error('Error while loading the time and activity details', error);
			this.failed = true;
		} finally {
			if (ticket === this.loadTicket) {
				this.loading = false;
				this._cd.markForCheck();
			}
		}
	}

	/** Reads the time the employee worked the day before, with the report's filters, for the comparison under "Time". */
	private async loadPrevious(): Promise<void> {
		if (!this.employee?.id || !this.request) {
			return;
		}
		const ticket = this.loadTicket;
		this.previousLoading = true;
		try {
			const logs = await this._timesheetService.getTimeLogs(this.dayRequest(this.dayAway(-1), false), []);
			if (ticket !== this.loadTicket) {
				return;
			}
			this.previousSpent = (logs || [])
				.filter((log) => log.logType !== TimeLogType.BREAK)
				.reduce((sum, log) => sum + (Number(log.duration) || 0), 0);
		} catch (error) {
			console.error('Error while loading the day before of the time and activity details', error);
		} finally {
			// A newer read of the day before is under way: it, not this one, ends the wait
			if (ticket === this.loadTicket) {
				this.previousLoading = false;
			}
			this._cd.markForCheck();
		}
	}

	/**
	 * The entry the dialog was opened from, among the day's: the report row names it by its task, project, notes and
	 * duration (it carries no id). A running entry has grown since, so the duration is let go when nothing else
	 * matches.
	 */
	private findCurrent(logs: ITimeLog[]): string | null {
		const entry = this.entry;
		if (!entry) {
			return null;
		}
		const taskId = entry.task?.id ?? null;
		const projectId = this.project?.id ?? null;
		const notes = textOf(entry.description);
		const same = logs.filter(
			(log) =>
				(log.task?.id ?? log.taskId ?? null) === taskId &&
				(log.project?.id ?? log.projectId ?? null) === projectId &&
				textOf(log.description) === notes
		);
		const exact = same.find((log) => Number(log.duration) === Number(entry.duration));
		return (exact ?? (same.length === 1 ? same[0] : null))?.id ?? null;
	}

	/** Brings the marked entry into view, once the list shows it. */
	private revealCurrent(): void {
		if (!this.currentId) {
			return;
		}
		setTimeout(() =>
			this._host.nativeElement.querySelector('.agenda-row--current')?.scrollIntoView({ block: 'nearest' })
		);
	}

	private buildBreakdown(logs: ITimeLog[]): void {
		const sorted = [...logs].sort((a, b) => moment(a.startedAt).valueOf() - moment(b.startedAt).valueOf());
		const worked = sorted.filter((log) => log.logType !== TimeLogType.BREAK);

		const byProject = new Map<string, ITimeActivityProject>();
		const byClient = new Map<string, ITimeActivityClient>();
		const byTask = new Map<string, ITimeActivityTask>();
		const byType = new Map<TimeLogType, number>();
		const entryActivity = new Map<string, number>();
		let total = 0;
		let billable = 0;
		let slotOverall = 0;
		let slotDuration = 0;

		for (const log of worked) {
			const duration = Number(log.duration) || 0;
			total += duration;

			const projectId = log.project?.id || 'none';
			const project = byProject.get(projectId) || {
				id: projectId,
				project: log.project || null,
				duration: 0,
				share: 0
			};
			project.duration += duration;
			byProject.set(projectId, project);

			// The log's own client, or else its project's, as the report attributes it
			const contact = log.organizationContact ?? log.project?.organizationContact ?? null;
			const clientId = contact?.id || 'none';
			const client = byClient.get(clientId) || {
				id: clientId,
				name: contact?.name || null,
				duration: 0,
				share: 0
			};
			client.duration += duration;
			byClient.set(clientId, client);

			const taskId = log.task?.id ? `task:${log.task.id}` : `none:${projectId}`;
			const task = byTask.get(taskId) || {
				id: taskId,
				taskId: log.task?.id || null,
				projectId: log.project?.id || null,
				title: log.task?.title || null,
				projectName: log.project?.name || null,
				duration: 0,
				entries: 0
			};
			task.duration += duration;
			task.entries += 1;
			byTask.set(taskId, task);

			const type = (log.logType as TimeLogType) || TimeLogType.TRACKED;
			byType.set(type, (byType.get(type) || 0) + duration);

			if (log.isBillable) {
				billable += duration;
			}

			let logOverall = 0;
			let logDuration = 0;
			for (const slot of log.timeSlots || []) {
				logOverall += Number(slot.overall) || 0;
				logDuration += Number(slot.duration) || 0;
			}
			if (logDuration > 0) {
				entryActivity.set(log.id, Math.round((logOverall * 100) / logDuration));
			}
			slotOverall += logOverall;
			slotDuration += logDuration;
		}

		this.total = total;
		this.projects = [...byProject.values()]
			.map((project) => ({ ...project, share: this.percentOf(project.duration, total) }))
			.sort((a, b) => b.duration - a.duration);

		// A client list that only says "no client" adds nothing
		const clients = [...byClient.values()]
			.map((client) => ({ ...client, share: this.percentOf(client.duration, total) }))
			.sort((a, b) => b.duration - a.duration);
		this.clients = clients.some((client) => client.id !== 'none') ? clients : [];

		this.tasks = [...byTask.values()].sort((a, b) => b.duration - a.duration).slice(0, MAX_TASKS);

		this.types = TYPE_ORDER.filter(({ type }) => byType.get(type) > 0).map(({ type, label }) => ({
			type,
			label,
			duration: byType.get(type),
			share: this.percentOf(byType.get(type), total)
		}));

		this.billable = billable;
		this.breaks = sorted
			.filter((log) => log.logType === TimeLogType.BREAK)
			.reduce((sum, log) => sum + (Number(log.duration) || 0), 0);
		this.activity = slotDuration > 0 ? Math.round((slotOverall * 100) / slotDuration) : null;
		this.entryActivity = entryActivity;
		this.entries = worked;
		this.currentId = this.findCurrent(worked);
		this.firstStart = worked.length ? worked[0].startedAt : null;

		// A running entry runs until now, as the timeline draws it
		const now = moment();
		const lastStop = worked.reduce<moment.Moment | null>((latest, log) => {
			const stop = log.stoppedAt ? moment(log.stoppedAt) : log.isRunning ? now : moment(log.startedAt);
			return !latest || stop.isAfter(latest) ? stop : latest;
		}, null);
		this.lastStop = lastStop ? lastStop.toISOString() : null;

		this.segments = this.buildTimeline(sorted);
	}

	/**
	 * Places every log, breaks included, on the day's 24-hour strip, by its clock times, so a day of 23 or 25 hours
	 * (a DST change) still puts noon under 12:00.
	 */
	private buildTimeline(logs: ITimeLog[]): ITimeActivitySegment[] {
		const format = this.timeFormat ?? this._store.selectedOrganization?.timeFormat;
		const timeFormat = format === TimeFormatEnum.FORMAT_24_HOURS ? 'HH:mm' : 'hh:mm A';
		const noTask = this._translateService.instant('REPORT_PAGE.NO_TASK');
		const breakLabel = this._translateService.instant('REPORT_PAGE.TIME_LIMIT.DETAILS.BREAK');

		const clock = (time: moment.Moment) => ((time.hours() * 60 + time.minutes()) * 60 + time.seconds()) / 864;

		// A log the zone's offset changes in is cut there, so each piece's clock times run forward.
		const untils = moment.tz.zone(this.timeZone)?.untils ?? [];
		const pieces = (from: moment.Moment, to: moment.Moment): Array<[moment.Moment, moment.Moment]> => {
			const cuts = untils.filter((until) => until > from.valueOf() && until < to.valueOf());
			const bounds = [from, ...cuts.map((until) => moment.tz(until, this.timeZone)), to];
			return bounds.slice(1).map((end, index): [moment.Moment, moment.Moment] => [bounds[index], end]);
		};

		const dayStart = moment.tz(this.date, 'YYYY-MM-DD', this.timeZone).startOf('day');
		const dayEnd = dayStart.clone().add(1, 'day');

		const segments: ITimeActivitySegment[] = [];
		for (const log of logs) {
			const start = moment.utc(log.startedAt).tz(this.timeZone);
			const end = log.stoppedAt ? moment.utc(log.stoppedAt).tz(this.timeZone) : moment().tz(this.timeZone);
			const from = moment.max(start, dayStart);
			const to = moment.min(end, dayEnd);
			if (!to.isAfter(from)) {
				continue;
			}
			const isBreak = log.logType === TimeLogType.BREAK;
			const title = isBreak ? breakLabel : log.task?.title || noTask;
			const tooltip = `${start.format(timeFormat)} – ${end.format(timeFormat)} · ${title} · ${formatDuration(
				log.duration
			)}`;
			pieces(from, to).forEach(([pieceStart, pieceEnd], index) => {
				const left = clock(pieceStart);
				const right = pieceEnd.isSame(dayEnd) ? 100 : clock(pieceEnd.clone().utcOffset(pieceStart.utcOffset()));
				segments.push({
					id: index ? `${log.id}:${index}` : log.id,
					type: (log.logType || TimeLogType.TRACKED).toLowerCase(),
					left,
					width: Math.max(right - left, 0),
					tooltip,
					current: log.id === this.currentId
				});
			});
		}
		return segments;
	}

	private percentOf(value: number, of: number): number {
		return of > 0 ? Math.round((value * 100) / of) : 0;
	}
}
