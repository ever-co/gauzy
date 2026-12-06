// cspell:ignore untils
import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	HostListener,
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
	IGetTimeLimitReportInput,
	IGetTimeLogReportInput,
	IOrganizationProject,
	ITimeLog,
	TimeFormatEnum,
	TimeLogType
} from '@gauzy/contracts';
import { toUtcOffset } from '@gauzy/ui-core/common';
import { Store, TimesheetService } from '@gauzy/ui-core/core';
import { ViewTimeLogModalComponent } from '@gauzy/ui-core/shared';
import { ITimeLimitPrintDocument, printTimeLimitDetails } from './time-limit-details-print';

/** One employee's line of the time limit report, as the table holds it. */
export interface ITimeLimitRow {
	employee: IEmployee;
	duration: number;
	durationPercentage: number | string;
	limit: number;
}

/** One period of the time limit report: its first day, and a line per employee. */
export interface ITimeLimitPeriod {
	date: string;
	employees: ITimeLimitRow[];
}

/** A day of the period, and the time the employee logged on it. */
interface ITimeLimitDay {
	date: string;
	duration: number;
}

/** A project (or no project) and the time the employee logged against it in the period. */
interface ITimeLimitProject {
	id: string;
	project: IOrganizationProject | null;
	duration: number;
	share: number;
}

/** A client (or no client) and the time the employee logged for it in the period. */
interface ITimeLimitClient {
	id: string;
	name: string | null;
	duration: number;
	share: number;
}

/** A task (or the entries without one, per project) and the time logged against it in the period. */
interface ITimeLimitTask {
	id: string;
	taskId: string | null;
	projectId: string | null;
	title: string | null;
	projectName: string | null;
	duration: number;
	entries: number;
}

/** How the period's time splits by the way it was logged. */
interface ITimeLimitTypeShare {
	type: TimeLogType;
	label: string;
	duration: number;
	share: number;
}

/** One mark on a day's timeline: where a time log falls within the day. */
interface ITimeLimitSegment {
	id: string;
	type: string;
	left: number;
	width: number;
	tooltip: string;
}

/** A day's row of the timeline. */
interface ITimeLimitTimelineDay {
	date: string;
	segments: ITimeLimitSegment[];
}

/** How many tasks and time entries the dialog lists. */
const MAX_TASKS = 8;
const MAX_ENTRIES = 15;

/** Below this average activity a time entry is marked as low. */
export const LOW_ACTIVITY = 20;

const API_DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss';

/** The hour marks under the timeline. */
export const TIMELINE_TICKS = [0, 6, 12, 18, 24];

/** The types a worked period splits into, in the order the dialog lists them. */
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

