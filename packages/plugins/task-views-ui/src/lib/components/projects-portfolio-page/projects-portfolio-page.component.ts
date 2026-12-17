import { HttpClient, HttpParams } from '@angular/common/http';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	effect,
	HostListener,
	inject,
	OnInit,
	signal,
	untracked
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
	NbButtonModule,
	NbCardModule,
	NbCheckboxModule,
	NbIconModule,
	NbInputModule,
	NbSelectModule,
	NbSpinnerModule,
	NbTooltipModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom, Observable, of } from 'rxjs';
import { filter } from 'rxjs/operators';
import { IGetTimeLogInput, IOrganizationSprint, IPagination, PermissionsEnum } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { Store, TimesheetService } from '@gauzy/ui-core/core';
import { datedSprints } from '../../models/current-sprint';
import {
	buildPortfolio,
	cardOrder,
	filterPortfolio,
	hoursFrom,
	PORTFOLIO_STATES,
	PortfolioFilter,
	portfolioKpis,
	portfolioOptions,
	PortfolioProject,
	PortfolioProjectInput,
	PortfolioSortKey,
	PortfolioState,
	PortfolioStatusInput,
	PortfolioTaskInput,
	portfolioTimeline,
	PROJECT_KINDS,
	ProjectKind,
	sortPortfolio,
	TASK_BUCKETS
} from '../../models/projects-portfolio';
import {
	apiRange,
	dayKey,
	entriesOfLogs,
	formatMinutes,
	formatMoney,
	fromDayKey,
	ledgerAccess,
	LedgerEntry,
	LedgerPerson,
	LedgerTimeLog
} from '../../models/time-ledger';
import { TaskViewsAvailabilityService, TaskViewsUserScope } from '../../services/task-views-availability.service';
import { personName } from '../../services/task-views-options.service';
import { PROJECTS_STOCK_LINK, TASK_GANTT_LINK, TASK_PLAN_LINK } from '../../task-views-ui.constants';

type PortfolioView = 'cards' | 'list' | 'timeline';
const VIEWS: readonly PortfolioView[] = ['cards', 'list', 'timeline'];

/** The colours of projects without one of their own (as Ewidencja czasu draws them). */
const PALETTE = ['#6e49e8', '#0a84e0', '#00a37a', '#e8930c', '#d9467e', '#8a94ad', '#3366ff', '#00b887', '#ff708d'];
/** A page of tasks (the pagination's maximum `take` is 100), and how many pages are read at most (5000 tasks). */
const TASK_PAGE = 100;
const TASK_PAGES_MAX = 50;
/** Where the reader's choice of view is kept. */
const VIEW_KEY = 'gard_projects_portfolio_view';

/** The relations a project is read with: its people, tags and client. */
const PROJECT_RELATIONS = ['members', 'members.employee', 'members.employee.user', 'tags', 'organizationContact'];

/**
 * [GARD] Projekty: the office's projects as one portfolio — cards, a sortable list or a time axis — with their tasks
 * (by status, in the running sprint), the hours logged on them, and for a manager the contract's value against the
 * labour cost. A click on a project opens its panel; „Otwórz w Planowanych zadaniach” opens the planning board on it.
 *
 * Read only, from the API as it is: projects (`/organization-projects`), tasks (`/tasks/pagination`), time logs
 * (`/timesheet/time-log`, as Ewidencja czasu reads them). Stages of a planning procedure are not kept by Gauzy and are
 * not shown. Who sees what follows {@link ledgerAccess}: everyone's hours with `CHANGE_SELECTED_EMPLOYEE` (else the
 * reader's own), amounts in zł only with `ORG_EMPLOYEES_EDIT` too.
 */
