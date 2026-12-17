import { HttpClient, HttpParams } from '@angular/common/http';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	effect,
	inject,
	OnInit,
	signal,
	untracked
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import {
	NbButtonModule,
	NbCardModule,
	NbDialogService,
	NbIconModule,
	NbInputModule,
	NbSelectModule,
	NbSpinnerModule,
	NbTabsetModule,
	NbTooltipModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom, interval, Observable, of } from 'rxjs';
import { filter } from 'rxjs/operators';
import {
	IGetTimeLogInput,
	IOrganizationSprint,
	IOrganizationSprintSummary,
	IPagination,
	ITimesheet,
	PermissionsEnum,
	TimesheetStatus
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { Store, TimesheetService, ToastrService } from '@gauzy/ui-core/core';
import { currentSprint, datedSprints } from '../../models/current-sprint';
import {
	apiRange,
	bySprint,
	clockOf,
	dayKey,
	dayTimeline,
	entriesOfLogs,
	filterEntries,
	formatMinutes,
	formatMoney,
	fromDayKey,
	hoursByPerson,
	hoursByProject,
	isWeekend,
	LEDGER_DAY_NORM_MIN,
	LEDGER_PERIODS,
	ledgerAccess,
	ledgerAlerts,
	LedgerAlert,
	ledgerCsv,
	LedgerEntry,
	ledgerKpis,
	LedgerPerson,
	LedgerPeriodKind,
	LedgerTimeLog,
	LedgerTimeSlot,
	periodRange,
	personDayGrid,
	projectBudgets,
	LedgerBudgetReport,
	shiftAnchor,
	shiftCustom,
	taskDayGrid,
	workingNow
} from '../../models/time-ledger';
import { TaskViewsAvailabilityService, TaskViewsUserScope } from '../../services/task-views-availability.service';
import { EMPTY_OPTIONS, personName, TaskViewsOptionsService } from '../../services/task-views-options.service';
import { ConfirmDialogComponent } from '../confirm-dialog/confirm-dialog.component';

type LedgerTab = 'sheet' | 'day' | 'reports' | 'requests';

/** The colours of projects without one of their own (Gauzy's theme palette, in order). */
const PALETTE = ['#6e49e8', '#0a84e0', '#00a37a', '#e8930c', '#d9467e', '#8a94ad', '#3366ff', '#00b887', '#ff708d'];
/** How far back the alerts and „who works now” look. */
const RECENT_DAYS = 14;
/** How often the live parts are read again. */
const REFRESH_MS = 120_000;

/**
 * [GARD] Ewidencja czasu: the time people logged with the GARD Timer, from Gauzy's time logs — one card with the
 * period, the filters and the figures, then the time sheet (people × days, or one person's tasks × days), one
 * person's day on an hour axis with its activity, and the reports; alerts and who works now beside them.
 *
 * Who sees what follows Gauzy's permissions ({@link ledgerAccess}): a reader without `CHANGE_SELECTED_EMPLOYEE` sees
 * their own hours only (the API answers nothing else to them); amounts in zł need `ORG_EMPLOYEES_EDIT` as well and
 * are never computed for anyone else. Read only, but for approving timesheets (`CAN_APPROVE_TIMESHEET`).
 */
@Component({
	selector: 'ngx-task-views-time-ledger-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbInputModule,
		NbSelectModule,
		NbSpinnerModule,
		NbTabsetModule,
		NbTooltipModule,
		TranslatePipe
	],
	templateUrl: './time-ledger-page.component.html',
	styleUrl: './time-ledger-page.component.scss'
})
export class TimeLedgerPageComponent implements OnInit {
	private readonly http = inject(HttpClient);
	private readonly store = inject(Store);
	private readonly timesheets = inject(TimesheetService);
	private readonly availability = inject(TaskViewsAvailabilityService);
	private readonly optionsService = inject(TaskViewsOptionsService);
	private readonly translate = inject(TranslateService);
	private readonly toastr = inject(ToastrService);
	private readonly dialogs = inject(NbDialogService);
	private readonly destroyRef = inject(DestroyRef);

