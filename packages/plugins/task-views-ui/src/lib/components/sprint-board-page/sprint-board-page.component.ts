import { formatDate } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	ElementRef,
	inject,
	LOCALE_ID,
	OnInit,
	signal,
	viewChild
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
	NbButtonModule,
	NbCardModule,
	NbContextMenuModule,
	NbDialogService,
	NbIconModule,
	NbMenuItem,
	NbMenuService,
	NbSelectModule,
	NbSpinnerModule,
	NbTooltipModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { combineLatest, firstValueFrom, Observable, of } from 'rxjs';
import { distinctUntilChanged, filter, map, switchMap } from 'rxjs/operators';
import {
	ID,
	IOrganizationSprint,
	IOrganizationSprintCompleteResult,
	IOrganizationSprintSummary,
	IPagination,
	ITask,
	PermissionsEnum
} from '@gauzy/contracts';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { TASK_PAGE_LINK, TASK_SELECTION_LIMIT, TASK_VIEWS_RELATIONS } from '../../task-views-ui.constants';
import { BoardMove } from '../../models/board';
import { bulkRequest, statusChanges, summarizeOutcome } from '../../models/bulk-undo';
import {
	currentSprint,
	datedSprints,
	SPRINT_COLUMN_STATUS,
	SprintColumn,
	sprintColumnOf
} from '../../models/current-sprint';
import { TaskViewsApiService, TaskViewsScope } from '../../services/task-views-api.service';
import { TaskViewsAvailabilityService } from '../../services/task-views-availability.service';
import { EMPTY_OPTIONS, TaskViewsOptionsService } from '../../services/task-views-options.service';
import { BoardComponent } from '../board/board.component';
import { browserStorage } from '../../models/last-view';
import { readSprintBoardHidden, SprintBoardColumnsScope, writeSprintBoardHidden } from '../../models/sprint-board-columns';
import {
	ALL_SPRINTS,
	boardColumnOf,
	boardColumns,
	EVERYONE,
	initialFilters,
	KnownPerson,
	PERSON_TASKS_MAX,
	personOptions,
	TaskBoardMode,
	tasksOfPerson,
	taskSource
} from '../../models/task-board-filters';
import { personName } from '../../services/task-views-options.service';
import { NO_PROJECT, pickedProjects, projectsOfTasks, tasksOfProjects } from '../../models/sprint-board-projects';
import {
	canEditPlan,
	estimateHoursByPerson,
	formatHours,
	hoursOf,
	PlannedHours,
	plannedHoursOf,
	planNextSprint,
	planTotals,
	SprintPlan,
	sprintToClose
} from '../../models/sprint-plan';
import { SprintDialogComponent, SprintDialogResult, SprintPlanPerson } from '../sprint-dialog/sprint-dialog.component';
import { ConfirmDialogComponent } from '../confirm-dialog/confirm-dialog.component';
import { SprintAddTasksDialogComponent } from '../sprint-add-tasks/sprint-add-tasks-dialog.component';

/** [GARD] The tag of the sprint's ⋯ menu, so its clicks are told from other menus'. */
const SPRINT_MENU_TAG = 'task-views-sprint-menu';
const DAY_MS = 24 * 60 * 60 * 1000;

/** A page of the sprint's tasks (the platform's maximum for the tasks' pagination). */
const SPRINT_PAGE = 100;

/**
 * Tasks → Sprint: the board of the sprint running today, its tasks in the columns of the organization's statuses.
 * The sprint is found from its dates (its status is set by hand), and another sprint can be picked above the board.
 * A card dragged to another column sets the task's status; the title of a card opens the task.
 *
 * [GARD] A sprint belongs to the organization: the board shows its tasks of every project, each card naming the
 * task's project, and the project filter beside the sprint keeps the board to one project or to several.
 *
 * [GARD] The same page is Tasks → Moje zadania (route data `boardMode: 'mine'`): the same board and filters, opened on
 * the reader's tasks of the current sprint, with "every sprint" among the sprints and no "Nie przypisane" column; the
 * sprint's own actions (new sprint, edit, add tasks, figures) stay on Sprint.
 */
@Component({
	selector: 'ngx-task-views-sprint-board-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbContextMenuModule,
		NbIconModule,
		NbSelectModule,
		NbSpinnerModule,
		NbTooltipModule,
		TranslatePipe,
		BoardComponent
	],
	templateUrl: './sprint-board-page.component.html',
	styleUrl: './sprint-board-page.component.scss',
	host: { '(window:resize)': 'fit()' }
})
export class SprintBoardPageComponent implements OnInit {
	private readonly http = inject(HttpClient);
	private readonly api = inject(TaskViewsApiService);
	private readonly optionsService = inject(TaskViewsOptionsService);
	private readonly availability = inject(TaskViewsAvailabilityService);
	private readonly store = inject(Store);
	private readonly router = inject(Router);
	private readonly toastr = inject(ToastrService);
	private readonly locale = inject(LOCALE_ID);
	private readonly destroyRef = inject(DestroyRef);
	private readonly translate = inject(TranslateService);
	private readonly host = inject(ElementRef<HTMLElement>);
	private readonly dialogs = inject(NbDialogService);
	private readonly menus = inject(NbMenuService);
	private readonly route = inject(ActivatedRoute);