/**
 * The details of one line of the Weekly / Daily Limits report: the employee's limit for the period against the time
 * they logged, how it compares with the period before, and where the time went - on a timeline, by type, day,
 * project, client and task, entry by entry - and saves all of it as a PDF.
 *
 * The headline figures are the row's own, so the dialog never disagrees with the line it was opened from; the rest
 * is read from the employee's time logs for that period, with the report's other filters. The arrows step to the
 * period before or after (one day, week or month, inside the report's range) or to the next employee of the report
 * without closing. Closes with `true` when an entry was changed from here, so the report can reload; a close by Esc
 * or the backdrop has no result, so the report reads `entryChanged` too.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-time-limit-details',
	templateUrl: './time-limit-details.component.html',
	styleUrls: ['./time-limit-details.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class TimeLimitDetailsComponent implements OnInit {
	private readonly _dialogRef = inject<NbDialogRef<TimeLimitDetailsComponent>>(NbDialogRef);
	private readonly _dialogService = inject(NbDialogService);
	private readonly _timesheetService = inject(TimesheetService);
	private readonly _translateService = inject(TranslateService);
	private readonly _store = inject(Store);
	private readonly _cd = inject(ChangeDetectorRef);

	/** The report line. */
	@Input() row: ITimeLimitRow;
	/** The first day of the period the line covers (YYYY-MM-DD, in the report's zone). */
	@Input() date: string;
	/** The period the report is read by. */
	@Input() duration: 'day' | 'week' | 'month' = 'week';
	/** The request the report was loaded with. */
	@Input() request: IGetTimeLimitReportInput;
	/** The first and last day of the report's date range (YYYY-MM-DD). */
	@Input() rangeStart: string;
	@Input() rangeEnd: string;
	/** The time format the report's filters chose. */
	@Input() timeFormat: TimeFormatEnum | undefined;
	/** Every period of the report, for the arrows. */
	@Input() periods: ITimeLimitPeriod[] = [];

	public readonly ticks = TIMELINE_TICKS;
	public readonly lowActivity = LOW_ACTIVITY;

	public days: ITimeLimitDay[] = [];
	public projects: ITimeLimitProject[] = [];
	public clients: ITimeLimitClient[] = [];
	public tasks: ITimeLimitTask[] = [];
	public types: ITimeLimitTypeShare[] = [];
	public timeline: ITimeLimitTimelineDay[] = [];
	/** All the period's worked time entries, oldest first. */
	public allEntries: ITimeLog[] = [];
	/** As many of them as the dialog lists. */
	public entries: ITimeLog[] = [];
	public entryCount = 0;
	public billable = 0;
	/** Time on breaks: shown apart, never counted in the figures. */
	public breaks = 0;
	/** Average activity over the period's time slots, as a whole percentage; `null` with no slots. */
	public activity: number | null = null;
	/** Each entry's own average activity, by log id; missing for an entry without slots. */
	public entryActivity = new Map<string, number>();
	public firstStart: Date | string | null = null;
	public lastStop: Date | string | null = null;
	/** The time spent in the period before, as the report counts it; `null` until read or when it could not be. */
	public previousSpent: number | null = null;
	public loading = false;
	public failed = false;

	/** The first and last day of the period, inside the report's range. */
	public from: string;
	public to: string;

	/** An entry was changed from here: the report behind is out of date. */
	private changed = false;

	/** Whether an entry was changed from here, however the dialog is closed. */
	get entryChanged(): boolean {
		return this.changed;
	}

	/** The headline figures of the line shown could not be read again after an entry changed. */
	get rowStale(): boolean {
		return this.rowsStale.has(this.lineKey());
	}

	/**
	 * Whether the PDF can be made: the entries and the headline figures are both in for the line shown, so the two
	 * agree. While the line is read again after an entry changed, or when that read failed, it waits.
	 */
	get exportReady(): boolean {
		const key = this.lineKey();
		return !this.loading && !this.failed && !this.rowsRefreshing.has(key) && !this.rowsStale.has(key);
	}
	/** The latest read started: an older one that answers later is dropped. */
	private loadTicket = 0;
	/** An entry is open in its own dialog on top of this one: the arrow keys are its, not ours. */
	private entryOpen = false;
	/**
	 * Lines read again after an entry changed, by period and employee: the latest read of each (an older one that
	 * answers later is dropped), those still being read, and those whose read failed.
	 */
	private rowTickets = new Map<string, number>();
	private rowsRefreshing = new Set<string>();
	private rowsStale = new Set<string>();

	ngOnInit(): void {
		if (!this.row) {
			return;
		}
		this.load();
	}

	/** The arrow keys step between periods, as the arrows in the header do. */
	@HostListener('document:keydown', ['$event'])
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
			this.stepPeriod(-1);
		} else if (event.key === 'ArrowRight') {
			this.stepPeriod(1);
		}
	}

	// ── Figures ─────────────────────────────────────────────────────────────

	get timeZone(): string {
		const timeZone = this.request?.timeZone;
		return timeZone && moment.tz.zone(timeZone) ? timeZone : moment.tz.guess();
	}

	get employeeName(): string {
		const user = this.row?.employee?.user;
		return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ');
	}

	get spent(): number {
		return Number(this.row?.duration) || 0;
	}

	get limit(): number {
		return Number(this.row?.limit) || 0;
	}

	get remaining(): number {
		return Math.max(this.limit - this.spent, 0);
	}

	get overLimit(): number {
		return this.limit > 0 ? Math.max(this.spent - this.limit, 0) : 0;
	}

	get percentage(): number {
		return Number(this.row?.durationPercentage) || 0;
	}

	get isMultiDay(): boolean {
		return this.from !== this.to;
	}

	/** The change from the period before, in seconds; `null` until known. */
	get previousDelta(): number | null {
		return this.previousSpent === null ? null : this.spent - this.previousSpent;
	}

	/** `+` or `−`, for the comparison line. */
	get previousDeltaSign(): string {
		return (this.previousDelta ?? 0) > 0 ? '+' : '−';
	}

	/** The size of the change from the period before, in seconds. */
	get previousDeltaSize(): number {
		return Math.abs(this.previousDelta ?? 0);
	}

	/** The longest day, the 100% of the day bars. */
	get maxDay(): number {
		return Math.max(...this.days.map((day) => day.duration), 0);
	}

	/** Days in the period the employee logged any time on. */
	get daysWorked(): number {
		return this.days.filter((day) => day.duration > 0).length;
	}

	/** The day the employee logged the most time on; `null` with none. */
	get busiestDay(): ITimeLimitDay | null {
		return this.days.reduce<ITimeLimitDay | null>(
			(best, day) => (day.duration > 0 && (!best || day.duration > best.duration) ? day : best),
			null
		);
	}

	/** The breakdown's own total: what the bars and shares are measured against. */
	get breakdownTotal(): number {
		return this.days.reduce((sum, day) => sum + day.duration, 0);
	}

	get dailyAverage(): number {
		return this.daysWorked > 0 ? Math.round(this.breakdownTotal / this.daysWorked) : 0;
	}

	get billableShare(): number {
		return this.percentOf(this.billable, this.breakdownTotal);
	}

	/** The time entries the list leaves out. */
	get moreEntries(): number {
		return Math.max(this.entryCount - this.entries.length, 0);
	}

	// ── Navigation ──────────────────────────────────────────────────────────

	private get periodIndex(): number {
		return this.periods.findIndex((period) => period.date === this.date);
	}

	private get periodEmployees(): ITimeLimitRow[] {
		return this.periods[this.periodIndex]?.employees ?? [];
	}

	private get employeeIndex(): number {
		return this.periodEmployees.findIndex((row) => row.employee?.id === this.row?.employee?.id);
	}

	get hasPreviousPeriod(): boolean {
		return this.inRange(this.periodDate(-1));
	}

	get hasNextPeriod(): boolean {
		return this.inRange(this.periodDate(1));
	}

	/**
	 * The first day of the period `step` periods away. The report dates each period by its first day (the day, or the
	 * start of the week or month in its zone), so a calendar step lands on the date the report gives that period.
	 */
	private periodDate(step: number): string {
		const unit = this.duration === 'day' || this.duration === 'month' ? this.duration : 'week';
		return moment(this.date, 'YYYY-MM-DD').add(step, unit).format('YYYY-MM-DD');
	}

	/** Whether the period that starts on `date` overlaps the report's range. */
	private inRange(date: string): boolean {
		const start = moment(date, 'YYYY-MM-DD');
		if (this.rangeEnd && start.isAfter(this.rangeEnd, 'day')) {
			return false;
		}
		return !this.rangeStart || !this.periodEnd(start).isBefore(this.rangeStart, 'day');
	}

	get hasPreviousEmployee(): boolean {
		return this.employeeIndex > 0;
	}

	get hasNextEmployee(): boolean {
		const index = this.employeeIndex;
		return index >= 0 && index < this.periodEmployees.length - 1;
	}

	/**
	 * Steps one period back or on, for the same employee, inside the report's range. A period they did not work in
	 * (nobody did, or not them) has no line in the report; it opens on their limit with nothing spent, which is what
	 * the line would have said.
	 */
	stepPeriod(step: number): void {
		const date = this.periodDate(step);
		if (!this.row || !this.inRange(date)) {
			return;
		}
		const period = this.periods.find((item) => item.date === date);
		const row = period?.employees.find((line) => line.employee?.id === this.row.employee?.id) ?? {
			employee: this.row.employee,
			duration: 0,
			durationPercentage: 0,
			limit: this.row.limit
		};
		this.row = row;
		this.date = date;
		this.load();
	}

	/** Steps to the employee before or after, in the same period. */
	stepEmployee(step: number): void {
		const row = this.periodEmployees[this.employeeIndex + step];
		if (this.employeeIndex < 0 || !row) {
			return;
		}
		this.row = row;
		this.load();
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

	/** The employee's timesheet for the period: the day's, or the week's. */
	get timesheetLink(): string[] {
		return [this.isMultiDay ? '/pages/employees/timesheets/weekly' : '/pages/employees/timesheets/daily'];
	}

	/** The employee's screenshots page. */
	get screenshotsLink(): string[] {
		return ['/pages/employees/activity/screenshots'];
	}

	get timesheetParams(): Record<string, string> {
		return { date: this.from, employeeId: this.row?.employee?.id };
	}

	/** The screenshots of the day, or of the busiest day of a longer period. */
	get screenshotsParams(): Record<string, string> {
		const date = this.isMultiDay ? (this.busiestDay?.date ?? this.from) : this.from;
		return { date, employeeId: this.row?.employee?.id };
	}

	/** What the button that opens an entry reads out: which entry it is, by its time and task. */
	entryLabel(log: ITimeLog): string {
		const locale = this._translateService.getCurrentLang() || 'en';
		const t = (key: string) => this._translateService.instant(key);
		const format = this.timeFormat ?? this._store.selectedOrganization?.timeFormat;
		const clock = format === TimeFormatEnum.FORMAT_24_HOURS ? 'HH:mm' : 'hh:mm A';
		const local = (value: Date | string) => moment.utc(value).tz(this.timeZone).locale(locale);
		const until =
			log.isRunning || !log.stoppedAt
				? t('REPORT_PAGE.TIME_LIMIT.DETAILS.RUNNING')
				: local(log.stoppedAt).format(clock);
		const day = this.isMultiDay ? `${local(log.startedAt).format('LL')}, ` : '';
		const task = log.task?.title || t('REPORT_PAGE.NO_TASK');
		return `${t('REPORT_PAGE.TIME_LIMIT.DETAILS.OPEN_ENTRY')}: ${day}${local(log.startedAt).format(clock)} – ${until}, ${task}`;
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
				tap((result) => {
					this.changed = true;
					void this.refreshRow();
					this.refreshMovedTo(result);
					this.load();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/** Reads the line shown again, after that read failed. */
	retryRow(): void {
		void this.refreshRow();
	}

	/**
	 * Opens the print dialog on a print-only page of everything the dialog shows - the figures, the breakdowns and
	 * every time entry - where it is saved as a PDF (or printed).
	 */
	downloadPdf(): void {
		const locale = this._translateService.getCurrentLang() || 'en';
		const t = (key: string, params?: Record<string, unknown>) => this._translateService.instant(key, params);
		const d = (key: string, params?: Record<string, unknown>) => t('REPORT_PAGE.TIME_LIMIT.DETAILS.' + key, params);
		const date = (value: string) => moment(value, 'YYYY-MM-DD').locale(locale).format('LL');
		const format = this.timeFormat ?? this._store.selectedOrganization?.timeFormat;
		const clock = format === TimeFormatEnum.FORMAT_24_HOURS ? 'HH:mm' : 'hh:mm A';
		const time = (value: Date | string) => moment.utc(value).tz(this.timeZone).locale(locale).format(clock);
		const isDay = this.duration === 'day';
		const period = this.isMultiDay ? `${date(this.from)} – ${date(this.to)}` : date(this.from);

		const comparison =
			this.previousDelta === null
				? null
				: this.previousDelta === 0
					? d(isDay ? 'SAME_AS_PREVIOUS_DAY' : 'SAME_AS_PREVIOUS_WEEK')
					: d(isDay ? 'VS_PREVIOUS_DAY' : 'VS_PREVIOUS_WEEK', {
							delta: this.previousDeltaSign + formatDuration(this.previousDeltaSize)
						});

		const share = (value: number) => `${value}%`;
		const pdf: ITimeLimitPrintDocument = {
			lang: locale,
			rtl: ['ar', 'he'].includes(locale),
			title: [
				d(isDay ? 'TITLE_DAY' : 'TITLE_WEEK'),
				this.employeeName,
				this.from + (this.isMultiDay ? '_' + this.to : '')
			]
				.filter(Boolean)
				.join(' - '),
			organization: this._store.selectedOrganization?.name ?? null,
			printedOn: d('PRINTED_ON', { date: moment().locale(locale).format('LL') }),
			heading: `${d(isDay ? 'TITLE_DAY' : 'TITLE_WEEK')} · ${this.employeeName || t('REPORT_PAGE.NO_EMPLOYEE')}`,
			period,
			notes:
				this.overLimit > 0
					? [d('OVER_LIMIT_NOTE', { over: formatDuration(this.overLimit), percent: this.percentage })]
					: [],
			figures: [
				{ label: t('REPORT_PAGE.LIMIT'), value: this.limit > 0 ? formatDuration(this.limit) : d('NO_LIMIT') },
				{ label: t('REPORT_PAGE.SPENT_HOURS'), value: formatDuration(this.spent), sub: comparison },
				this.overLimit > 0
					? { label: d('OVER_LIMIT'), value: formatDuration(this.overLimit), alert: true }
					: { label: t('REPORT_PAGE.REMAINING_HOURS'), value: formatDuration(this.remaining) },
				{ label: d('USED'), value: share(this.percentage) }
			],
			secondaryFigures: [
				{ label: d('AVG_ACTIVITY'), value: this.activity !== null ? share(this.activity) : '—' },
				{ label: d('ENTRIES'), value: String(this.entryCount) },
				{ label: d('BILLABLE'), value: formatDuration(this.billable), sub: share(this.billableShare) },
				this.isMultiDay
					? { label: d('DAILY_AVERAGE'), value: this.daysWorked ? formatDuration(this.dailyAverage) : '—' }
					: {
							label: d('WORKED_BETWEEN'),
							value: this.firstStart ? `${time(this.firstStart)} – ${time(this.lastStop)}` : '—'
						}
			],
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
				...(this.isMultiDay
					? [
							{
								title: d('BY_DAY'),
								caption: d('DAYS_WORKED', { count: this.daysWorked, total: this.days.length }),
								columns: [
									{ label: t('REPORT_PAGE.DATE') },
									{ label: t('REPORT_PAGE.DURATION'), numeric: true }
								],
								rows: this.days.map((day) => [
									date(day.date),
									day.duration ? formatDuration(day.duration) : '—'
								])
							}
						]
					: []),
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
					caption: String(this.entryCount),
					columns: [
						...(this.isMultiDay ? [{ label: t('REPORT_PAGE.DATE') }] : []),
						{ label: t('REPORT_PAGE.TIME') },
						{ label: d('TASK') },
						{ label: d('TYPE') },
						{ label: t('REPORT_PAGE.ACTIVITY'), numeric: true },
						{ label: t('REPORT_PAGE.DURATION'), numeric: true }
					],
					rows: this.allEntries.map((log) => {
						const activity = this.activityOf(log);
						const start = moment.utc(log.startedAt).tz(this.timeZone).format('YYYY-MM-DD');
						return [
							...(this.isMultiDay ? [date(start)] : []),
							`${time(log.startedAt)} – ${log.stoppedAt ? time(log.stoppedAt) : d('RUNNING')}`,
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

	widthOf(value: number, of: number): number {
		return of > 0 ? Math.min((value * 100) / of, 100) : 0;
	}

	/** Where an hour mark sits on the timeline. */
	tickPosition(hour: number): number {
		return (hour / 24) * 100;
	}

	close(): void {
		this._dialogRef.close(this.changed);
	}

	// ── Loading ─────────────────────────────────────────────────────────────

	/** Sets the period for the current line, and reads everything shown about it. */
	private load(): void {
		this.setPeriod();
		this.resetBreakdown();
		this.loadBreakdown();
		this.loadPrevious();
		// Back on a line whose read after an entry change failed: read it again.
		if (this.rowsStale.has(this.lineKey())) {
			void this.refreshRow();
		}
	}

	/** A line of the report, by its period and employee: the line shown, unless another is named. */
	private lineKey(date: string = this.date, employeeId: string | undefined = this.row?.employee?.id): string {
		return `${date}|${employeeId ?? ''}`;
	}

	/**
	 * The period the line covers - the day, or the week (or month) that starts on `date` - cut to the report's range,
	 * which can start or end part-way through it.
	 */
	private setPeriod(): void {
		const { from, to } = this.periodBounds(this.date);
		this.from = from;
		this.to = to;

		// Every day of the period, so a day off shows as a day off rather than going missing
		const days: ITimeLimitDay[] = [];
		for (const day = moment(this.from, 'YYYY-MM-DD'); day.isSameOrBefore(this.to, 'day'); day.add(1, 'day')) {
			days.push({ date: day.format('YYYY-MM-DD'), duration: 0 });
		}
		this.days = days;
	}

	/** The first and last day of the period that starts on `date`, cut to the report's range. */
	private periodBounds(date: string): { from: string; to: string } {
		const start = moment(date, 'YYYY-MM-DD');
		const end = this.periodEnd(start);

		const rangeStart = this.rangeStart ? moment(this.rangeStart, 'YYYY-MM-DD') : null;
		const rangeEnd = this.rangeEnd ? moment(this.rangeEnd, 'YYYY-MM-DD') : null;

		const from = rangeStart && rangeStart.isAfter(start) ? rangeStart : start;
		const to = rangeEnd && rangeEnd.isBefore(end, 'day') ? rangeEnd : end;
		return { from: from.format('YYYY-MM-DD'), to: (to.isBefore(from) ? from : to).format('YYYY-MM-DD') };
	}

	/**
	 * An entry saved to another employee or another period: the line it went to is read again too, when the dialog
	 * holds that line (the arrows would come back to it). The report behind reloads once the dialog closes.
	 */
	private refreshMovedTo(result: unknown): void {
		const saved = result as Partial<ITimeLog> | null;
		const employee = this.row?.employee;
		if (!saved?.startedAt || !employee?.id) {
			return;
		}
		const employeeId = String(saved.employeeId ?? employee.id);
		const day = moment.utc(saved.startedAt).tz(this.timeZone).format('YYYY-MM-DD');
		const date = this.periodHolding(day);
		if (!date || !this.inRange(date) || this.lineKey(date, employeeId) === this.lineKey()) {
			return;
		}
		// The line as the dialog holds it; for this employee, a period with nothing yet starts from nothing spent
		const cached = this.periods
			.find((period) => period.date === date)
			?.employees.find((line) => line.employee?.id === employeeId);
		const base: ITimeLimitRow | undefined =
			cached ??
			(employeeId === employee.id
				? { employee, duration: 0, durationPercentage: 0, limit: this.row.limit }
				: undefined);
		if (base) {
			void this.refreshRow({ date, ...this.periodBounds(date), base });
		}
	}

	/** The first day of the period, of those the arrows step through, that holds a day; null when none does. */
	private periodHolding(day: string): string | null {
		const holds = (date: string) =>
			date <= day && day <= this.periodEnd(moment(date, 'YYYY-MM-DD')).format('YYYY-MM-DD');
		const cached = this.periods.find((period) => holds(period.date));
		if (cached) {
			return cached.date;
		}
		const unit = this.duration === 'day' || this.duration === 'month' ? this.duration : 'week';
		const anchor = moment(this.date, 'YYYY-MM-DD');
		const step = Math.floor(moment(day, 'YYYY-MM-DD').diff(anchor, unit, true));
		const date = anchor.add(step, unit).format('YYYY-MM-DD');
		return holds(date) ? date : null;
	}

	/** The last day of the period that starts on `start`. */
	private periodEnd(start: moment.Moment): moment.Moment {
		if (this.duration === 'day') {
			return start.clone();
		}
		return this.duration === 'month' ? start.clone().endOf('month') : start.clone().add(6, 'days');
	}

	private resetBreakdown(): void {
		this.projects = [];
		this.clients = [];
		this.tasks = [];
		this.types = [];
		this.timeline = this.days.map((day) => ({ date: day.date, segments: [] }));
		this.allEntries = [];
		this.entries = [];
		this.entryCount = 0;
		this.billable = 0;
		this.breaks = 0;
		this.activity = null;
		this.entryActivity = new Map();
		this.firstStart = null;
		this.lastStop = null;
		this.previousSpent = null;
	}

	/** The UTC bounds the API is asked for, from one local day to another, kept inside the report's own. */
	private apiBounds(from: string, to: string, clamp = true): { startDate: string; endDate: string } {
		let startDate = toUtcOffset(moment(from, 'YYYY-MM-DD').startOf('day'), this.timeZone).format(API_DATE_FORMAT);
		let endDate = toUtcOffset(moment(to, 'YYYY-MM-DD').endOf('day'), this.timeZone).format(API_DATE_FORMAT);
		if (clamp && typeof this.request.startDate === 'string' && this.request.startDate > startDate) {
			startDate = this.request.startDate;
		}
		if (clamp && typeof this.request.endDate === 'string' && this.request.endDate < endDate) {
			endDate = this.request.endDate;
		}
		return { startDate, endDate };
	}

	/**
	 * Reads the employee's time logs in the period - breaks included, to show them apart - with their slots'
	 * activity, and folds them into the dialog's figures, timeline and lists.
	 */
	private async loadBreakdown(): Promise<void> {
		const employeeId = this.row?.employee?.id;
		if (!employeeId || !this.request) {
			return;
		}

		// The report's own filters, for this employee and this period; the limit's `duration` is not a log filter
		const request: IGetTimeLogReportInput = {
			...omit(this.request, 'duration'),
			...this.apiBounds(this.from, this.to),
			employeeIds: [employeeId],
			includeBreaks: true
		};

		const ticket = ++this.loadTicket;
		this.loading = true;
		this.failed = false;

		try {
			const logs = await this._timesheetService.getTimeLogs(request, [
				'project',
				'task',
				'organizationContact',
				'employee.user',
				'timeSlots'
			]);
			if (ticket !== this.loadTicket) {
				return;
			}
			this.buildBreakdown(logs || []);
		} catch (error) {
			if (ticket !== this.loadTicket) {
				return;
			}
			console.error('Error while loading the time limit details', error);
			this.failed = true;
		} finally {
			if (ticket === this.loadTicket) {
				this.loading = false;
				this._cd.markForCheck();
			}
		}
	}

	/**
	 * Reads what the report says the employee spent in the period before, with the report's own count, for the
	 * comparison under "Spent hours".
	 */
	private async loadPrevious(): Promise<void> {
		const employeeId = this.row?.employee?.id;
		if (!employeeId || !this.request) {
			return;
		}
		const ticket = this.loadTicket;
		const previousDate = this.periodDate(-1);
		const start = moment(previousDate, 'YYYY-MM-DD');

		try {
			const periods = (await this._timesheetService.getTimeLimit({
				...this.request,
				...this.apiBounds(previousDate, this.periodEnd(start).format('YYYY-MM-DD'), false),
				employeeIds: [employeeId]
			})) as unknown as ITimeLimitPeriod[];
			if (ticket !== this.loadTicket) {
				return;
			}
			this.previousSpent = (periods || [])
				.flatMap((period) => period.employees || [])
				.filter((line) => line.employee?.id === employeeId)
				.reduce((sum, line) => sum + (Number(line.duration) || 0), 0);
		} catch (error) {
			console.error('Error while loading the previous period of the time limit details', error);
		} finally {
			this._cd.markForCheck();
		}
	}

	/**
	 * Reads the line anew after an entry changed here: the headline figures are the report line's own, so they follow
	 * the change, and the period the arrows come back to holds it too. A line with nothing left is nothing spent.
	 *
	 * Each line keeps only its latest read. The answer goes to the line's period in any case, and to the headline only
	 * while that line is still shown; the dialog may have moved to another period or employee meanwhile.
	 */
	private async refreshRow(
		target: { date: string; from: string; to: string; base: ITimeLimitRow } = {
			date: this.date,
			from: this.from,
			to: this.to,
			base: this.row
		}
	): Promise<void> {
		const { date, from, to, base } = target;
		const employeeId = base?.employee?.id;
		if (!employeeId || !this.request) {
			return;
		}
		const key = this.lineKey(date, employeeId);
		const ticket = (this.rowTickets.get(key) ?? 0) + 1;
		this.rowTickets.set(key, ticket);
		this.rowsRefreshing.add(key);
		const latest = () => this.rowTickets.get(key) === ticket;
		try {
			const periods = ((await this._timesheetService.getTimeLimit({
				...this.request,
				...this.apiBounds(from, to),
				employeeIds: [employeeId]
			})) || []) as unknown as ITimeLimitPeriod[];
			if (!latest()) {
				return;
			}
			const lineOf = (period?: ITimeLimitPeriod) =>
				(period?.employees || []).find((line) => line.employee?.id === employeeId);
			const found = lineOf(periods.find((period) => period.date === date)) ?? periods.map(lineOf).find(Boolean);
			const row: ITimeLimitRow = found ?? { ...base, duration: 0, durationPercentage: 0 };
			// A period the dialog held nothing for yet holds this line now
			if (!this.periods.some((period) => period.date === date)) {
				this.periods = [...this.periods, { date, employees: [] }];
			}
			this.periods = this.periods.map((period) => {
				if (period.date !== date) {
					return period;
				}
				const listed = period.employees.some((item) => item.employee?.id === employeeId);
				return {
					...period,
					employees: listed
						? period.employees.map((item) => (item.employee?.id === employeeId ? row : item))
						: [...period.employees, row]
				};
			});
			if (this.lineKey() === key) {
				this.row = row;
			}
			this.rowsStale.delete(key);
		} catch (error) {
			if (!latest()) {
				return;
			}
			console.error('Error while reading the time limit line again', error);
			this.rowsStale.add(key);
		} finally {
			if (latest()) {
				this.rowsRefreshing.delete(key);
			}
			this._cd.markForCheck();
		}
	}

	private buildBreakdown(logs: ITimeLog[]): void {
		const sorted = [...logs].sort((a, b) => moment(a.startedAt).valueOf() - moment(b.startedAt).valueOf());
		const worked = sorted.filter((log) => log.logType !== TimeLogType.BREAK);

		const byDay = new Map<string, number>();
		const byProject = new Map<string, ITimeLimitProject>();
		const byClient = new Map<string, ITimeLimitClient>();
		const byTask = new Map<string, ITimeLimitTask>();
		const byType = new Map<TimeLogType, number>();
		const entryActivity = new Map<string, number>();
		let billable = 0;
		let slotOverall = 0;
		let slotDuration = 0;

		for (const log of worked) {
			const duration = Number(log.duration) || 0;
			// The API bounds use the zone's offset of today (as the report does), so near a DST change an entry can
			// start just outside the period's days: it counts on the nearest one, so the days add up to the figures.
			const day = moment.utc(log.startedAt).tz(this.timeZone).format('YYYY-MM-DD');
			const date = day < this.from ? this.from : day > this.to ? this.to : day;
			byDay.set(date, (byDay.get(date) || 0) + duration);

			const projectId = log.project?.id || 'none';
			const project = byProject.get(projectId) || {
				id: projectId,
				project: log.project || null,
				duration: 0,
				share: 0
			};
			project.duration += duration;
			byProject.set(projectId, project);

			const clientId = log.organizationContact?.id || 'none';
			const client = byClient.get(clientId) || {
				id: clientId,
				name: log.organizationContact?.name || null,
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

		this.days = this.days.map((day) => ({ ...day, duration: byDay.get(day.date) || 0 }));
		const total = this.breakdownTotal;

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
		this.allEntries = worked;
		this.entryCount = worked.length;
		this.entries = worked.slice(0, MAX_ENTRIES);
		this.firstStart = worked.length ? worked[0].startedAt : null;

		const lastStop = worked.reduce<moment.Moment | null>((latest, log) => {
			const stop = moment(log.stoppedAt || log.startedAt);
			return !latest || stop.isAfter(latest) ? stop : latest;
		}, null);
		this.lastStop = lastStop ? lastStop.toISOString() : null;

		this.timeline = this.buildTimeline(sorted);
	}

	/**
	 * Places every log, breaks included, on the day (or days) it falls in: its offset and length as shares of that
	 * day's own length, so a 23- or 25-hour day still lines up.
	 */
	private buildTimeline(logs: ITimeLog[]): ITimeLimitTimelineDay[] {
		// The report's choice, else the organization's, as the time pipe reads it
		const format = this.timeFormat ?? this._store.selectedOrganization?.timeFormat;
		const timeFormat = format === TimeFormatEnum.FORMAT_24_HOURS ? 'HH:mm' : 'hh:mm A';
		const noTask = this._translateService.instant('REPORT_PAGE.NO_TASK');
		const breakLabel = this._translateService.instant('REPORT_PAGE.TIME_LIMIT.DETAILS.BREAK');

		// Where a time sits on the day's 24-hour axis, by its clock time: the hour marks are clock times too, so a day
		// of 23 or 25 hours (a DST change) still puts noon under 12:00.
		const clock = (time: moment.Moment) => ((time.hours() * 60 + time.minutes()) * 60 + time.seconds()) / 864;

		// A log the zone's offset changes in (a DST change) is cut there, so each piece's clock times run forward: one
		// across the repeated hour of a fall-back day keeps its width, and one across a spring-forward gap skips it.
		const untils = moment.tz.zone(this.timeZone)?.untils ?? [];
		const pieces = (from: moment.Moment, to: moment.Moment): Array<[moment.Moment, moment.Moment]> => {
			const cuts = untils.filter((until) => until > from.valueOf() && until < to.valueOf());
			const bounds = [from, ...cuts.map((until) => moment.tz(until, this.timeZone)), to];
			return bounds.slice(1).map((end, index): [moment.Moment, moment.Moment] => [bounds[index], end]);
		};

		return this.days.map(({ date }) => {
			const dayStart = moment.tz(date, 'YYYY-MM-DD', this.timeZone).startOf('day');
			const dayEnd = dayStart.clone().add(1, 'day');

			const segments: ITimeLimitSegment[] = [];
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
					// A piece ends on the clock it ran on, also when it ends just where the offset changes.
					const right = pieceEnd.isSame(dayEnd)
						? 100
						: clock(pieceEnd.clone().utcOffset(pieceStart.utcOffset()));
					segments.push({
						id: index ? `${log.id}:${date}:${index}` : `${log.id}:${date}`,
						type: (log.logType || TimeLogType.TRACKED).toLowerCase(),
						left,
						width: Math.max(right - left, 0),
						tooltip
					});
				});
			}
			return { date, segments };
		});
	}

	private percentOf(value: number, of: number): number {
		return of > 0 ? Math.round((value * 100) / of) : 0;
	}
}
