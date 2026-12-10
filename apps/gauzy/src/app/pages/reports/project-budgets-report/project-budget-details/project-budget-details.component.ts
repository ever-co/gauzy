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
import { firstValueFrom } from 'rxjs';
import { filter, tap } from 'rxjs/operators';
import {
	CurrencyPosition,
	IEmployee,
	IGetTimeLogReportInput,
	IProjectBudgetLimitReport,
	ITimeLog,
	OrganizationProjectBudgetTypeEnum,
	TimeFormatEnum,
	TimeLogType
} from '@gauzy/contracts';
import { EmployeesService, Store, TimesheetService } from '@gauzy/ui-core/core';
import { ViewTimeLogModalComponent } from '@gauzy/ui-core/shared';
import {
	ITimeLimitPrintDocument,
	ITimeLimitPrintTable,
	printTimeLimitDetails
} from '../../time-limit-report/time-limit-details/time-limit-details-print';

/** A member and what they logged on the project in the report's range. */
interface IBudgetMember {
	id: string;
	employee: IEmployee | null;
	duration: number;
	cost: number;
	entries: number;
	share: number;
}

/** A stretch of the report's range (a day, a week or a month) and what was logged on the project in it. */
interface IBudgetPeriod {
	start: string;
	end: string;
	label: string;
	duration: number;
	cost: number;
}

/** A task (or the entries without one) and what was logged against it. */
interface IBudgetTask {
	id: string;
	taskId: string | null;
	title: string | null;
	duration: number;
	cost: number;
	entries: number;
}

/** How the time splits by the way it was logged. */
interface IBudgetTypeShare {
	type: TimeLogType;
	label: string;
	duration: number;
	share: number;
}

/** The stretch of time the "over time" panel groups the range by. */
export type BudgetPeriodUnit = 'day' | 'week' | 'month';

/** How many tasks and time entries the dialog lists. */
const MAX_TASKS = 8;
const MAX_ENTRIES = 15;

/** Below this average activity a time entry is marked as low. */
const LOW_ACTIVITY = 20;

/** The report states Spent to two decimals: a smaller gap between it and what the entries add up to is rounding. */
const SPENT_ROUNDING = 0.01;