@Component({
	selector: 'ngx-task-views-projects-portfolio-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbCheckboxModule,
		NbIconModule,
		NbInputModule,
		NbSelectModule,
		NbSpinnerModule,
		NbTooltipModule,
		TranslatePipe
	],
	templateUrl: './projects-portfolio-page.component.html',
	styleUrl: './projects-portfolio-page.component.scss'
})
export class ProjectsPortfolioPageComponent implements OnInit {
	private readonly http = inject(HttpClient);
	private readonly store = inject(Store);
	private readonly timesheets = inject(TimesheetService);
	private readonly availability = inject(TaskViewsAvailabilityService);
	private readonly translate = inject(TranslateService);
	private readonly router = inject(Router);
	private readonly destroyRef = inject(DestroyRef);

	protected readonly views = VIEWS;
	protected readonly kinds = PROJECT_KINDS;
	protected readonly states = PORTFOLIO_STATES;
	protected readonly buckets = TASK_BUCKETS;
	protected readonly fm = formatMinutes;
	protected readonly ALL = '__all__';
	protected readonly stockLink = PROJECTS_STOCK_LINK;
	protected readonly dayOf = dayKey;
	protected readonly nameOf = (person: { name: string }) => person.name;

	// ------------------------------------------------------------ who and where

	private readonly scope = signal<TaskViewsUserScope | null>(null);
	private readonly rolePermissions = toSignal(
		(this.store.userRolePermissions$ as Observable<unknown> | undefined) ?? of(null),
		{ initialValue: null }
	);
	/** What the reader may see: everyone's hours, money. */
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

	// ------------------------------------------------------------ what was read

	private readonly projectsRaw = signal<PortfolioProjectInput[]>([]);
	private readonly tasks = signal<PortfolioTaskInput[]>([]);
	private readonly statuses = signal<PortfolioStatusInput[]>([]);
	private readonly entries = signal<LedgerEntry[]>([]);
	private readonly people = signal<LedgerPerson[]>([]);
	protected readonly sprints = signal<IOrganizationSprint[]>([]);
	protected readonly hoursSince = signal<string>('');
	/** More tasks than were read (the counts are of the first pages only). */
	protected readonly tasksCut = signal(false);
	protected readonly loading = signal(false);
	protected readonly failed = signal(false);
	protected readonly now = signal(new Date());
	private read = 0;

	// ------------------------------------------------------------ the header's choices

	protected readonly view = signal<PortfolioView>(this.storedView());
	protected readonly term = signal('');
	protected readonly kind = signal<ProjectKind | null>(null);
	protected readonly clientId = signal<string | null>(null);
	protected readonly personId = signal<string | null>(null);
	protected readonly state = signal<PortfolioState | null>(null);
	protected readonly showClosed = signal(false);
	protected readonly sort = signal<{ key: PortfolioSortKey; direction: 1 | -1 }>({ key: 'end', direction: 1 });
	protected readonly selectedId = signal<string | null>(null);

	// ------------------------------------------------------------ figures

	/** The sprints running today (several may overlap). */
	protected readonly runningSprints = computed(() => {
		const now = this.now().getTime();
		return datedSprints(this.sprints()).filter(
			(sprint) => new Date(sprint.startDate!).getTime() <= now && now <= new Date(sprint.endDate!).getTime()
		);
	});
	protected readonly sprintNames = computed(() =>
		this.runningSprints()
			.map((sprint) => sprint.name ?? '')
			.filter(Boolean)
			.join(', ')
	);