	/** [GARD] Sprint (the sprint's tasks of everyone) or Moje zadania (one person's tasks), from the route. */
	protected readonly mode: TaskBoardMode = this.route.snapshot?.data?.['boardMode'] === 'mine' ? 'mine' : 'sprint';
	protected readonly allSprintsValue = ALL_SPRINTS;
	protected readonly everyoneValue = EVERYONE;
	/** [GARD] The signed-in person's employee (null for a user who is no employee). */
	protected readonly meId = signal<string | null>(null);
	/** [GARD] No sprint filter: every task of the person picked (Moje zadania only). */
	protected readonly allSprints = signal(false);
	/** [GARD] The person's tasks were more than the board reads at once. */
	protected readonly truncated = signal<number | null>(null);
	/** [GARD] The organization's people the reader may list (for the person filter). */
	private readonly members = signal<KnownPerson[]>([]);
	/** The language, so the names of the columns follow a change of it. */
	private readonly language = this.translate.currentLang;

	protected readonly scope = signal<TaskViewsScope | null>(null);
	/** The columns the person hides on this tab, kept in the browser (the tab has no saved view). */
	protected readonly hiddenColumns = signal<string[]>([]);
	private columnsScope: SprintBoardColumnsScope = {};
	/** [GARD] The signed-in user: the planned hours are the sprint creator's to change. */
	protected readonly userId = signal<string | null>(null);
	protected readonly sprints = signal<IOrganizationSprint[]>([]);
	protected readonly sprintId = signal<ID | null>(null);
	/** [GARD] Whether the organization's sprints were read once: the sprint select is drawn only then. */
	protected readonly sprintsRead = signal(false);
	/** [GARD] The board, whose Columns menu the header's Columns button opens. */
	protected readonly board = viewChild(BoardComponent);
	protected readonly tasks = signal<ITask[]>([]);
	protected readonly loading = signal(false);
	protected readonly failed = signal(false);
	protected readonly busy = signal(false);
	private readonly options = signal(EMPTY_OPTIONS);
	/** [GARD] The shown sprint's tasks and hours, for the head; null while read or when it could not be. */
	protected readonly summary = signal<IOrganizationSprintSummary | null>(null);
	protected readonly menuTag = SPRINT_MENU_TAG;
	/** The read the board waits for: an older one that answers late is dropped. */
	private read = 0;