/** The types a worked period splits into, in the order the dialog lists them. */
const TYPE_ORDER: { type: TimeLogType; label: string }[] = [
	{ type: TimeLogType.TRACKED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.TRACKED' },
	{ type: TimeLogType.MANUAL, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.MANUAL' },
	{ type: TimeLogType.IDLE, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.IDLE' },
	{ type: TimeLogType.RESUMED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.RESUMED' }
];

/** Seconds as `HH:mm:ss`, the way the reports write durations. */
function formatDuration(seconds: number): string {
	const total = Math.max(Math.round(Number(seconds) || 0), 0);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** Whether a time log stores the rates that price it (a boolean column some drivers return as 0 or 1). */
function storesRates(log: Pick<ITimeLog, 'ratesStored'>): boolean {
	const marker: unknown = log?.ratesStored;
	return marker === true || marker === 1 || marker === '1' || marker === 'true';
}

/**
 * The stretch the range is grouped by: a day up to a month, a week up to half a year, a month beyond.
 *
 * @param days - How many days the range covers.
 */
export function budgetPeriodUnit(days: number): BudgetPeriodUnit {
	if (days <= 31) {
		return 'day';
	}
	return days <= 7 * 26 ? 'week' : 'month';
}

/**
 * The details of one project of the Project Budgets report: its budget against what was spent in the report's
 * range, and where that went - by member, over time, by type and task, entry by entry - and saves all of it as a PDF.
 *
 * The headline figures are the row's own, so the dialog never disagrees with the line it was opened from; the rest is
 * read from the project's time logs in the report's range, for the report's employees: every worked log the budget
 * counts, with or without time slots. A cost budget prices each log as the report does: at the rate it stores, else
 * its member's, else the organization's default billing rate; when a rate that prices an entry could not be read, the
 * breakdown shows no cost at all (`costsUnavailable`) rather than a cost at another rate. The arrows step to the
 * project before or after without closing. Closes with `true` when an entry was changed from here, so the report can
 * reload; a close by Esc or the backdrop has no result, so the report reads `entryChanged` too.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-project-budget-details',
	templateUrl: './project-budget-details.component.html',
	// The Weekly / Daily Limits details dialog's sheet, so the two read as one dialog, plus what is this one's own.
	styleUrls: [
		'../../time-limit-report/time-limit-details/time-limit-details.component.scss',
		'./project-budget-details.component.scss'
	],
	providers: [EmployeesService],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class ProjectBudgetDetailsComponent implements OnInit {
	private readonly _dialogRef = inject<NbDialogRef<ProjectBudgetDetailsComponent>>(NbDialogRef);
	private readonly _dialogService = inject(NbDialogService);
	private readonly _timesheetService = inject(TimesheetService);
	private readonly _employeesService = inject(EmployeesService);
	private readonly _translateService = inject(TranslateService);
	private readonly _store = inject(Store);
	private readonly _cd = inject(ChangeDetectorRef);

	/** The report line. */
	@Input() row: IProjectBudgetLimitReport;
	/** Every line of the report, for the arrows. */
	@Input() rows: IProjectBudgetLimitReport[] = [];
	/** The request the report was loaded with. */
	@Input() request: IGetTimeLogReportInput;
	/** The first and last day of the report's date range (YYYY-MM-DD). */
	@Input() rangeStart: string;
	@Input() rangeEnd: string;
	/** The time format the report's filters chose. */
	@Input() timeFormat: TimeFormatEnum | undefined;

	public readonly lowActivity = LOW_ACTIVITY;

	public members: IBudgetMember[] = [];
	public periods: IBudgetPeriod[] = [];
	public periodUnit: BudgetPeriodUnit = 'day';
	public tasks: IBudgetTask[] = [];
	public types: IBudgetTypeShare[] = [];
	/** All the worked time entries, oldest first. */
	public allEntries: ITimeLog[] = [];
	/** As many of them as the dialog lists. */
	public entries: ITimeLog[] = [];
	public entryCount = 0;
	/** The time logged, in seconds, and what it costs. */
	public totalDuration = 0;
	public totalCost = 0;
	public billable = 0;
	/** Average activity over the time slots, as a whole percentage; `null` with no slots. */
	public activity: number | null = null;
	/** Each entry's own average activity, by log id; missing for an entry without slots. */
	public entryActivity = new Map<string, number>();
	public loading = false;
	public failed = false;
	/**
	 * On a cost budget, the billing rate that prices some entry could not be read (the members' read failed or was
	 * refused, or left a member out): the breakdown then shows time only, says so, and the PDF carries no cost. The
	 * headline figures are the report's own and stay. A cost at the organization's default rate, or at zero, in place of
	 * a rate nobody read would be a wrong amount of money.
	 */
	public costsUnavailable = false;

	/** An entry was changed from here: the report behind is out of date. */
	private changed = false;
	/** The latest breakdown read started: an older one that answers later is dropped. */
	private loadTicket = 0;
	/**
	 * The headline reads, by project. Kept per project, so stepping away from a project whose line is being read, or
	 * could not be read, after a change neither drops that read nor forgets that its figures are out of date.
	 */
	private rowTickets = new Map<string, number>();
	private refreshingRows = new Set<string>();
	private staleRows = new Set<string>();
	/**
	 * The members' own billing rates, by employee id, for the logs that do not store theirs. The time-log read may
	 * leave the rate out of the member it brings, so it is read from the employees once, when a cost budget needs it.
	 */
	private memberRates: Map<string, number> | null = null;
	/** The members' rates read in flight, shared by every load that needs it, so only one publishes the rates. */
	private memberRatesRead: Promise<void> | null = null;
	/** An entry is open in its own dialog on top of this one: the arrow keys are its, not ours. */
	private entryOpen = false;

	/** Whether an entry was changed from here, however the dialog is closed. */
	get entryChanged(): boolean {
		return this.changed;
	}

	/** The headline figures could not be read again after an entry changed. */
	get rowStale(): boolean {
		const id = this.row?.project?.id;
		return !!id && this.staleRows.has(id);
	}

	/** The headline figures are being read again after an entry changed. */
	get rowRefreshing(): boolean {
		const id = this.row?.project?.id;
		return !!id && this.refreshingRows.has(id);
	}

	/** Whether the PDF can be made: the entries and the headline figures are both in, so the two agree. */
	get exportReady(): boolean {
		return !this.loading && !this.failed && !this.rowRefreshing && !this.rowStale;
	}

	ngOnInit(): void {
		if (!this.row) {
			return;
		}
		this.load();
	}

	/** The arrow keys step between projects, as the arrows in the header do. */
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
			this.stepProject(-1);
		} else if (event.key === 'ArrowRight') {
			this.stepProject(1);
		}
	}

	// ── Figures ─────────────────────────────────────────────────────────────

	get timeZone(): string {
		const timeZone = this.request?.timeZone;
		return timeZone && moment.tz.zone(timeZone) ? timeZone : moment.tz.guess();
	}

	get organization() {
		return this._store.selectedOrganization;
	}

	get projectName(): string {
		return this.row?.project?.name || '';
	}

	/** A cost budget counts money; any other counts hours. */
	get isCost(): boolean {
		return this.row?.budgetType === OrganizationProjectBudgetTypeEnum.COST;
	}

	/** The budget, what was spent and what is left: hours for an hours budget, money for a cost budget. */
	get budget(): number {
		return Number(this.row?.budget) || 0;
	}

	get spent(): number {
		return Number(this.row?.spent) || 0;
	}

	get remaining(): number {
		return Number(this.row?.remainingBudget) || 0;
	}

	get overBudget(): number {
		return this.budget > 0 ? Math.max(this.spent - this.budget, 0) : 0;
	}

	get percentage(): number {
		return Number(this.row?.spentPercentage) || 0;
	}

	get isMultiDay(): boolean {
		return !!this.rangeStart && this.rangeStart !== this.rangeEnd;
	}

	/** Whether the breakdown states costs: on a cost budget, once every entry's rate is known. */
	get showsCost(): boolean {
		return this.isCost && !this.costsUnavailable;
	}

	/** What the bars measure: the cost on a cost budget whose costs are known, the time otherwise. */
	get measureTotal(): number {
		return this.showsCost ? this.totalCost : this.totalDuration;
	}

	/** What the entries listed add up to, in the budget's unit: hours for an hours budget, money for a cost budget. */
	get listedAmount(): number {
		return this.isCost ? this.totalCost : this.totalDuration / 3600;
	}

	/**
	 * Whether the entries listed add up to less than the line's Spent figure, so the dialog says so above the breakdown
	 * (and in the PDF) rather than leave the reader to find it. Spent is the report's own count of the same range,
	 * worked time and employees the list is asked for, so the two differ only where the reads do: the list keeps to
	 * the members the caller may read, which the report's count does not narrow to, and each read stands on its own
	 * (an entry changed, or a timer still running, between the two). Spent no longer holds time outside the range,
	 * breaks or the other members' time under an employee filter, as it did through TypeORM, so the notice is rare.
	 * Never while either figure is being read, nor on a cost budget whose costs are left out: there is no amount to
	 * compare then.
	 */
	get listsLessThanSpent(): boolean {
		if (this.loading || this.failed || this.rowRefreshing || this.rowStale || this.costsUnavailable) {
			return false;
		}
		return this.spent - this.listedAmount > SPENT_ROUNDING;
	}

	get billableShare(): number {
		return this.percentOf(this.billable, this.totalDuration);
	}

	/** The longest period, the 100% of the period bars. */
	get maxPeriod(): number {
		return Math.max(...this.periods.map((period) => this.measureOf(period)), 0);
	}

	/** Periods anything was logged in. */
	get periodsWorked(): number {
		return this.periods.filter((period) => period.duration > 0).length;
	}

	/** The time entries the list leaves out. */
	get moreEntries(): number {
		return Math.max(this.entryCount - this.entries.length, 0);
	}

	get periodTitle(): string {
		switch (this.periodUnit) {
			case 'week':
				return 'REPORT_PAGE.PROJECT_BUDGET.DETAILS.BY_WEEK';
			case 'month':
				return 'REPORT_PAGE.PROJECT_BUDGET.DETAILS.BY_MONTH';
			default:
				return 'REPORT_PAGE.TIME_LIMIT.DETAILS.BY_DAY';
		}
	}

	/** What a member, period or task weighs in the bars. */
	measureOf(item: { duration: number; cost: number }): number {
		return this.showsCost ? item.cost : item.duration;
	}

	// ── Navigation ──────────────────────────────────────────────────────────

	private get rowIndex(): number {
		const id = this.row?.project?.id;
		return id ? this.rows.findIndex((row) => row.project?.id === id) : -1;
	}

	get hasPreviousProject(): boolean {
		return this.rowIndex > 0;
	}

	get hasNextProject(): boolean {
		const index = this.rowIndex;
		return index >= 0 && index < this.rows.length - 1;
	}

	/** Steps to the project before or after, in the report's order. */
	stepProject(step: number): void {
		const index = this.rowIndex;
		const row = this.rows[index + step];
		if (index < 0 || !row) {
			return;
		}
		this.row = row;
		this.load();
		// A project whose figures were left out of date by a change made here reads them again before the PDF can use them
		if (this.rowStale && !this.rowRefreshing) {
			void this.refreshRow(this.row?.project?.id);
		}
	}

	// ── Links and actions ───────────────────────────────────────────────────

	/** The project's own page. */
	get projectLink(): string[] | null {
		const id = this.row?.project?.id;
		return id ? ['/pages/organization/projects/view', id] : null;
	}

	/** A task's own page; `null` without a task. */
	taskLink(taskId: string | null | undefined): string[] | null {
		return taskId ? ['/pages/tasks/view', taskId] : null;
	}

	/** A member's name: their user's, else the employee's own (a placeholder member has no user). */
	memberName(employee: IEmployee | null | undefined): string {
		const user = employee?.user;
		return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || employee?.fullName || '';
	}

	/** What the button that opens an entry reads out: which entry it is, by its time, task and member. */
	entryLabel(log: ITimeLog): string {
		const t = (key: string) => this._translateService.instant(key);
		const local = (value: Date | string) => moment.utc(value).tz(this.timeZone).locale(this.locale);
		const until =
			log.isRunning || !log.stoppedAt
				? t('REPORT_PAGE.TIME_LIMIT.DETAILS.RUNNING')
				: local(log.stoppedAt).format(this.clock);
		const day = this.isMultiDay ? `${local(log.startedAt).format('LL')}, ` : '';
		const task = log.task?.title || t('REPORT_PAGE.NO_TASK');
		const member = this.memberName(log.employee);
		return `${t('REPORT_PAGE.TIME_LIMIT.DETAILS.OPEN_ENTRY')}: ${day}${local(log.startedAt).format(this.clock)} – ${until}, ${task}${member ? ', ' + member : ''}`;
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
				tap((result: ITimeLog | unknown) => {
					this.changed = true;
					const projectId = this.row?.project?.id;
					void this.refreshRow(projectId);
					// A saved entry moved to another project of the report changes that project's figures too
					const movedTo = (result as ITimeLog)?.projectId;
					if (movedTo && movedTo !== projectId && this.rows.some((line) => line.project?.id === movedTo)) {
						void this.refreshRow(movedTo);
					}
					this.load();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/** Reads the project's line again, after that read failed. */
	retryRow(): void {
		void this.refreshRow(this.row?.project?.id);
	}

	/** Reads the entries and the members' billing rates again, after the costs could not be worked out. */
	retryCosts(): void {
		this.memberRates = null;
		this.load();
	}

	widthOf(value: number, of: number): number {
		return of > 0 ? Math.min((value * 100) / of, 100) : 0;
	}

	close(): void {
		this._dialogRef.close(this.changed);
	}

	/**
	 * Opens the print dialog on a print-only page of everything the dialog shows - the figures, the breakdowns and
	 * every time entry - where it is saved as a PDF (or printed).
	 */
	downloadPdf(): void {
		const t = (key: string, params?: Record<string, unknown>) => this._translateService.instant(key, params);
		const b = (key: string, params?: Record<string, unknown>) =>
			t('REPORT_PAGE.PROJECT_BUDGET.DETAILS.' + key, params);
		const d = (key: string, params?: Record<string, unknown>) => t('REPORT_PAGE.TIME_LIMIT.DETAILS.' + key, params);
		const date = (value: string) => moment(value, 'YYYY-MM-DD').locale(this.locale).format('LL');
		const time = (value: Date | string) =>
			moment.utc(value).tz(this.timeZone).locale(this.locale).format(this.clock);
		const share = (value: number) => `${value}%`;
		const amount = (value: number) => this.formatAmount(value);
		const period = this.rangeStart
			? this.isMultiDay
				? `${date(this.rangeStart)} – ${date(this.rangeEnd)}`
				: date(this.rangeStart)
			: '';
		const name = this.projectName || t('REPORT_PAGE.NO_PROJECT');
		// A cost budget lists the cost of each line beside its time, unless a rate that prices it could not be read
		const costColumn = this.showsCost ? [{ label: b('COST'), numeric: true }] : [];
		const costCell = (cost: number) => (this.showsCost ? [this.formatMoney(cost)] : []);

		const tables: ITimeLimitPrintTable[] = [
			{
				title: b('BY_MEMBER'),
				caption: this.showsCost ? b('COST_NOTE') : null,
				columns: [
					{ label: t('REPORT_PAGE.EMPLOYEE') },
					{ label: t('REPORT_PAGE.DURATION'), numeric: true },
					...costColumn,
					{ label: '%', numeric: true }
				],
				rows: this.members.map((member) => [
					this.memberName(member.employee) || t('REPORT_PAGE.NO_EMPLOYEE'),
					formatDuration(member.duration),
					...costCell(member.cost),
					share(member.share)
				])
			}
		];
		if (this.periods.length > 1) {
			tables.push({
				title: t(this.periodTitle),
				columns: [
					{ label: t('REPORT_PAGE.DATE') },
					{ label: t('REPORT_PAGE.DURATION'), numeric: true },
					...costColumn
				],
				rows: this.periods.map((item) => [
					this.periodUnit === 'day' ? date(item.start) : item.label,
					item.duration ? formatDuration(item.duration) : '—',
					...costCell(item.cost)
				])
			});
		}
		tables.push(
			{
				title: d('TIME_SPLIT'),
				columns: [
					{ label: d('TYPE') },
					{ label: t('REPORT_PAGE.DURATION'), numeric: true },
					{ label: '%', numeric: true }
				],
				rows: this.types.map((item) => [t(item.label), formatDuration(item.duration), share(item.share)])
			},
			{
				title: d('TOP_TASKS'),
				columns: [
					{ label: d('TASK') },
					{ label: d('ENTRIES'), numeric: true },
					{ label: t('REPORT_PAGE.DURATION'), numeric: true },
					...costColumn
				],
				rows: this.tasks.map((task) => [
					task.title || t('REPORT_PAGE.NO_TASK'),
					String(task.entries),
					formatDuration(task.duration),
					...costCell(task.cost)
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
								this.memberName(log.employee) || t('REPORT_PAGE.NO_EMPLOYEE')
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
		);

		const pdf: ITimeLimitPrintDocument = {
			lang: this.locale,
			rtl: ['ar', 'he'].includes(this.locale),
			title: [b('TITLE'), name, this.rangeStart + (this.isMultiDay ? '_' + this.rangeEnd : '')]
				.filter(Boolean)
				.join(' - '),
			organization: this.organization?.name ?? null,
			printedOn: d('PRINTED_ON', { date: moment().locale(this.locale).format('LL') }),
			heading: `${b('TITLE')} · ${name}`,
			period,
			notes: [
				...(this.overBudget > 0
					? [b('OVER_BUDGET_NOTE', { over: amount(this.overBudget), percent: this.percentage })]
					: []),
				...(this.costsUnavailable ? [b('COSTS_UNAVAILABLE')] : []),
				...(this.listsLessThanSpent
					? [b('LISTED_LESS_THAN_SPENT', { listed: amount(this.listedAmount), spent: amount(this.spent) })]
					: [])
			],
			figures: [
				{
					label: t('REPORT_PAGE.BUDGET'),
					value: this.budget > 0 ? amount(this.budget) : b('NO_BUDGET'),
					sub: b(this.isCost ? 'BUDGET_COST' : 'BUDGET_HOURS')
				},
				{
					label: t('REPORT_PAGE.SPENT'),
					value: amount(this.spent),
					sub: this.isCost ? b('TIME_LOGGED', { duration: formatDuration(this.totalDuration) }) : null
				},
				this.overBudget > 0
					? { label: b('OVER_BUDGET'), value: amount(this.overBudget), alert: true }
					: { label: t('REPORT_PAGE.REMAINING'), value: amount(this.remaining) },
				{ label: b('USED'), value: share(this.percentage) }
			],
			secondaryFigures: [
				{ label: b('MEMBERS'), value: String(this.members.length) },
				{ label: d('ENTRIES'), value: String(this.entryCount) },
				{ label: d('AVG_ACTIVITY'), value: this.activity !== null ? share(this.activity) : '—' },
				{ label: d('BILLABLE'), value: formatDuration(this.billable), sub: share(this.billableShare) }
			],
			tables
		};

		printTimeLimitDetails(pdf);
	}

	// ── Loading ─────────────────────────────────────────────────────────────

	private get locale(): string {
		return this._translateService.getCurrentLang() || 'en';
	}

	/** The clock the report's filters chose, else the organization's. */
	private get clock(): string {
		const format = this.timeFormat ?? this.organization?.timeFormat;
		return format === TimeFormatEnum.FORMAT_24_HOURS ? 'HH:mm' : 'hh:mm A';
	}

	/** A budget figure as text: hours as `HH:mm:ss`, money in the organization's currency. */
	private formatAmount(value: number): string {
		return this.isCost ? this.formatMoney(value) : formatDuration(value * 3600);
	}

	/**
	 * Money as the dialog writes it: the organization's currency symbol, on the side the organization puts it (as the
	 * `position` pipe does on screen), else on the side the locale puts it.
	 */
	private formatMoney(value: number): string {
		const currency = this.organization?.currency;
		const amount = Number(value) || 0;
		let symbol = currency ?? '';
		let number = amount.toFixed(2);
		let symbolFirst = true;
		try {
			const parts = new Intl.NumberFormat(this.locale, {
				...(currency ? { style: 'currency', currency, currencyDisplay: 'symbol' } : {}),
				minimumFractionDigits: 2,
				maximumFractionDigits: 2
			}).formatToParts(amount);
			const at = parts.findIndex((part) => part.type === 'currency');
			if (at >= 0) {
				symbol = parts[at].value;
				symbolFirst = at < parts.findIndex((part) => part.type === 'integer');
			}
			number = parts
				.filter((part) => part.type !== 'currency')
				.map((part) => part.value)
				.join('')
				.trim();
		} catch {
			// An unknown currency code: the code itself, before the amount
		}
		if (!symbol) {
			return number;
		}
		switch (this.organization?.currencyPosition) {
			case CurrencyPosition.LEFT:
				symbolFirst = true;
				break;
			case CurrencyPosition.RIGHT:
				symbolFirst = false;
				break;
		}
		return symbolFirst ? `${symbol} ${number}` : `${number} ${symbol}`;
	}

	private load(): void {
		this.resetBreakdown();
		void this.loadBreakdown();
	}

	private resetBreakdown(): void {
		this.members = [];
		this.periods = this.buildPeriods();
		this.tasks = [];
		this.types = [];
		this.allEntries = [];
		this.entries = [];
		this.entryCount = 0;
		this.totalDuration = 0;
		this.totalCost = 0;
		this.billable = 0;
		this.activity = null;
		this.entryActivity = new Map();
		this.costsUnavailable = false;
	}

	/**
	 * The report's range cut into days, weeks or months, so a quiet stretch shows as one rather than going missing.
	 * Weeks run from the first day of the range; months are calendar months, the first and last cut to the range.
	 */
	private buildPeriods(): IBudgetPeriod[] {
		if (!this.rangeStart || !this.rangeEnd) {
			return [];
		}
		const start = moment(this.rangeStart, 'YYYY-MM-DD');
		const end = moment(this.rangeEnd, 'YYYY-MM-DD');
		this.periodUnit = budgetPeriodUnit(end.diff(start, 'days') + 1);

		const short = (value: moment.Moment) => value.clone().locale(this.locale).format('ll');
		const periods: IBudgetPeriod[] = [];
		for (const from = start.clone(); from.isSameOrBefore(end, 'day'); ) {
			let to: moment.Moment;
			let label: string;
			if (this.periodUnit === 'day') {
				to = from.clone();
				label = short(from);
			} else if (this.periodUnit === 'week') {
				to = moment.min(from.clone().add(6, 'days'), end);
				label = `${short(from)} – ${short(to)}`;
			} else {
				to = moment.min(from.clone().endOf('month').startOf('day'), end);
				label = from.clone().locale(this.locale).format('MMMM YYYY');
			}
			periods.push({ start: from.format('YYYY-MM-DD'), end: to.format('YYYY-MM-DD'), label, duration: 0, cost: 0 });
			from.add(to.diff(from, 'days') + 1, 'days');
		}
		return periods;
	}

	/**
	 * Reads the project's time logs in the report's range - as the report counts them: its employees, no breaks, and
	 * the logs that hold no time slot too (`includeSlotless`), which the budget counts and the list leaves out unless
	 * asked - with their slots' activity, and folds them into the dialog's figures and lists.
	 */
	private async loadBreakdown(): Promise<void> {
		const projectId = this.row?.project?.id;
		if (!projectId || !this.request) {
			return;
		}

		// The filters the report itself reads; its team filter is not one of them
		const { organizationId, tenantId, startDate, endDate, timeZone, employeeIds } = this.request;
		const request: IGetTimeLogReportInput = {
			organizationId,
			tenantId,
			startDate,
			endDate,
			timeZone,
			...(employeeIds?.length ? { employeeIds } : {}),
			projectIds: [projectId],
			includeSlotless: true
		};

		const ticket = ++this.loadTicket;
		this.loading = true;
		this.failed = false;

		try {
			// The project and the contact too: an entry opens from here in the time log dialog, which shows them
			const logs =
				(await this._timesheetService.getTimeLogs(request, [
					'employee.user',
					'task',
					'timeSlots',
					'project',
					'organizationContact'
				])) || [];
			if (ticket !== this.loadTicket) {
				return;
			}
			if (this.isCost && this.needsMemberRates(logs)) {
				await this.loadMemberRates();
				if (ticket !== this.loadTicket) {
					return;
				}
			}
			// Costs only when every entry's rate is known: never one at the default rate for a rate that was not read
			this.costsUnavailable = this.isCost && !this.canPrice(logs);
			this.buildBreakdown(logs);
		} catch (error) {
			if (ticket !== this.loadTicket) {
				return;
			}
			console.error('Error while loading the project budget details', error);
			this.failed = true;
		} finally {
			if (ticket === this.loadTicket) {
				this.loading = false;
				this._cd.markForCheck();
			}
		}
	}

	/**
	 * Reads a project's line anew after an entry changed here, so its headline figures follow the change: the project
	 * on screen, or one an entry was moved to. A project with nothing left in the range has spent nothing of its budget.
	 *
	 * @param projectId - The project whose line to read.
	 */
	private async refreshRow(projectId: string | undefined): Promise<void> {
		if (!projectId || !this.request) {
			return;
		}
		const ticket = (this.rowTickets.get(projectId) ?? 0) + 1;
		this.rowTickets.set(projectId, ticket);
		this.refreshingRows.add(projectId);
		try {
			const lines = (await this._timesheetService.getProjectBudgetLimit({
				...this.request,
				projectIds: [projectId]
			})) as IProjectBudgetLimitReport[];
			if (ticket !== this.rowTickets.get(projectId)) {
				return;
			}
			const base = this.rows.find((line) => line.project?.id === projectId) ?? this.row;
			const found = (lines || []).find((line) => line.project?.id === projectId);
			const row: IProjectBudgetLimitReport = found ?? {
				...base,
				spent: 0,
				spentPercentage: 0,
				remainingBudget: Number(base.budget) || 0
			};
			this.rows = this.rows.map((line) => (line.project?.id === projectId ? row : line));
			if (this.row?.project?.id === projectId) {
				this.row = row;
			}
			this.staleRows.delete(projectId);
		} catch (error) {
			if (ticket !== this.rowTickets.get(projectId)) {
				return;
			}
			console.error('Error while reading the project budget line again', error);
			this.staleRows.add(projectId);
		} finally {
			if (ticket === this.rowTickets.get(projectId)) {
				this.refreshingRows.delete(projectId);
			}
			this._cd.markForCheck();
		}
	}

	/** Whether a log is priced at its member's own rate, and the read left that rate out of the member it brought. */
	private pricedAtMemberRate(log: ITimeLog): boolean {
		return !storesRates(log) && log.employee?.billRateValue === undefined;
	}

	/** Whether a log is priced at its member's own rate, and the members' rates are not read yet. */
	private needsMemberRates(logs: ITimeLog[]): boolean {
		return !this.memberRates && logs.some((log) => this.pricedAtMemberRate(log));
	}

	/**
	 * Whether every worked log can be priced as the report prices it: none is priced at a member's rate that was not
	 * read. The members' read may have failed or been refused (it needs a permission the report does not), or have left
	 * a member out (it lists the active ones). That member's rate is then unknown, not absent: the report prices the
	 * time at it, so the organization's default rate here would state another amount.
	 */
	private canPrice(logs: ITimeLog[]): boolean {
		return logs.every(
			(log) =>
				log.logType === TimeLogType.BREAK ||
				!this.pricedAtMemberRate(log) ||
				!!this.memberRates?.has(log.employee?.id ?? log.employeeId)
		);
	}

	/**
	 * Reads the organization's members for their own billing rates, once: a load that needs them while the read is in
	 * flight waits for the same read rather than starting another, so an older read can never replace a newer one's
	 * rates. A member it does not return (no longer active, say) has no rate here: the costs are then left out
	 * (`canPrice`).
	 */
	private loadMemberRates(): Promise<void> {
		if (!this.memberRatesRead) {
			this.memberRatesRead = this.readMemberRates().finally(() => (this.memberRatesRead = null));
		}
		return this.memberRatesRead;
	}

	/**
	 * One read of the members' rates. A failed read publishes nothing: the rates read before stay, or, with none, the
	 * costs are left out (`canPrice`) and the next load reads them again. It does not fail the load: the time, the
	 * entries and the activity are still right without the rates.
	 */
	private async readMemberRates(): Promise<void> {
		try {
			const { organizationId, tenantId } = this.request;
			const { items } = await firstValueFrom(this._employeesService.getAll([], { organizationId, tenantId }));
			const rates = new Map<string, number>();
			for (const employee of items || []) {
				// A member returned with no rate (null, or the 0 a member nobody set a rate for is stored with) has none
				// of their own, and is priced at the organization's default; one returned without the field is unknown
				if (employee?.id && employee.billRateValue !== undefined) {
					rates.set(employee.id, Number(employee.billRateValue) || 0);
				}
			}
			this.memberRates = rates;
		} catch (error) {
			console.error("Error while reading the members' billing rates", error);
		}
	}

	/** What a log's time costs against the budget, priced as the report prices it. */
	private costOf(log: ITimeLog): number {
		const memberRate = log.employee?.billRateValue ?? this.memberRates?.get(log.employee?.id ?? log.employeeId);
		const own = Number(storesRates(log) ? log.billRateValue : memberRate);
		const fallback = Number(this.organization?.defaultBillRateValue);
		const rate = own > 0 ? own : fallback > 0 ? fallback : 0;
		return ((Number(log.duration) || 0) / 3600) * rate;
	}

	private buildBreakdown(logs: ITimeLog[]): void {
		const worked = [...logs]
			.filter((log) => log.logType !== TimeLogType.BREAK)
			.sort((a, b) => moment(a.startedAt).valueOf() - moment(b.startedAt).valueOf());

		const byMember = new Map<string, IBudgetMember>();
		const byTask = new Map<string, IBudgetTask>();
		const byType = new Map<TimeLogType, number>();
		const entryActivity = new Map<string, number>();
		const periods = this.periods.map((period) => ({ ...period }));
		let totalDuration = 0;
		let totalCost = 0;
		let billable = 0;
		let slotOverall = 0;
		let slotDuration = 0;

		for (const log of worked) {
			const duration = Number(log.duration) || 0;
			const cost = this.showsCost ? this.costOf(log) : 0;
			totalDuration += duration;
			totalCost += cost;

			const memberId = log.employee?.id || log.employeeId || 'none';
			const member = byMember.get(memberId) || {
				id: memberId,
				employee: log.employee || null,
				duration: 0,
				cost: 0,
				entries: 0,
				share: 0
			};
			member.duration += duration;
			member.cost += cost;
			member.entries += 1;
			byMember.set(memberId, member);

			// An entry starting just outside the range's days (the API bounds use today's offset) counts on its edge
			if (periods.length) {
				const day = moment.utc(log.startedAt).tz(this.timeZone).format('YYYY-MM-DD');
				const period =
					periods.find((item) => item.start <= day && day <= item.end) ??
					(day < periods[0].start ? periods[0] : periods[periods.length - 1]);
				period.duration += duration;
				period.cost += cost;
			}

			const taskId = log.task?.id ? `task:${log.task.id}` : 'none';
			const task = byTask.get(taskId) || {
				id: taskId,
				taskId: log.task?.id || null,
				title: log.task?.title || null,
				duration: 0,
				cost: 0,
				entries: 0
			};
			task.duration += duration;
			task.cost += cost;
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

		this.totalDuration = totalDuration;
		this.totalCost = totalCost;
		const total = this.measureTotal;

		this.members = [...byMember.values()]
			.map((member) => ({ ...member, share: this.percentOf(this.measureOf(member), total) }))
			.sort((a, b) => this.measureOf(b) - this.measureOf(a));
		this.periods = periods;
		this.tasks = [...byTask.values()].sort((a, b) => b.duration - a.duration).slice(0, MAX_TASKS);
		this.types = TYPE_ORDER.filter(({ type }) => byType.get(type) > 0).map(({ type, label }) => ({
			type,
			label,
			duration: byType.get(type),
			share: this.percentOf(byType.get(type), totalDuration)
		}));
		this.billable = billable;
		this.activity = slotDuration > 0 ? Math.round((slotOverall * 100) / slotDuration) : null;
		this.entryActivity = entryActivity;
		this.allEntries = worked;
		this.entryCount = worked.length;
		this.entries = worked.slice(0, MAX_ENTRIES);
	}

	private percentOf(value: number, of: number): number {
		return of > 0 ? Math.round((value * 100) / of) : 0;
	}
}