	protected readonly portfolio = computed(() =>
		buildPortfolio({
			projects: this.projectsRaw(),
			tasks: this.tasks(),
			statuses: this.statuses(),
			entries: this.entries(),
			people: this.people(),
			sprintIds: this.runningSprints().map((sprint) => String(sprint.id)),
			now: this.now(),
			money: this.access().money,
			currency: this.currency()
		})
	);
	protected readonly options = computed(() => portfolioOptions(this.portfolio()));
	private readonly filter = computed<PortfolioFilter>(() => ({
		term: this.term(),
		kind: this.kind(),
		clientId: this.clientId(),
		personId: this.personId(),
		state: this.state(),
		showClosed: this.showClosed()
	}));
	protected readonly shown = computed(() => filterPortfolio(this.portfolio(), this.filter()));
	protected readonly filtered = computed(
		() => !!(this.term().trim() || this.kind() || this.clientId() || this.personId() || this.state())
	);
	protected readonly kpis = computed(() => portfolioKpis(this.shown(), this.access().money));
	protected readonly cards = computed(() => cardOrder(this.shown()));
	protected readonly rows = computed(() => sortPortfolio(this.shown(), this.sort().key, this.sort().direction));
	protected readonly timeline = computed(() => portfolioTimeline(this.shown(), this.now()));
	protected readonly selected = computed(
		() => this.portfolio().find((project) => project.id === this.selectedId()) ?? null
	);
	protected readonly selectedMax = computed(() =>
		Math.max(1, ...(this.selected()?.hours ?? []).map((row) => row.minutes))
	);
	protected readonly columns = computed(() => {
		const columns: { key: PortfolioSortKey; label: string; num?: boolean }[] = [
			{ key: 'name', label: 'COL.NAME' },
			{ key: 'kind', label: 'COL.KIND' },
			{ key: 'client', label: 'COL.CLIENT' },
			{ key: 'manager', label: 'COL.MANAGER' },
			{ key: 'end', label: 'COL.END' },
			{ key: 'hours', label: 'COL.HOURS', num: true },
			{ key: 'open', label: 'COL.TASKS', num: true },
			{ key: 'state', label: 'COL.STATE' }
		];
		if (this.access().money) columns.push({ key: 'value', label: 'COL.VALUE', num: true });
		return columns;
	});
	private readonly colors = computed(() => {
		const colors = new Map<string, string>();
		this.portfolio().forEach((project, i) => colors.set(project.id, project.color || PALETTE[i % PALETTE.length]));
		return colors;
	});

	/** The access the people were read with: read again (with or without rates) when the permissions arrive or change. */
	private peopleReadFor: string | null = null;