	protected readonly periods = LEDGER_PERIODS;
	protected readonly fm = formatMinutes;
	protected readonly clock = clockOf;
	protected readonly norm = LEDGER_DAY_NORM_MIN;
	protected readonly ALL = '__all__';

	// ------------------------------------------------------------ who and where

	protected readonly scope = signal<TaskViewsUserScope | null>(null);
	protected readonly meId = signal<string | null>(null);
	private readonly rolePermissions = toSignal(
		(this.store.userRolePermissions$ as Observable<unknown> | undefined) ?? of(null),
		{ initialValue: null }
	);
	/** What the reader may see: the team, money, approvals. */
	protected readonly access = computed(() => {
		this.rolePermissions();
		return ledgerAccess((permission) => {
			try {
				return this.store.hasPermission(permission as PermissionsEnum);
			} catch {
				return false;
			}
		});
	});
	protected readonly organizationName = signal('');
	private readonly currency = signal<string | null>(null);

	// ------------------------------------------------------------ the header's choices

	protected readonly period = signal<LedgerPeriodKind>('week');
	protected readonly anchor = signal<Date>(new Date());
	protected readonly custom = signal<{ from: string; to: string }>({
		from: dayKey(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
		to: dayKey(new Date())
	});
	protected readonly sprints = signal<IOrganizationSprint[]>([]);
	protected readonly sprintId = signal<string | null>(null);
	protected readonly projectId = signal<string | null>(null);
	protected readonly employeeId = signal<string | null>(null);
	protected readonly tab = signal<LedgerTab>('sheet');

	// ------------------------------------------------------------ what was read

	protected readonly people = signal<LedgerPerson[]>([]);
	private readonly options = signal(EMPTY_OPTIONS);
	private readonly periodEntries = signal<LedgerEntry[]>([]);
	private readonly recentEntries = signal<LedgerEntry[]>([]);
	protected readonly loading = signal(false);
	protected readonly failed = signal(false);
	protected readonly now = signal(new Date());
	private read = 0;

	protected readonly sprint = computed(() => this.sprints().find((s) => s.id === this.sprintId()) ?? null);
	protected readonly range = computed(() =>
		periodRange(this.period(), this.anchor(), { sprint: this.sprint(), custom: this.custom() })
	);
	protected readonly today = computed(() => dayKey(this.now()));

	/** The people shown: one when picked (or when the reader sees only themselves), else everyone. */
	protected readonly shownPeople = computed(() => {
		const id = this.access().team ? this.employeeId() : this.meId();
		const people = this.people();
		return id ? people.filter((person) => person.id === id) : people;
	});
	private readonly peopleById = computed(() => new Map(this.people().map((person) => [person.id, person])));
	/** The entries of the period, of the people shown and of the project picked. */
	protected readonly entries = computed(() => {
		const id = this.access().team ? this.employeeId() : this.meId();
		return filterEntries(this.periodEntries(), {
			days: this.range().days,
			employeeIds: id ? [id] : null,
			projectId: this.projectId()
		});
	});
	protected readonly single = computed(() => !this.access().team || !!this.employeeId());

	// ------------------------------------------------------------ figures

	protected readonly kpis = computed(() => ledgerKpis(this.entries(), this.people(), this.access().money));
	protected readonly grid = computed(() =>
		personDayGrid(this.entries(), this.shownPeople(), this.range().days, this.access().money)
	);
	protected readonly taskGrid = computed(() => {
		const person = this.shownPeople()[0] ?? null;
		return taskDayGrid(this.entries(), this.range().days, person, this.access().money);
	});
	protected readonly dayHeads = computed(() => {
		const names = this.translate.instant('TASK_VIEWS.LEDGER.DOW').split(',');
		return this.range().days.map((key) => {
			const date = fromDayKey(key);
			return {
				key,
				dow: names[date.getDay()] ?? '',
				date: `${date.getDate()}.${String(date.getMonth() + 1).padStart(2, '0')}`,
				weekend: isWeekend(key),
				today: key === this.today(),
				future: key > this.today()
			};
		});
	});
	protected readonly periodLabel = computed(() => {
		const range = this.range();
		const kind = this.period();
		const months = this.translate.instant('TASK_VIEWS.LEDGER.MONTHS').split(',');
		const from = fromDayKey(range.from);
		const to = fromDayKey(range.to);
		if (kind === 'month') return `${months[from.getMonth()] ?? ''} ${from.getFullYear()}`;
		if (kind === 'sprint' && this.sprint()) return this.sprint()!.name ?? '';
		const d = (date: Date) => `${date.getDate()}.${String(date.getMonth() + 1).padStart(2, '0')}`;
		if (range.from === range.to) return `${d(from)}.${from.getFullYear()}`;
		return `${d(from)} – ${d(to)}.${to.getFullYear()}`;
	});

	protected readonly projectOptions = computed(() => {
		const known = new Map<string, string>();
		for (const option of this.options().project ?? []) known.set(String(option.value), option.label);
		for (const entry of this.periodEntries()) {
			if (entry.projectId && !known.has(entry.projectId)) known.set(entry.projectId, entry.projectName ?? '');
		}
		return [...known.entries()]
			.map(([id, name]) => ({ id, name }))
			.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
	});
	private readonly projectColors = computed(() => {
		const colors = new Map<string, string>();
		let i = 0;
		for (const entry of [...this.periodEntries(), ...this.recentEntries()]) {
			const id = entry.projectId ?? '';
			if (!colors.has(id)) colors.set(id, entry.projectColor || PALETTE[i++ % PALETTE.length]);
		}
		return colors;
	});

	// ------------------------------------------------------------ side panel

	protected readonly alerts = computed<LedgerAlert[]>(() => {
		if (!this.access().team) return [];
		return ledgerAlerts(this.recentEntries(), this.people(), this.now());
	});
	protected readonly live = computed(() =>
		workingNow(this.recentEntries()).map((entry) => ({
			entry,
			name: this.nameOf(entry.employeeId),
			since: formatMinutes((this.now().getTime() - entry.start.getTime()) / 60000)
		}))
	);
	protected readonly idle = computed(() => {
		if (!this.access().team) return '';
		const working = new Set(this.live().map((row) => row.entry.employeeId));
		const active = new Set(this.recentEntries().map((entry) => entry.employeeId));
		return this.people()
			.filter((person) => active.has(person.id) && !working.has(person.id))
			.map((person) => person.name.split(' ')[0])
			.join(', ');
	});

	// ------------------------------------------------------------ Oś dnia

	protected readonly dayPersonId = signal<string | null>(null);
	protected readonly dayKey = signal<string>(dayKey(new Date()));
	private readonly dayEntries = signal<LedgerEntry[]>([]);
	private readonly daySlots = signal<LedgerTimeSlot[]>([]);
	protected readonly dayLoading = signal(false);
	protected readonly dayOptions = computed(() => {
		const today = this.today();
		const days = this.range().days.filter((key) => key <= today && !isWeekend(key));
		if (!days.length) {
			for (let date = fromDayKey(today); days.length < 5; date = new Date(date.getTime() - 86_400_000)) {
				if (!isWeekend(dayKey(date))) days.unshift(dayKey(date));
			}
		}
		const day = this.dayKey();
		if (day && !days.includes(day)) days.push(day);
		return days.sort();
	});
	protected readonly dayPeople = computed(() => this.shownPeople());
	protected readonly timeline = computed(() => {
		const project = this.projectId();
		return dayTimeline(
			this.dayEntries().filter((entry) => !project || entry.projectId === project),
			this.daySlots()
		);
	});
	protected readonly axisTicks = computed(() => {
		const t = this.timeline();
		const span = t.axisEnd - t.axisStart;
		const step = span > 12 * 60 ? 120 : 60;
		const ticks: { at: number; label: string }[] = [];
		for (let m = t.axisStart; m <= t.axisEnd; m += step) ticks.push({ at: this.x(m), label: clockOf(m) });
		return ticks;
	});

	// ------------------------------------------------------------ Raporty

	protected readonly byProject = computed(() => {
		const bars = hoursByProject(this.entries(), this.access().money, this.people());
		const max = Math.max(1, ...bars.map((bar) => bar.minutes));
		return bars.map((bar) => ({ ...bar, color: this.colorOf(bar.id), width: (bar.minutes / max) * 100 }));
	});
	protected readonly byPerson = computed(() => {
		const bars = hoursByPerson(this.entries(), this.people(), this.access().money);
		const max = Math.max(1, ...bars.map((bar) => bar.minutes));
		return bars.map((bar) => ({
			...bar,
			parts: (bar.segments ?? []).map((segment) => ({
				...segment,
				color: this.colorOf(segment.id),
				width: (segment.minutes / max) * 100
			}))
		}));
	});
	protected readonly costByPerson = computed(() => {
		if (!this.access().money) return [];
		const bars = this.byPerson().filter((bar) => (bar.cost ?? 0) > 0);
		const max = Math.max(1, ...bars.map((bar) => bar.cost ?? 0));
		return bars
			.map((bar) => ({ ...bar, width: ((bar.cost ?? 0) / max) * 100 }))
			.sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0));
	});
	protected readonly billable = computed(() => {
		const k = this.kpis();
		const share = k.minutes ? Math.round((k.billable / k.minutes) * 100) : 0;
		return { minutes: k.billable, other: k.minutes - k.billable, share };
	});
	/** The last sprints up to the current one (at most four), with their plan and hours. */
	protected readonly sprintReport = signal<
		{ id: string; name: string; planned: number; worked: number; cost?: number }[]
	>([]);
	protected readonly sprintReportMax = computed(() =>
		Math.max(1, ...this.sprintReport().map((row) => Math.max(row.planned, row.worked)))
	);
	protected readonly sprintCostMax = computed(() =>
		Math.max(1, ...this.sprintReport().map((row) => row.cost ?? 0))
	);
	private readonly budgetReports = signal<LedgerBudgetReport[] | null>(null);
	protected readonly budgets = computed(() => projectBudgets(this.budgetReports(), this.access().money));
	protected readonly summary = signal<IOrganizationSprintSummary | null>(null);

	// ------------------------------------------------------------ approvals

	protected readonly weekSheets = signal<ITimesheet[]>([]);
	protected readonly oneWeek = computed(() => {
		const range = this.range();
		return this.period() === 'week' && range.days.length === 7;
	});
	protected readonly sheetOf = computed(() => {
		const map = new Map<string, ITimesheet>();
		for (const sheet of this.weekSheets()) if (sheet.employeeId) map.set(String(sheet.employeeId), sheet);
		return map;
	});

	/** The access the people were read with: they are read again when the permissions arrive or change. */
	private peopleReadFor: string | null = null;

	constructor() {
		effect(() => {
			const access = this.access();
			const key = `${access.team}|${access.money}`;
			untracked(() => {
				if (!this.scope() || this.peopleReadFor === null || this.peopleReadFor === key) return;
				void this.loadPeople().then(() => this.loadTabData());
			});
		});
	}

	ngOnInit(): void {
		this.availability.scope$
			.pipe(
				filter((scope): scope is TaskViewsUserScope => !!scope),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((scope) => {
				this.scope.set(scope);
				const user = this.store.user as { employee?: { id?: string } | null; employeeId?: string | null } | null;
				const me = user?.employee?.id ?? user?.employeeId ?? null;
				this.meId.set(me ? String(me) : null);
				this.dayPersonId.set(me ? String(me) : null);
				const organization = this.store.selectedOrganization as { name?: string; currency?: string } | null;
				this.organizationName.set(organization?.name ?? '');
				this.currency.set(organization?.currency ?? null);
				void this.loadAll();
				this.optionsService
					.options(scope)
					.pipe(takeUntilDestroyed(this.destroyRef))
					.subscribe((options) => this.options.set(options));
			});
		interval(30_000)
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe(() => this.now.set(new Date()));
		interval(REFRESH_MS)
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe(() => void this.loadRecent());
	}

	// ------------------------------------------------------------ reading

	private base(): { organizationId: string; tenantId?: string } {
		const scope = this.scope()!;
		return { organizationId: scope.organizationId, ...(scope.tenantId ? { tenantId: scope.tenantId } : {}) };
	}

	/** Everything once the scope is known: people, sprints, then the period and the side panel. */
	protected async loadAll(): Promise<void> {
		if (!this.scope()) return;
		await Promise.all([this.loadPeople(), this.loadSprints()]);
		await Promise.all([this.loadPeriod(), this.loadRecent()]);
		void this.loadTabData();
	}

	/** The time logs of some period (every person the reader may see), with their slots' activity. */
	private async readLogs(range: { from: string; to: string }, employeeIds?: string[]): Promise<LedgerEntry[]> {
		const request = {
			...this.base(),
			...apiRange(range),
			...(employeeIds?.length ? { employeeIds } : {})
		} as unknown as IGetTimeLogInput;
		const logs = await this.timesheets.getTimeLogs(request, ['timeSlots'] as never[]);
		return entriesOfLogs((logs ?? []) as unknown as LedgerTimeLog[], new Date());
	}

	protected async loadPeriod(): Promise<void> {
		if (!this.scope()) return;
		const read = ++this.read;
		this.loading.set(true);
		this.failed.set(false);
		try {
			const entries = await this.readLogs(this.range());
			if (read === this.read) this.periodEntries.set(entries);
		} catch {
			if (read === this.read) this.failed.set(true);
		} finally {
			if (read === this.read) this.loading.set(false);
		}
		void this.loadSummary();
		void this.loadWeekSheets();
	}

	private async loadRecent(): Promise<void> {
		if (!this.scope()) return;
		this.now.set(new Date());
		const today = dayKey(new Date());
		const from = dayKey(new Date(Date.now() - RECENT_DAYS * 86_400_000));
		try {
			this.recentEntries.set(await this.readLogs({ from, to: today }));
		} catch {
			// The side panel stays as it was.
		}
	}

	/** The organization's people: with their rates only for a reader who may see money. */
	private async loadPeople(): Promise<void> {
		const base = this.base();
		const access = this.access();
		const me = this.meId();
		this.peopleReadFor = `${access.team}|${access.money}`;
		type Raw = Parameters<typeof personName>[0] & {
			id?: string;
			billRateValue?: number | string | null;
			billRateCurrency?: string | null;
		};
		const map = (items: Raw[]) =>
			items
				.filter((item) => !!item?.id)
				.map(
					(item): LedgerPerson => ({
						id: String(item.id),
						name: personName(item) || String(item.id),
						imageUrl: item.user?.imageUrl ?? null,
						...(access.money
							? {
									rate: item.billRateValue == null ? null : Number(item.billRateValue) || null,
									currency: item.billRateCurrency ?? this.currency()
								}
							: {})
					})
				)
				.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
		try {
			if (access.money) {
				const answer = await firstValueFrom(
					this.http.get<IPagination<Raw>>(`${API_PREFIX}/employee`, {
						params: toParams({ where: { ...base }, relations: ['user'] })
					})
				);
				this.people.set(map(answer?.items ?? []));
				return;
			}
			if (access.team) {
				const answer = await firstValueFrom(
					this.http.get<IPagination<Raw>>(`${API_PREFIX}/employee/members`, {
						params: new HttpParams({ fromObject: base as Record<string, string> })
					})
				);
				this.people.set(map(answer?.items ?? []));
				return;
			}
		} catch {
			// Below: the reader alone.
		}
		const user = this.store.user as { firstName?: string; lastName?: string; name?: string; imageUrl?: string } | null;
		this.people.set(
			me
				? [
						{
							id: me,
							name: personName({ user: user ?? null } as never) || this.translate.instant('TASK_VIEWS.MY.ME'),
							imageUrl: user?.imageUrl ?? null
						}
					]
				: []
		);
	}

	private async loadSprints(): Promise<void> {
		try {
			const params = new HttpParams().set('data', JSON.stringify({ findInput: this.base() }));
			const answer = await firstValueFrom(
				this.http.get<IPagination<IOrganizationSprint> | IOrganizationSprint[]>(`${API_PREFIX}/organization-sprint`, {
					params
				})
			);
			const sprints = datedSprints(Array.isArray(answer) ? answer : (answer?.items ?? []));
			this.sprints.set(sprints);
			this.sprintId.set((currentSprint(sprints)?.id as string) ?? sprints[sprints.length - 1]?.id ?? null);
		} catch {
			this.sprints.set([]);
		}
	}

	/** The picked sprint's plan and hours (for the KPI). */
	private async loadSummary(): Promise<void> {
		const id = this.sprintId();
		this.summary.set(null);
		if (!id) return;
		try {
			this.summary.set(await this.readSummary(id));
		} catch {
			// The tile shows the hours without the plan.
		}
	}

	private readSummary(id: string): Promise<IOrganizationSprintSummary> {
		return firstValueFrom(
			this.http.get<IOrganizationSprintSummary>(`${API_PREFIX}/organization-sprint/${id}/summary`, {
				params: new HttpParams().set('organizationId', this.scope()!.organizationId)
			})
		);
	}

	/** What the open tab needs beyond the period's entries. */
	private async loadTabData(): Promise<void> {
		if (this.tab() === 'day') await this.loadDay();
		if (this.tab() === 'reports') await this.loadReports();
	}

	/** One person's entries and slots of one day. */
	protected async loadDay(): Promise<void> {
		const person = this.dayPersonId() ?? this.shownPeople()[0]?.id ?? this.meId();
		if (!person || !this.scope()) {
			this.dayEntries.set([]);
			this.daySlots.set([]);
			return;
		}
		this.dayPersonId.set(person);
		const day = this.dayKey();
		this.dayLoading.set(true);
		try {
			const [entries, slots] = await Promise.all([
				this.readLogs({ from: day, to: day }, [person]),
				this.timesheets
					.getTimeSlots({ ...this.base(), ...apiRange({ from: day, to: day }), employeeIds: [person] } as never)
					.catch(() => [])
			]);
			this.dayEntries.set(entries.filter((entry) => entry.employeeId === person));
			this.daySlots.set((slots ?? []) as LedgerTimeSlot[]);
		} catch {
			this.dayEntries.set([]);
			this.daySlots.set([]);
		} finally {
			this.dayLoading.set(false);
		}
	}

	/** The sprints' plan and hours (and costs), and the projects' budgets. */
	private async loadReports(): Promise<void> {
		const access = this.access();
		const today = Date.now();
		const sprints = this.sprints()
			.filter((sprint) => sprint.startDate && new Date(sprint.startDate).getTime() <= today)
			.slice(-4);
		if (sprints.length) {
			const summaries = await Promise.all(sprints.map((sprint) => this.readSummary(sprint.id as string).catch(() => null)));
			let costs: Map<string, number> | null = null;
			if (access.money) {
				try {
					const from = dayKey(new Date(sprints[0].startDate!));
					const to = dayKey(new Date(sprints[sprints.length - 1].endDate!));
					const entries = filterEntries(await this.readLogs({ from, to }), {
						employeeIds: this.employeeId() ? [this.employeeId()!] : null,
						projectId: this.projectId()
					});
					costs = new Map(
						bySprint(entries, sprints as never, this.people(), true).map((bar) => [bar.id, bar.cost ?? 0])
					);
				} catch {
					costs = null;
				}
			}
			this.sprintReport.set(
				sprints.map((sprint, i) => ({
					id: String(sprint.id),
					name: sprint.name ?? '',
					planned: (summaries[i]?.estimateSeconds ?? 0) / 60,
					worked: (summaries[i]?.workedSeconds ?? 0) / 60,
					...(costs ? { cost: costs.get(String(sprint.id)) ?? 0 } : {})
				}))
			);
		} else {
			this.sprintReport.set([]);
		}
		if (access.team && this.budgetReports() === null) {
			try {
				const reports = await this.timesheets.getProjectBudgetLimit({
					...this.base(),
					startDate: new Date(2000, 0, 1).toISOString(),
					endDate: new Date(Date.now() + 86_400_000).toISOString()
				} as never);
				this.budgetReports.set((reports ?? []) as LedgerBudgetReport[]);
			} catch {
				this.budgetReports.set([]);
			}
		}
	}

	/** The week's timesheets (their approval status), for an approver looking at a week. */
	private async loadWeekSheets(): Promise<void> {
		this.weekSheets.set([]);
		if (!this.access().approve || !this.oneWeek()) return;
		try {
			const sheets = await this.timesheets.getTimeSheets({ ...this.base(), ...apiRange(this.range()) } as never);
			this.weekSheets.set(sheets ?? []);
		} catch {
			// No status column then.
		}
	}

	// ------------------------------------------------------------ actions

	protected pickPeriod(kind: LedgerPeriodKind): void {
		this.period.set(kind);
		if (kind !== 'sprint' && kind !== 'custom') this.anchor.set(new Date());
		void this.loadPeriod().then(() => this.loadTabData());
	}

	protected shift(direction: 1 | -1): void {
		const kind = this.period();
		if (kind === 'sprint') {
			const list = this.sprints();
			const i = list.findIndex((sprint) => sprint.id === this.sprintId());
			const next = list[Math.max(0, Math.min(list.length - 1, i + direction))];
			if (next) this.sprintId.set(next.id as string);
		} else if (kind === 'custom') {
			this.custom.set(shiftCustom(this.custom(), direction));
		} else {
			this.anchor.set(shiftAnchor(kind, this.anchor(), direction));
		}
		void this.loadPeriod().then(() => this.loadTabData());
	}

	protected setCustom(end: 'from' | 'to', value: string): void {
		if (!value) return;
		this.custom.set({ ...this.custom(), [end]: value });
		void this.loadPeriod().then(() => this.loadTabData());
	}

	protected pickSprint(id: string): void {
		this.sprintId.set(id);
		this.period.set('sprint');
		void this.loadPeriod().then(() => this.loadTabData());
	}

	protected pickProject(id: string): void {
		this.projectId.set(id && id !== this.ALL ? id : null);
		if (this.tab() === 'reports') void this.loadReports();
	}

	protected pickPerson(id: string): void {
		const picked = id && id !== this.ALL ? id : null;
		this.employeeId.set(picked);
		if (picked) this.dayPersonId.set(picked);
		void this.loadTabData();
	}

	protected clearFilters(): void {
		this.projectId.set(null);
		this.employeeId.set(null);
		void this.loadTabData();
	}

	protected pickTab(tabId: string | undefined): void {
		const tab = (['sheet', 'day', 'reports', 'requests'] as LedgerTab[]).find((t) => t === tabId) ?? 'sheet';
		if (tab === this.tab()) return;
		this.tab.set(tab);
		void this.loadTabData();
	}

	/** A cell of the time sheet: that person's day on the hour axis. */
	protected openDay(personId: string, day: string): void {
		if (day > this.today()) return;
		this.dayPersonId.set(personId);
		this.dayKey.set(day);
		this.tab.set('day');
		void this.loadDay();
	}

	protected pickDayPerson(id: string): void {
		this.dayPersonId.set(id);
		void this.loadDay();
	}

	protected pickDay(day: string): void {
		this.dayKey.set(day);
		void this.loadDay();
	}

	/** An alert's „show the day”: the person's day (the first day it names, else today). */
	protected showAlert(alert: LedgerAlert): void {
		this.openDay(alert.employeeId, alert.days[alert.days.length - 1] ?? this.today());
	}

	protected refresh(): void {
		this.budgetReports.set(null);
		void this.loadPeriod().then(() => this.loadTabData());
		void this.loadRecent();
	}

	/** The time sheet as a CSV file (amounts only for a reader who may see money). */
	protected exportCsv(): void {
		const csv = ledgerCsv(this.grid(), this.access().money);
		const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `ewidencja-czasu_${this.range().from}_${this.range().to}.csv`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	/** Approves (or denies) a person's timesheet of the week, after a question. */
	protected async decide(personId: string, approve: boolean): Promise<void> {
		const sheet = this.sheetOf().get(personId);
		if (!sheet?.id || !this.access().approve) return;
		const confirmed = await firstValueFrom(
			this.dialogs.open(ConfirmDialogComponent, {
				context: {
					messageKey: approve ? 'TASK_VIEWS.LEDGER.APPROVE_ASK' : 'TASK_VIEWS.LEDGER.DENY_ASK',
					params: { name: this.nameOf(personId), period: this.periodLabel() },
					confirmKey: approve ? 'TASK_VIEWS.LEDGER.APPROVE' : 'TASK_VIEWS.LEDGER.DENY',
					danger: !approve
				}
			}).onClose
		);
		if (!confirmed) return;
		try {
			await this.timesheets.updateStatus({
				...this.base(),
				ids: [sheet.id],
				status: approve ? TimesheetStatus.APPROVED : TimesheetStatus.DENIED
			});
			this.toastr.success(this.translate.instant(approve ? 'TASK_VIEWS.LEDGER.APPROVED' : 'TASK_VIEWS.LEDGER.DENIED'));
			void this.loadWeekSheets();
		} catch {
			this.toastr.danger(this.translate.instant('TASK_VIEWS.LEDGER.DECIDE_FAILED'));
		}
	}

	// ------------------------------------------------------------ helpers for the template

	protected nameOf(id: string): string {
		return this.peopleById().get(id)?.name ?? (id === this.meId() ? this.translate.instant('TASK_VIEWS.MY.ME') : id);
	}

	protected initialsOf(name: string): string {
		return name
			.split(/\s+/)
			.filter(Boolean)
			.map((part) => part[0])
			.join('')
			.slice(0, 2)
			.toUpperCase();
	}

	protected colorOf(projectId: string | null): string {
		return this.projectColors().get(projectId ?? '') ?? PALETTE[0];
	}

	protected money(value: number | null | undefined): string {
		return formatMoney(value ?? 0, this.currency());
	}

	protected dayLabel(key: string): string {
		const names = this.translate.instant('TASK_VIEWS.LEDGER.DOW').split(',');
		const date = fromDayKey(key);
		return `${names[date.getDay()] ?? ''} ${date.getDate()}.${String(date.getMonth() + 1).padStart(2, '0')}`;
	}

	protected daysLabel(days: string[]): string {
		return days.map((day) => this.dayLabel(day)).join(', ');
	}

	/** A minute of the day as a share of the axis of Oś dnia (%). */
	protected x(minute: number): number {
		const t = this.timeline();
		return ((minute - t.axisStart) / Math.max(1, t.axisEnd - t.axisStart)) * 100;
	}

	protected w(minutes: number): number {
		const t = this.timeline();
		return (Math.max(0, minutes) / Math.max(1, t.axisEnd - t.axisStart)) * 100;
	}

	protected activityColor(percent: number): string {
		return percent < 30 ? '#e8930c' : percent < 60 ? '#a48cf2' : '#6e49e8';
	}

	protected statusKey(status: TimesheetStatus | string | undefined): string {
		return `TASK_VIEWS.LEDGER.STATUS.${String(status ?? 'NONE').replace(/\s+/g, '_')}`;
	}

	protected sourceKey(entry: LedgerEntry): string {
		if (entry.manual) return 'TASK_VIEWS.LEDGER.SOURCE.MANUAL';
		return `TASK_VIEWS.LEDGER.SOURCE.${entry.source ?? 'OTHER'}`;
	}

	protected readonly trackKey = (_: number, key: string) => key;
}