	private readonly rolePermissions = toSignal(
		(this.store.userRolePermissions$ as Observable<unknown> | undefined) ?? of(null),
		{ initialValue: null }
	);
	protected readonly canEdit = computed(() => {
		this.rolePermissions();
		try {
			return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT);
		} catch {
			return false;
		}
	});

	/** [GARD] Who starts, edits and deletes sprints: the organization's editors and the sprint editors. */
	protected readonly canManage = computed(() => {
		this.rolePermissions();
		try {
			return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_SPRINT_EDIT);
		} catch {
			return false;
		}
	});
	/** [GARD] The open sprint a new one completes first: one sprint runs at a time. */
	protected readonly toClose = computed(() => sprintToClose(this.sprints()));
	/** [GARD] The sprint's ⋯ menu. */
	protected readonly menuItems = computed<NbMenuItem[]>(() => {
		this.language();
		return [
			{ title: this.translate.instant('TASK_VIEWS.SPRINT.EDIT'), data: 'edit', icon: 'edit-outline' },
			{ title: this.translate.instant('TASK_VIEWS.SPRINT.DELETE'), data: 'delete', icon: 'trash-2-outline' }
		];
	});
	/** [GARD] The head's figures: the sprint's hours, and how many of its tasks fall to each person on it. */
	protected readonly hours = computed(() => {
		const summary = this.summary();
		return summary ? { planned: hoursOf(summary.estimateSeconds), worked: hoursOf(summary.workedSeconds) } : null;
	});
	/** [GARD] Whether the user may change the shown sprint's planned hours (its creator; see `canEditPlan`). */
	protected readonly canEditPlan = computed(() => canEditPlan(this.sprint(), this.userId(), this.canManage()));
	/**
	 * [GARD] The head's "Planned" fact: with a person picked, their planned hours against the hours they worked in the
	 * sprint and the hours of their tasks in it; with everyone, the plan's total and how many people it covers.
	 */
	protected readonly planFact = computed(() => {
		this.language();
		const plan = this.sprint()?.plannedHours ?? null;
		const employee = this.employeeId();
		if (employee) {
			const planned = plannedHoursOf(plan, employee);
			const seconds = this.summary()?.workedSecondsByEmployee?.[employee];
			const worked = (seconds ?? 0) / 3600;
			const inTasks = estimateHoursByPerson(this.tasks()).get(employee) ?? 0;
			const over = inTasks > planned + 0.05;
			const name = this.people().find((person) => person.id === employee)?.name ?? '';
			return {
				label: this.translate.instant('TASK_VIEWS.SPRINT.PLANNED_FOR', { name }),
				value: planned
					? this.translate.instant('TASK_VIEWS.SPRINT.PLANNED_VALUE', {
							planned: formatHours(planned),
							worked: seconds === undefined && !this.summary() ? '…' : formatHours(worked)
						})
					: this.translate.instant('TASK_VIEWS.SPRINT.PLANNED_NONE'),
				percent: planned ? Math.min(100, Math.round((worked / planned) * 100)) : null,
				overWorked: !!planned && worked > planned,
				note: planned
					? this.translate.instant(over ? 'TASK_VIEWS.SPRINT.PLANNED_OVER' : 'TASK_VIEWS.SPRINT.PLANNED_FREE', {
							inTasks: formatHours(inTasks),
							free: formatHours(planned - inTasks)
						})
					: this.translate.instant('TASK_VIEWS.SPRINT.PLANNED_IN_TASKS', { inTasks: formatHours(inTasks) }),
				over: !!planned && over
			};
		}
		const totals = planTotals(plan);
		return {
			label: this.translate.instant('TASK_VIEWS.SPRINT.PLANNED'),
			value: totals.people
				? this.translate.instant('TASK_VIEWS.SPRINT.PLANNED_TOTAL', {
						hours: formatHours(totals.hours),
						count: totals.people
					})
				: '—',
			percent: null,
			overWorked: false,
			note: this.translate.instant(totals.people ? 'TASK_VIEWS.SPRINT.PLANNED_PICK' : 'TASK_VIEWS.SPRINT.PLANNED_EMPTY'),
			over: false
		};
	});
	protected readonly perPerson = computed(() => {
		const people = this.busyPeople();
		if (!people.length) return null;
		const total = people.reduce((sum, person) => sum + (person.count ?? 0), 0);
		return String(Math.round((total / people.length) * 10) / 10).replace('.', ',');
	});

	/** The organization's statuses, named in the reader's language where the board knows the status. */
	protected readonly statuses = computed(() => {
		this.language();
		return this.options().status.map((status) => {
			const key = `TASK_VIEWS.SPRINT.STATUS.${status.value}`;
			const named = status.value ? this.translate.instant(key) : key;
			return named && named !== key ? { ...status, label: named } : status;
		});
	});
	protected readonly sprint = computed(() =>
		this.allSprints() ? null : (this.sprints().find((s) => s.id === this.sprintId()) ?? null)
	);
	/** [GARD] Where the tasks are read from, for the filters set. */
	protected readonly source = computed(() => taskSource(this.sprintId(), this.allSprints(), this.employeeId()));
	protected readonly isCurrent = computed(() => {
		const sprint = this.sprint();
		return !!sprint && sprint.id === currentSprint(this.sprints())?.id;
	});
	/** The employee picked beside the sprint (null: everyone). Kept when another sprint is picked. */
	protected readonly employeeId = signal<string | null>(null);
	/** [GARD] The projects picked beside the sprint (none: every project, the default). Kept when another sprint is picked. */
	protected readonly projectIds = signal<string[]>([]);
	protected readonly noProject = NO_PROJECT;
	/** [GARD] The projects with a task in the sprint, by name, with how many tasks each has in it. */
	protected readonly projects = computed(() => projectsOfTasks(this.tasks()));
	/** [GARD] The picked projects this sprint has tasks in: what the filter shows as picked, and filters by. */
	protected readonly shownProjectIds = computed(() => pickedProjects(this.projectIds(), this.projects()));
	/**
	 * [GARD] The people of the person filter: the reader first, then the organization's people and anyone on a task
	 * read, by name; with how many of the sprint's tasks are theirs when a sprint is read.
	 */
	protected readonly people = computed(() => {
		const known = [
			...this.options().assignees.map((person) => ({ id: String(person.id), label: person.label })),
			...this.members()
		];
		const source = this.source();
		const people = personOptions(known, this.tasks(), this.meId(), source.kind === 'sprint');
		if (source.kind !== 'person') return people;
		// [GARD] Every sprint: the tasks read are the picked person's alone, so theirs is the only count known.
		const own = this.truncated() ?? this.tasks().length;
		return people.map((person) => (person.id === source.employeeId ? { ...person, count: own } : person));
	});
	/**
	 * [GARD] The picked person as the select names them. nb-select reads an option's text only when it is picked, so a
	 * count that changes afterwards (another sprint, the tasks read again) is shown through `nb-select-label`.
	 */
	protected readonly pickedPersonLabel = computed(() => {
		const id = this.employeeId();
		const person = id ? this.people().find((candidate) => candidate.id === id) : null;
		if (!person) return this.translate.instant('TASK_VIEWS.SPRINT.EVERYONE');
		const name = this.personLabel(person);
		return person.count === null ? name : `${name} (${person.count})`;
	});
	/** [GARD] The people with a task in the sprint (the head's „per person” figure). */
	private readonly busyPeople = computed(() => this.people().filter((person) => (person.count ?? 0) > 0));
	/**
	 * The tasks the board shows: the sprint's, of the picked projects only when some are picked ([GARD]), and of the
	 * picked employee only when one is picked.
	 */
	protected readonly shownTasks = computed(() => {
		const employee = this.employeeId();
		const ofProjects = tasksOfProjects(this.tasks(), this.shownProjectIds());
		const mine = tasksOfPerson(ofProjects, employee);
		// The picked person first on each card of a shared task, so the card reads as theirs.
		const shown = employee
			? mine.map((task) => ({
					...task,
					members: [...(task.members ?? [])].sort(
						(a, b) => Number(String(b.id) === employee) - Number(String(a.id) === employee)
					)
				}))
			: mine;
		// In each column: personal tasks (one person) before shared ones, then the newest first.
		const shared = (task: ITask) => ((task.members ?? []).length > 1 ? 1 : 0);
		const created = (task: ITask) => new Date(task.createdAt ?? 0).getTime() || 0;
		return [...shown].sort((a, b) => shared(a) - shared(b) || created(b) - created(a));
	});
	/** The board's own columns (the office's workflow), named in the reader's language. */
	protected readonly columns = computed(() => {
		this.language();
		return boardColumns(this.mode).map((key, order) => ({
			id: key as ID,
			label: this.translate.instant(`TASK_VIEWS.SPRINT.COLUMN.${key}`),
			value: key,
			order,
			color: null
		}));
	});
	/** [GARD] The marker of the cards for AI review: which tasks Claude, the Scrum Master, can take. */
	protected readonly aiMarker = computed(() => {
		this.language();
		return {
			column: 'ai-review',
			label: this.translate.instant('TASK_VIEWS.MY.AI_MARK'),
			title: this.translate.instant('TASK_VIEWS.MY.AI_MARK_TITLE')
		};
	});
	/** Each task under its column: the board files it by the column's key, in place of its status. */
	protected readonly boardTasks = computed(() => {
		const statuses = this.options().status;
		return this.shownTasks().map(
			(task) => {
				const column = boardColumnOf(sprintColumnOf(task, statuses), this.mode);
				return { ...task, taskStatusId: column, taskStatus: undefined, status: column } as unknown as ITask;
			}
		);
	});

	/** [GARD] The projects picked beside the sprint (an empty pick shows every project). */
	protected pickProjects(ids: string[] | null): void {
		this.projectIds.set((ids ?? []).filter(Boolean).map(String));
	}

	/** Another person picked beside the sprint (`EVERYONE` for everyone); with no sprint filter, their tasks are read. */
	protected pickEmployee(id: string | null): void {
		this.employeeId.set(id && id !== EVERYONE ? id : null);
		if (this.allSprints()) void this.loadTasks();
	}

	/** [GARD] A person as the filter names them: the reader as „Ja”. */
	protected personLabel(person: { name: string; me: boolean }): string {
		const me = this.translate.instant('TASK_VIEWS.MY.ME');
		return person.me ? (person.name ? `${me} (${person.name})` : me) : person.name;
	}
	protected readonly dates = computed(() => {
		const sprint = this.sprint();
		if (!sprint?.startDate || !sprint?.endDate) return '';
		// Numbers only: the same in every language (7.12 – 11.12.2026).
		return `${formatDate(sprint.startDate, 'd.MM', this.locale)} – ${formatDate(sprint.endDate, 'd.MM.y', this.locale)}`;
	});

	ngOnInit(): void {
		const scope$ = combineLatest([this.availability.available$, this.availability.scope$]).pipe(
			filter(([available, scope]) => available && !!scope),
			map(([, scope]) => scope!),
			distinctUntilChanged((a, b) => a.organizationId === b.organizationId && a.userId === b.userId),
			takeUntilDestroyed(this.destroyRef)
		);
		scope$.subscribe((scope) => {
			this.scope.set({ organizationId: scope.organizationId, ...(scope.tenantId ? { tenantId: scope.tenantId } : {}) });
			this.columnsScope = { userId: scope.userId, organizationId: scope.organizationId, board: this.mode };
			this.userId.set(scope.userId ? String(scope.userId) : null);
			const me = this.myEmployeeId();
			this.meId.set(me);
			const filters = initialFilters(
				this.mode,
				(this.route.snapshot?.queryParams ?? {}) as Record<string, string>,
				me
			);
			this.employeeId.set(filters.employeeId);
			this.allSprints.set(filters.allSprints);
			this.projectIds.set(filters.projectIds);
			void this.loadMembers();
			this.hiddenColumns.set(readSprintBoardHidden(browserStorage(), this.columnsScope));
			void this.loadSprints(filters.sprintId as ID | null);
		});
		scope$
			.pipe(switchMap((scope) => this.optionsService.options(scope)))
			.subscribe((options) => this.options.set(options));
		this.menus
			.onItemClick()
			.pipe(
				filter(({ tag }) => tag === SPRINT_MENU_TAG),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe(({ item }) => (item.data === 'edit' ? void this.editSprint() : void this.deleteSprint()));
	}

	/** [GARD] The signed-in user's employee, as the store has the user. */
	private myEmployeeId(): string | null {
		try {
			const user = this.store.user as { employee?: { id?: string } | null; employeeId?: string | null } | null;
			const id = user?.employee?.id ?? user?.employeeId ?? null;
			return id ? String(id) : null;
		} catch {
			return null;
		}
	}

	/**
	 * [GARD] The organization's people for the person filter, by the list every employee may read (an organization
	 * viewer gets everyone, an employee the people of their teams and projects); without it, the filter offers the
	 * people of the tasks read.
	 */
	private async loadMembers(): Promise<void> {
		const scope = this.scope();
		if (!scope) return;
		try {
			let params = new HttpParams().set('organizationId', scope.organizationId);
			if (scope.tenantId) params = params.set('tenantId', scope.tenantId);
			const answer = await firstValueFrom(
				this.http.get<IPagination<Parameters<typeof personName>[0]>>(`${API_PREFIX}/employee/members`, { params })
			);
			this.members.set(
				(answer?.items ?? [])
					.filter((person) => !!person.id)
					.map((person) => ({ id: String(person.id), label: personName(person) || String(person.id) }))
			);
		} catch {
			this.members.set([]);
		}
	}

	/** Hides the columns given, at once, and keeps them for the next visit. */
	protected setHiddenColumns(ids: string[]): void {
		this.hiddenColumns.set(ids);
		writeSprintBoardHidden(browserStorage(), this.columnsScope, ids);
	}

	/** The organization's sprints with dates, and the board of the one running today. */
	protected async loadSprints(pickId?: ID | null): Promise<void> {
		const scope = this.scope();
		if (!scope) return;
		this.loading.set(true);
		this.failed.set(false);
		try {
			const params = new HttpParams().set('data', JSON.stringify({ findInput: scope }));
			const answer = await firstValueFrom(
				this.http.get<IPagination<IOrganizationSprint> | IOrganizationSprint[]>(
					`${API_PREFIX}/organization-sprint`,
					{ params }
				)
			);
			const sprints = datedSprints(Array.isArray(answer) ? answer : (answer?.items ?? []));
			this.sprints.set(sprints);
			this.sprintsRead.set(true);
			const picked = pickId && sprints.some((sprint) => sprint.id === pickId) ? pickId : null;
			this.sprintId.set(picked ?? (currentSprint(sprints)?.id as ID) ?? null);
			await this.loadTasks();
		} catch {
			this.failed.set(true);
			this.loading.set(false);
		}
	}

	/** Another sprint picked above the board ([GARD] or, on Moje zadania, every sprint). */
	protected pick(id: ID | string): void {
		if (id === ALL_SPRINTS) {
			if (this.mode !== 'mine') return;
			this.allSprints.set(true);
		} else {
			this.allSprints.set(false);
			this.sprintId.set(id as ID);
		}
		void this.loadTasks();
	}

	/** Back to the sprint running today. */
	protected today(): void {
		const sprint = currentSprint(this.sprints());
		if (sprint) this.pick(sprint.id as ID);
		else if (this.allSprints()) {
			this.allSprints.set(false);
			void this.loadTasks();
		}
	}

	/**
	 * Every task of the sprint, page after page; [GARD] with no sprint filter, every task of the person picked (at
	 * most {@link PERSON_TASKS_MAX}).
	 */
	protected async loadTasks(): Promise<void> {
		const scope = this.scope();
		const source = this.source();
		const read = ++this.read;
		this.truncated.set(null);
		if (!scope || source.kind === 'none') {
			this.tasks.set([]);
			this.summary.set(null);
			this.loading.set(false);
			return;
		}
		this.loading.set(true);
		this.failed.set(false);
		try {
			const tasks: ITask[] = [];
			let total = 0;
			// The tasks' pagination counts its pages from 1 (`skip` is the page, not a row offset).
			for (let page = 1; ; page++) {
				let params = new HttpParams()
					.set('where[organizationId]', scope.organizationId)
					.set('take', SPRINT_PAGE)
					.set('skip', page);
				params =
					source.kind === 'sprint'
						? params.set('where[organizationSprintId]', source.sprintId)
						: params.append('filters[members][]', source.employeeId);
				if (scope.tenantId) params = params.set('where[tenantId]', scope.tenantId);
				for (const relation of TASK_VIEWS_RELATIONS) params = params.append('relations[]', relation);
				const answer = await firstValueFrom(
					this.http.get<IPagination<ITask>>(`${API_PREFIX}/tasks/pagination`, { params })
				);
				const items = answer?.items ?? [];
				tasks.push(...items);
				total = answer?.total ?? 0;
				if (!items.length || tasks.length >= total) break;
				if (source.kind === 'person' && tasks.length >= PERSON_TASKS_MAX) break;
			}
			if (read === this.read) {
				this.tasks.set(tasks);
				if (source.kind === 'person' && total > tasks.length) this.truncated.set(total);
				this.fitSoon();
				if (source.kind === 'sprint' && this.mode === 'sprint') void this.loadSummary(source.sprintId as ID, read);
			}
		} catch {
			if (read === this.read) this.failed.set(true);
		} finally {
			if (read === this.read) this.loading.set(false);
		}
	}

	/** [GARD] A sprint's tasks and hours, from the API. */
	private async readSummary(sprintId: ID): Promise<IOrganizationSprintSummary> {
		const scope = this.scope()!;
		const params = new HttpParams().set('organizationId', scope.organizationId);
		return await firstValueFrom(
			this.http.get<IOrganizationSprintSummary>(`${API_PREFIX}/organization-sprint/${sprintId}/summary`, { params })
		);
	}

	/** [GARD] The head's figures for the sprint shown, unless another read has taken over. */
	private async loadSummary(sprintId: ID, read: number): Promise<void> {
		this.summary.set(null);
		try {
			const summary = await this.readSummary(sprintId);
			if (read === this.read) this.summary.set(summary);
		} catch {
			// The head shows the board's own counts without the hours.
		}
	}

	/** [GARD] The sprint's values as the API takes them. */
	private sprintBody(plan: SprintPlan & { plannedHours?: PlannedHours | null }) {
		return {
			...(plan.plannedHours !== undefined ? { plannedHours: plan.plannedHours } : {}),
			name: plan.name,
			goal: plan.goal || null,
			startDate: plan.startDate.toISOString(),
			endDate: plan.endDate.toISOString(),
			length: Math.max(1, Math.round((plan.endDate.getTime() - plan.startDate.getTime()) / DAY_MS))
		};
	}

	/**
	 * [GARD] A new sprint, for the whole organization: it has no project. One runs at a time: the open sprint is
	 * completed first, its unfinished tasks of every project going on to the new one (the API does both in one go).
	 * With no sprint at all (the first one), it is simply started.
	 */
	protected async newSprint(): Promise<void> {
		const scope = this.scope();
		if (!scope || this.busy() || !this.canManage()) return;
		const closing = this.toClose();
		const previous = closing ?? this.sprints()[this.sprints().length - 1] ?? null;
		this.busy.set(true);
		const summary = closing ? await this.readSummary(closing.id as ID).catch(() => null) : null;
		this.busy.set(false);
		// [GARD] The plan starts from the closing sprint's, against the tasks that go on to the new one (known when the
		// board shows the closing sprint, as it does unless another one was picked).
		const carried =
			closing && String(closing.id) === String(this.sprintId())
				? this.tasks().filter((task) => sprintColumnOf(task, this.options().status) !== 'completed')
				: [];
		const result: SprintDialogResult = await firstValueFrom(
			this.dialogs.open(SprintDialogComponent, {
				context: {
					mode: 'new',
					initial: planNextSprint(previous),
					closingName: closing?.name ?? null,
					summary,
					people: this.planPeople(carried, closing?.plannedHours ?? null),
					plan: closing?.plannedHours ?? null
				}
			}).onClose
		);
		if (!result) return;
		this.busy.set(true);
		try {
			let newId: ID | null = null;
			if (closing) {
				const answer = await firstValueFrom(
					this.http.post<IOrganizationSprintCompleteResult>(
						`${API_PREFIX}/organization-sprint/${closing.id}/complete`,
						{
							...scope,
							moveTo: 'next',
							next: {
								name: result.name,
								goal: result.goal || null,
								startDate: result.startDate.toISOString(),
								endDate: result.endDate.toISOString(),
								plannedHours: result.plannedHours ?? null
							}
						}
					)
				);
				newId = (answer?.toSprint?.id as ID) ?? null;
			} else {
				const created = await firstValueFrom(
					this.http.post<IOrganizationSprint>(`${API_PREFIX}/organization-sprint`, {
						...scope,
						...this.sprintBody(result),
						status: 'active'
					})
				);
				newId = (created?.id as ID) ?? null;
			}
			this.toastr.success('TASK_VIEWS.SPRINT.STARTED', { name: result.name });
			this.api.notify('tasks');
			await this.loadSprints(newId);
		} catch (error) {
			this.toastr.danger(this.serverMessage(error) ?? 'TASK_VIEWS.SPRINT.SAVE_FAILED');
		} finally {
			this.busy.set(false);
		}
	}

	/**
	 * [GARD] „Dodaj istniejące zadania”: tasks of any project of the organization, picked in a dialog, are moved into
	 * the sprint shown (out of the sprint they were in, if any), in one bulk request.
	 */
	protected async addExisting(): Promise<void> {
		const scope = this.scope();
		const sprint = this.sprint();
		if (!scope || !sprint || this.busy() || !this.canEdit()) return;
		const ids: ID[] | null = await firstValueFrom(
			this.dialogs.open(SprintAddTasksDialogComponent, {
				context: { scope, sprintId: sprint.id as ID, sprintName: sprint.name ?? '' }
			}).onClose
		);
		if (!ids?.length) return;
		const built = bulkRequest(ids, { organizationSprintId: sprint.id as ID }, scope, TASK_SELECTION_LIMIT);
		if ('refusal' in built) {
			this.toastr.warning('TASK_VIEWS.SPRINT.ADD_FAILED');
			return;
		}
		this.busy.set(true);
		try {
			const outcome = await firstValueFrom(this.api.bulkUpdate(built.request));
			const summary = summarizeOutcome(outcome);
			if (summary.applied) this.toastr.success('TASK_VIEWS.SPRINT.ADDED', { count: summary.applied, name: sprint.name });
			if (summary.refused) this.toastr.warning('TASK_VIEWS.SPRINT.ADD_REFUSED', { count: summary.refused });
			this.api.notify('tasks');
			await this.loadTasks();
		} catch {
			this.toastr.danger('TASK_VIEWS.SPRINT.ADD_FAILED');
		} finally {
			this.busy.set(false);
		}
	}

	/** [GARD] The name, days and goal of the sprint shown. */
	protected async editSprint(): Promise<void> {
		const scope = this.scope();
		const sprint = this.sprint();
		if (!scope || !sprint || this.busy() || !this.canManage()) return;
		const result: SprintDialogResult = await firstValueFrom(
			this.dialogs.open(SprintDialogComponent, {
				context: {
					mode: 'edit',
					initial: {
						name: sprint.name,
						startDate: new Date(sprint.startDate!),
						endDate: new Date(sprint.endDate!),
						goal: sprint.goal ?? ''
					}
				}
			}).onClose
		);
		if (!result) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.http.put(`${API_PREFIX}/organization-sprint/${sprint.id}`, { ...scope, ...this.sprintBody(result) })
			);
			this.toastr.success('TASK_VIEWS.SPRINT.SAVED', { name: result.name });
			await this.loadSprints(sprint.id as ID);
		} catch (error) {
			this.toastr.danger(this.serverMessage(error) ?? 'TASK_VIEWS.SPRINT.SAVE_FAILED');
		} finally {
			this.busy.set(false);
		}
	}

	/**
	 * [GARD] The people the plan lists: the organization's employees, by name, with the hours of their tasks among
	 * those given. Someone planned before who is no longer listed (gone from the organization) keeps a row.
	 */
	private planPeople(tasks: readonly ITask[], plan: PlannedHours | null): SprintPlanPerson[] {
		const inTasks = estimateHoursByPerson(tasks);
		const names = new Map(this.options().assignees.map((person) => [String(person.id), person.label]));
		for (const person of this.people()) if (!names.has(person.id)) names.set(person.id, person.name);
		for (const id of Object.keys(plan ?? {})) if (!names.has(id)) names.set(id, this.memberName(id));
		return [...names.entries()]
			.map(([id, name]) => ({ id, name, inTasks: inTasks.get(id) ?? 0 }))
			.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
	}

	/** A person of the sprint's tasks by name, or their id when no task names them. */
	private memberName(id: string): string {
		const user = this.memberOf(id)?.user;
		return [user?.firstName ?? '', user?.lastName ?? ''].join(' ').trim() || id;
	}

	/** A member of the sprint's tasks by employee id. */
	private memberOf(id: string) {
		for (const task of this.tasks()) {
			const member = (task.members ?? []).find((m) => String(m.id) === id);
			if (member) return member;
		}
		return null;
	}

	/** [GARD] The planned hours of the sprint shown, changed by its creator. */
	protected async editPlan(): Promise<void> {
		const scope = this.scope();
		const sprint = this.sprint();
		if (!scope || !sprint || this.busy() || !this.canEditPlan()) return;
		const plan = sprint.plannedHours ?? null;
		const result: SprintDialogResult = await firstValueFrom(
			this.dialogs.open(SprintDialogComponent, {
				context: {
					mode: 'plan',
					initial: {
						name: sprint.name,
						startDate: new Date(sprint.startDate!),
						endDate: new Date(sprint.endDate!),
						goal: sprint.goal ?? ''
					},
					people: this.planPeople(this.tasks(), plan),
					plan
				}
			}).onClose
		);
		if (!result) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.http.put(`${API_PREFIX}/organization-sprint/${sprint.id}`, {
					...scope,
					plannedHours: result.plannedHours ?? null
				})
			);
			this.toastr.success('TASK_VIEWS.SPRINT.PLAN_SAVED', { name: sprint.name });
			await this.loadSprints(sprint.id as ID);
		} catch (error) {
			const status = (error as { status?: number })?.status;
			this.toastr.danger(status === 403 ? 'TASK_VIEWS.SPRINT.PLAN_FORBIDDEN' : 'TASK_VIEWS.SPRINT.SAVE_FAILED');
		} finally {
			this.busy.set(false);
		}
	}

	/** [GARD] Deletes the sprint shown; its tasks stay, out of any sprint (the database unlinks them). */
	protected async deleteSprint(): Promise<void> {
		const sprint = this.sprint();
		if (!sprint || this.busy() || !this.canManage()) return;
		const confirmed = await firstValueFrom(
			this.dialogs.open(ConfirmDialogComponent, {
				context: {
					messageKey: 'TASK_VIEWS.SPRINT.DELETE_CONFIRM',
					params: { name: sprint.name, count: this.tasks().length },
					confirmKey: 'TASK_VIEWS.SPRINT.DELETE'
				}
			}).onClose
		);
		if (!confirmed) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.http.delete(`${API_PREFIX}/organization-sprint/${sprint.id}`));
			this.toastr.success('TASK_VIEWS.SPRINT.DELETED', { name: sprint.name });
			this.api.notify('tasks');
			await this.loadSprints();
		} catch (error) {
			this.toastr.danger(this.serverMessage(error) ?? 'TASK_VIEWS.SPRINT.DELETE_FAILED');
		} finally {
			this.busy.set(false);
		}
	}

	/** The refusal the API gives when another sprint is still open, as a message of the page; else null. */
	private serverMessage(error: unknown): string | null {
		const message = (error as { error?: { message?: unknown } })?.error?.message;
		return typeof message === 'string' && message.includes('one sprint runs at a time')
			? 'TASK_VIEWS.SPRINT.ONE_AT_A_TIME'
			: null;
	}

	/**
	 * Makes the board as tall as the window leaves it, so the page itself does not scroll (only the columns do): the
	 * head above it takes one line or two, as the width lets the filters stand beside the title or below it.
	 */
	protected fit(): void {
		const board = this.host.nativeElement.querySelector('ngx-task-views-board .board') as HTMLElement | null;
		const page = this.host.nativeElement.closest('nb-layout-column') as HTMLElement | null;
		if (!board || !page) return;
		board.style.height = '';
		const over = page.scrollHeight - page.clientHeight;
		if (over > 0) board.style.height = `${Math.max(400, board.getBoundingClientRect().height - over - 2)}px`;
	}

	/** Fits the board once the browser has drawn what changed (the board appears, the head wraps). */
	private fitSoon(): void {
		setTimeout(() => this.fit(), 50);
		setTimeout(() => this.fit(), 600);
	}

	protected openTask(id: ID): void {
		void this.router.navigate([TASK_PAGE_LINK, id]);
	}

	/** A card dropped in another column: the task takes that status. When it does not, the board is read again. */
	protected async moveCard(move: BoardMove): Promise<void> {
		const scope = this.scope();
		// The card names its new column: the organization's status of that column is what the task takes.
		const column = String(move.changes.taskStatusId ?? '') as SprintColumn;
		const task = this.tasks().find((candidate) => String(candidate.id) === String(move.taskId));
		const from = task ? sprintColumnOf(task, this.options().status) : null;
		const status = this.options().status.find((record) => record.value === SPRINT_COLUMN_STATUS[column]);
		// Between the two open columns only the people on the task change, and that is done on the task itself.
		const changes = status && SPRINT_COLUMN_STATUS[column] !== (from && SPRINT_COLUMN_STATUS[from])
			? statusChanges({ id: status.id, value: status.value, name: status.value ?? status.label } as never)
			: null;
		const built =
			scope && changes && this.canEdit() && !this.busy()
				? bulkRequest([move.taskId], changes, scope, TASK_SELECTION_LIMIT)
				: null;
		if (!scope || !built || 'refusal' in built) {
			void this.loadTasks();
			return;
		}
		this.busy.set(true);
		try {
			const outcome = await firstValueFrom(this.api.bulkUpdate(built.request));
			const summary = summarizeOutcome(outcome);
			if (summary.refused) {
				this.toastr.warning('TASK_VIEWS.SPRINT.MOVE_REFUSED');
				void this.loadTasks();
			} else {
				this.api.notify('tasks');
				await this.loadTasks();
			}
		} catch {
			this.toastr.danger('TASK_VIEWS.SPRINT.MOVE_FAILED');
			void this.loadTasks();
		} finally {
			this.busy.set(false);
		}
	}
}