	constructor() {
		effect(() => {
			const access = this.access();
			const key = `${access.team}|${access.money}`;
			untracked(() => {
				if (!this.scope() || this.peopleReadFor === null || this.peopleReadFor === key) return;
				void this.loadPeople();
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
				const organization = this.store.selectedOrganization as { name?: string; currency?: string } | null;
				this.organizationName.set(organization?.name ?? '');
				this.currency.set(organization?.currency ?? null);
				this.selectedId.set(null);
				void this.loadAll();
			});
	}

	// ------------------------------------------------------------ reading

	private base(): { organizationId: string; tenantId?: string } {
		const scope = this.scope()!;
		return { organizationId: scope.organizationId, ...(scope.tenantId ? { tenantId: scope.tenantId } : {}) };
	}

	private where(): HttpParams {
		const base = this.base();
		let params = new HttpParams().set('where[organizationId]', base.organizationId);
		if (base.tenantId) params = params.set('where[tenantId]', base.tenantId);
		return params;
	}

	/** Everything: the projects first (their start dates decide how far back the hours are read), then the rest. */
	protected async loadAll(): Promise<void> {
		if (!this.scope()) return;
		const read = ++this.read;
		this.loading.set(true);
		this.failed.set(false);
		this.now.set(new Date());
		try {
			let params = this.where();
			for (const relation of PROJECT_RELATIONS) params = params.append('relations[]', relation);
			const answer = await firstValueFrom(
				this.http.get<IPagination<PortfolioProjectInput> | PortfolioProjectInput[]>(
					`${API_PREFIX}/organization-projects`,
					{ params }
				)
			);
			const projects = Array.isArray(answer) ? answer : (answer?.items ?? []);
			if (read !== this.read) return;
			this.projectsRaw.set(projects);
			const since = hoursFrom(projects, this.now());
			this.hoursSince.set(since);
			await Promise.all([
				this.loadTasks(read),
				this.loadStatuses(),
				this.loadSprints(),
				this.loadPeople(),
				this.loadEntries(read, since)
			]);
		} catch {
			if (read === this.read) this.failed.set(true);
		} finally {
			if (read === this.read) this.loading.set(false);
		}
	}

	/** The organization's tasks that are not archived, page after page (no relations: the counts need ids only). */
	private async loadTasks(read: number): Promise<void> {
		const list: PortfolioTaskInput[] = [];
		let cut = false;
		try {
			for (let page = 1; page <= TASK_PAGES_MAX; page++) {
				// The tasks' pagination counts its pages from 1 (`skip` is the page, not a row offset).
				const params = this.where()
					.set('where[isArchived]', 'false')
					.set('take', TASK_PAGE)
					.set('skip', page);
				const answer = await firstValueFrom(
					this.http.get<IPagination<PortfolioTaskInput>>(`${API_PREFIX}/tasks/pagination`, { params })
				);
				const items = answer?.items ?? [];
				list.push(...items);
				if (!items.length || list.length >= (answer?.total ?? 0)) break;
				if (page === TASK_PAGES_MAX) cut = true;
			}
		} catch {
			// The counts stay at what was read.
		}
		if (read !== this.read) return;
		this.tasks.set(list);
		this.tasksCut.set(cut);
	}

	private async loadStatuses(): Promise<void> {
		try {
			const base = this.base();
			let params = new HttpParams().set('organizationId', base.organizationId);
			if (base.tenantId) params = params.set('tenantId', base.tenantId);
			const answer = await firstValueFrom(
				this.http.get<IPagination<PortfolioStatusInput> | PortfolioStatusInput[]>(`${API_PREFIX}/task-statuses`, {
					params
				})
			);
			this.statuses.set(Array.isArray(answer) ? answer : (answer?.items ?? []));
		} catch {
			this.statuses.set([]);
		}
	}

	private async loadSprints(): Promise<void> {
		try {
			const params = new HttpParams().set('data', JSON.stringify({ findInput: this.base() }));
			const answer = await firstValueFrom(
				this.http.get<IPagination<IOrganizationSprint> | IOrganizationSprint[]>(`${API_PREFIX}/organization-sprint`, {
					params
				})
			);
			this.sprints.set(Array.isArray(answer) ? answer : (answer?.items ?? []));
		} catch {
			this.sprints.set([]);
		}
	}

	/** The organization's people (names; with their rates only for a reader who may see money), as Ewidencja czasu. */
	private async loadPeople(): Promise<void> {
		const access = this.access();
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
				);
		try {
			if (access.money) {
				const answer = await firstValueFrom(
					this.http.get<IPagination<Raw>>(`${API_PREFIX}/employee`, {
						params: toParams({ where: { ...this.base() }, relations: ['user'] })
					})
				);
				this.people.set(map(answer?.items ?? []));
				return;
			}
			const answer = await firstValueFrom(
				this.http.get<IPagination<Raw>>(`${API_PREFIX}/employee/members`, {
					params: new HttpParams({ fromObject: this.base() as Record<string, string> })
				})
			);
			this.people.set(map(answer?.items ?? []));
		} catch {
			this.people.set([]);
		}
	}

	/** The time logs since `since` (every person the reader may see; the API answers only the reader's own otherwise). */
	private async loadEntries(read: number, since: string): Promise<void> {
		try {
			const request = {
				...this.base(),
				...apiRange({ from: since, to: dayKey(this.now()) })
			} as unknown as IGetTimeLogInput;
			const logs = await this.timesheets.getTimeLogs(request);
			if (read === this.read) this.entries.set(entriesOfLogs((logs ?? []) as unknown as LedgerTimeLog[], new Date()));
		} catch {
			if (read === this.read) this.entries.set([]);
		}
	}

	// ------------------------------------------------------------ actions

	protected pickView(view: PortfolioView): void {
		this.view.set(view);
		try {
			localStorage.setItem(VIEW_KEY, view);
		} catch {
			// Not kept then.
		}
	}

	private storedView(): PortfolioView {
		try {
			const stored = localStorage.getItem(VIEW_KEY) as PortfolioView | null;
			return stored && VIEWS.includes(stored) ? stored : 'cards';
		} catch {
			return 'cards';
		}
	}

	protected pick(which: 'kind' | 'client' | 'person' | 'state', value: string): void {
		const picked = value && value !== this.ALL ? value : null;
		if (which === 'kind') this.kind.set(picked as ProjectKind | null);
		if (which === 'client') this.clientId.set(picked);
		if (which === 'person') this.personId.set(picked);
		if (which === 'state') this.state.set(picked as PortfolioState | null);
	}

	protected clearFilters(): void {
		this.term.set('');
		this.kind.set(null);
		this.clientId.set(null);
		this.personId.set(null);
		this.state.set(null);
	}

	protected sortBy(key: PortfolioSortKey): void {
		const current = this.sort();
		this.sort.set(current.key === key ? { key, direction: current.direction === 1 ? -1 : 1 } : { key, direction: 1 });
	}

	protected open(project: PortfolioProject): void {
		this.selectedId.set(project.id);
	}

	protected close(): void {
		this.selectedId.set(null);
	}

	@HostListener('document:keydown.escape')
	protected onEscape(): void {
		if (this.selectedId()) this.close();
	}

	/** Planowane zadania (or the Gantt) opened on one project. */
	protected openIn(where: 'plan' | 'gantt', project: PortfolioProject): void {
		void this.router.navigate([where === 'plan' ? TASK_PLAN_LINK : TASK_GANTT_LINK], {
			queryParams: { project: project.id }
		});
	}

	protected openStock(): void {
		void this.router.navigate([PROJECTS_STOCK_LINK]);
	}

	protected refresh(): void {
		void this.loadAll();
	}

	// ------------------------------------------------------------ helpers for the template

	protected colorOf(id: string): string {
		return this.colors().get(id) ?? PALETTE[0];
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

	protected money(value: number | null | undefined, currency?: string | null): string {
		return formatMoney(value ?? 0, currency ?? this.currency());
	}

	/** A day key as the office writes it: 17.12.2026. */
	protected date(key: string | null): string {
		if (!key) return '—';
		const d = fromDayKey(key);
		return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
	}

	/** „za 11 dni”, „dziś”, „16 dni po terminie”. */
	protected left(days: number | null): string {
		if (days === null) return '';
		if (days === 0) return this.translate.instant('TASK_VIEWS.PROJECTS.TODAY');
		if (days > 0) return this.translate.instant(days === 1 ? 'TASK_VIEWS.PROJECTS.IN_DAY' : 'TASK_VIEWS.PROJECTS.IN_DAYS', { days });
		return this.translate.instant(days === -1 ? 'TASK_VIEWS.PROJECTS.LATE_DAY' : 'TASK_VIEWS.PROJECTS.LATE_DAYS', {
			days: -days
		});
	}

	/** A soon end (under two weeks) or a past one. */
	protected urgent(project: PortfolioProject): boolean {
		return project.daysLeft !== null && project.daysLeft < 14;
	}

	/** The share of an hour budget used (%), or null without one. */
	protected budgetUse(project: PortfolioProject): number | null {
		return project.hourBudget ? Math.round((project.minutes / 60 / project.hourBudget) * 100) : null;
	}

	protected monthName(month: number): string {
		return (this.translate.instant('TASK_VIEWS.LEDGER.MONTHS') as string).split(',')[month]?.slice(0, 3) ?? '';
	}

	protected stateTone(project: PortfolioProject): string {
		if (project.closed) return 'basic';
		if (project.overdue) return 'danger';
		if (project.state === 'in-progress') return 'primary';
		return 'success';
	}
}
