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
	signal
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
	NbButtonModule,
	NbCardModule,
	NbDialogService,
	NbIconModule,
	NbInputModule,
	NbProgressBarModule,
	NbSelectModule,
	NbSpinnerModule,
	NbTooltipModule,
	NbUserModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { combineLatest, firstValueFrom, Observable, of } from 'rxjs';
import { distinctUntilChanged, filter, map, switchMap } from 'rxjs/operators';
import {
	ID,
	IOrganizationSprint,
	IPagination,
	ITask,
	ITaskBulkChanges,
	ITaskBulkUpdateInput,
	PermissionsEnum
} from '@gauzy/contracts';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import {
	BULK_UNDO_WINDOW_MS,
	TASK_PAGE_LINK,
	TASK_SELECTION_LIMIT,
	TASK_VIEWS_RELATIONS
} from '../../task-views-ui.constants';
import { BoardMove } from '../../models/board';
import { bulkRequest, summarizeOutcome, undoRequest } from '../../models/bulk-undo';
import { datedSprints } from '../../models/current-sprint';
import { planNextSprint, SprintPlan } from '../../models/sprint-plan';
import {
	BACKLOG_COLUMN,
	BACKLOG_PAGE,
	backlogNarrowed,
	canShowMore,
	canStartSprint,
	newSprintStatus,
	overlappingSprint,
	sprintToFollow,
	filterPlanningTasks,
	hoursText,
	isAiPerson,
	isFinishedTask,
	isNarrowColumn,
	isOnTask,
	loadByPerson,
	loadPercent,
	NEXT_SPRINT_COLUMN,
	personCapacityHours,
	planningSprints,
	sprintColumnFacts,
	workingDays
} from '../../models/sprint-planning';
import { taskReferenceOf } from '../../models/task-reference';
import { TaskViewsApiService, TaskViewsScope } from '../../services/task-views-api.service';
import { TaskViewsAvailabilityService } from '../../services/task-views-availability.service';
import { EMPTY_OPTIONS, personName, TaskViewsOptionsService } from '../../services/task-views-options.service';
import { BoardComponent } from '../board/board.component';
import { PERSON_DRAG_TYPE, TaskBoardColumn, TaskBoardColumnInfo } from '../board/TaskBoard';
import { SprintDialogComponent, SprintDialogResult } from '../sprint-dialog/sprint-dialog.component';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A page of a sprint's tasks (the platform's maximum for the tasks' pagination). */
const SPRINT_PAGE = 100;
/** The value of the selects' „every project” / „everyone”. */
const ALL = 'all';

/** A person of the team strip. */
export interface PlanningPerson {
	id: string;
	name: string;
	imageUrl: string | null;
	ai: boolean;
}

/** A change that can be taken back: the request that puts the tasks back, and what the toast said. */
interface UndoEntry {
	request: ITaskBulkUpdateInput;
	message: string;
}

/**
 * [GARD] Tasks → Planowane zadania: the tasks out of any sprint („Nieprzypisane”, the newest of them, narrowed by a
 * project or a search) beside the open sprints of the organization, the current one first and a narrow place for the
 * next one. A card dragged to a sprint joins it, dragged back to „Nieprzypisane” leaves it; a person of the team strip
 * dragged onto a card joins the task. Each change says what it did, with „Cofnij”. A click on a card opens the task.
 */
@Component({
	selector: 'ngx-task-views-sprint-planning-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbInputModule,
		NbProgressBarModule,
		NbSelectModule,
		NbSpinnerModule,
		NbTooltipModule,
		NbUserModule,
		TranslatePipe,
		BoardComponent
	],
	templateUrl: './sprint-planning-page.component.html',
	styleUrl: './sprint-planning-page.component.scss',
	host: { '(window:resize)': 'fit()' }
})
export class SprintPlanningPageComponent implements OnInit {
	private readonly http = inject(HttpClient);
	private readonly api = inject(TaskViewsApiService);
	private readonly optionsService = inject(TaskViewsOptionsService);
	private readonly availability = inject(TaskViewsAvailabilityService);
	private readonly store = inject(Store);
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute, { optional: true });
	private readonly toastr = inject(ToastrService);
	private readonly locale = inject(LOCALE_ID);
	private readonly destroyRef = inject(DestroyRef);
	private readonly translate = inject(TranslateService);
	private readonly host = inject(ElementRef<HTMLElement>);
	private readonly dialogs = inject(NbDialogService);

	protected readonly allValue = ALL;
	/** The language, so the words of the board follow a change of it. */
	private readonly language = this.translate.currentLang;

	protected readonly scope = signal<TaskViewsScope | null>(null);
	protected readonly meId = signal<string | null>(null);
	protected readonly sprints = signal<IOrganizationSprint[]>([]);
	/** Each open sprint's tasks, by the sprint's id. */
	protected readonly sprintTasks = signal<ReadonlyMap<string, ITask[]>>(new Map());
	/** The newest tasks out of any sprint, and how many such tasks the platform counts. */
	protected readonly backlog = signal<ITask[]>([]);
	protected readonly backlogTotal = signal(0);
	protected readonly backlogPages = signal(1);
	private readonly members = signal<PlanningPerson[]>([]);
	private readonly options = signal(EMPTY_OPTIONS);

	protected readonly loading = signal(false);
	protected readonly failed = signal(false);
	protected readonly busy = signal(false);

	/** The filters above the board. The words are searched when typed (the backlog is read again a moment later). */
	protected readonly projectId = signal<string | null>(null);
	protected readonly employeeId = signal<string | null>(null);
	protected readonly term = signal('');
	/** The sprint whose hours the team strip shows (null: the current one). */
	protected readonly loadSprintId = signal<string | null>(null);

	/** The changes that can be taken back, the latest last, and the toast of the latest. */
	private readonly undoStack = signal<UndoEntry[]>([]);
	protected readonly toast = signal<{ message: string; undo: boolean; warn: boolean } | null>(null);
	private toastTimer: ReturnType<typeof setTimeout> | null = null;
	private searchTimer: ReturnType<typeof setTimeout> | null = null;
	/** The reads the board waits for: an older one that answers late is dropped. */
	private sprintRead = 0;
	private backlogRead = 0;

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
	protected readonly canManage = computed(() => {
		this.rolePermissions();
		try {
			return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_SPRINT_EDIT);
		} catch {
			return false;
		}
	});

	/** The open sprints (the columns) and the current one. */
	protected readonly planning = computed(() => planningSprints(this.sprints()));
	/** Whether the platform takes a new sprint now (it keeps one open sprint at a time). */
	protected readonly canStart = computed(() => canStartSprint(this.sprints()));
	protected readonly undoCount = computed(() => this.undoStack().length);

	protected readonly filters = computed(() => ({
		projectId: this.projectId(),
		employeeId: this.employeeId(),
		term: this.term()
	}));

	/** The projects of the project filter: the organization's, by name. */
	protected readonly projects = computed(() =>
		[...this.options().project].sort((a, b) => a.label.localeCompare(b.label, 'pl'))
	);

	/** The people of the team strip: the organization's people, the reader first, then by name. */
	protected readonly people = computed<PlanningPerson[]>(() => {
		const byId = new Map<string, PlanningPerson>();
		for (const person of this.members()) byId.set(person.id, person);
		for (const person of this.options().assignees) {
			const id = String(person.id);
			if (!byId.has(id))
				byId.set(id, { id, name: person.label, imageUrl: person.imageUrl ?? null, ai: isAiPerson(person.label) });
		}
		const me = this.meId();
		return [...byId.values()].sort(
			(a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name, 'pl')
		);
	});

	/** The sprint of the team strip's hours: the one picked, else the current one, else the first open one. */
	protected readonly loadSprint = computed(() => {
		const { columns, current } = this.planning();
		return columns.find((sprint) => sprint.id === this.loadSprintId()) ?? current ?? columns[0] ?? null;
	});
	protected readonly personCapacity = computed(() => personCapacityHours(this.loadSprint()));
	/** Each person's hours in the sprint of the strip, with the share of their hours there. */
	protected readonly loads = computed(() => {
		const sprint = this.loadSprint();
		const load = loadByPerson(sprint ? (this.sprintTasks().get(String(sprint.id)) ?? []) : []);
		const capacity = this.personCapacity();
		return new Map(
			this.people().map((person) => {
				const hours = load.get(person.id) ?? 0;
				return [
					person.id,
					{ hours, text: `${hoursText(hours)} / ${capacity} h`, percent: loadPercent(hours, capacity), over: hours > capacity }
				];
			})
		);
	});

	/** The tasks of the board: the backlog's, then each open sprint's, as the filters leave them. */
	protected readonly boardTasks = computed(() => {
		const filters = this.filters();
		const tasks = [...this.backlog(), ...[...this.sprintTasks().values()].flat()];
		return filterPlanningTasks(tasks, filters);
	});

	/** The board's columns: „Nieprzypisane”, every open sprint, and the narrow place of the next sprint. */
	protected readonly columns = computed<TaskBoardColumn[]>(() => {
		this.language();
		const sprintColumns = this.planning().columns.map((sprint) => ({
			id: String(sprint.id),
			label: sprint.name ?? '',
			color: null,
			count: null
		}));
		return [
			{
				id: BACKLOG_COLUMN,
				label: this.translate.instant('TASK_VIEWS.PLAN.BACKLOG'),
				color: null,
				count: this.backlogTotal() > this.backlog().length ? this.backlogTotal() : null
			},
			...sprintColumns,
			{ id: NEXT_SPRINT_COLUMN, label: this.translate.instant('TASK_VIEWS.PLAN.NEXT_SPRINT'), color: null, count: null }
		];
	});

	/** The records the board drops cards by: the sprints, a card dropped in a sprint's column joining it. */
	protected readonly sprintRecords = computed(() =>
		this.planning().columns.map((sprint) => ({ id: sprint.id as ID, label: sprint.name ?? '' }))
	);

	/** A column's class: narrow for a later sprint with no task yet and for the place of the next sprint. */
	protected readonly columnClass = computed(() => {
		const currentId = this.planning().current ? String(this.planning().current!.id) : null;
		return (columnId: string, cardCount: number) =>
			[
				isNarrowColumn(columnId, currentId, cardCount) ? 'gz-plan-narrow' : '',
				columnId === BACKLOG_COLUMN ? 'gz-plan-backlog' : ''
			]
				.filter(Boolean)
				.join(' ');
	});

	/** What each column shows above its cards. */
	protected readonly columnInfo = computed<Record<string, TaskBoardColumnInfo>>(() => {
		this.language();
		const t = (key: string, params?: object) => this.translate.instant(`TASK_VIEWS.PLAN.${key}`, params);
		const { columns, current } = this.planning();
		const teamSize = this.people().filter((person) => !person.ai).length;
		const filters = this.filters();
		const info: Record<string, TaskBoardColumnInfo> = {};

		const shown = this.backlog().length;
		const total = this.backlogTotal();
		const more = canShowMore(filters, this.backlogPages(), shown, total);
		info[BACKLOG_COLUMN] = {
			lines: [
				{ text: t('BACKLOG_HINT') },
				...(total > shown && !backlogNarrowed(filters) ? [{ text: t('BACKLOG_NARROW', { shown, total }) }] : [])
			],
			action: more ? { label: t('SHOW_MORE', { count: BACKLOG_PAGE }) } : null,
			empty: t('BACKLOG_EMPTY')
		};

		for (const sprint of columns) {
			const id = String(sprint.id);
			const tasks = this.sprintTasks().get(id) ?? [];
			const facts = sprintColumnFacts(tasks, sprint, teamSize);
			const days = workingDays(sprint);
			const isCurrent = !!current && current.id === sprint.id;
			const aiHours = tasks
				.filter((task) => (task.members ?? []).some((member) => this.isAi(String(member.id))))
				.reduce((sum, task) => sum + (Number(task.estimate) > 0 ? Number(task.estimate) / 3600 : 0), 0);
			info[id] = {
				lines: [
					...(isCurrent ? [{ text: t('CURRENT'), tone: 'success' as const }] : []),
					{ text: `${this.dates(sprint)} · ${t('WORKDAYS', { count: days })}` },
					{
						text: t('TEAM_HOURS', { planned: hoursText(facts.plannedHours), capacity: facts.capacityHours }),
						tone: facts.over ? ('danger' as const) : ('hint' as const)
					},
					{
						text: facts.count
							? facts.unassigned
								? t('WITHOUT_PERSON', { count: facts.unassigned })
								: t('ALL_ASSIGNED')
							: t('NO_TASKS')
					},
					...(aiHours ? [{ text: t('AI_HOURS', { hours: hoursText(aiHours) }) }] : [])
				],
				bar: { percent: loadPercent(facts.plannedHours, facts.capacityHours), over: facts.over },
				empty: t('SPRINT_EMPTY')
			};
		}

		const blocked = !this.canStart();
		info[NEXT_SPRINT_COLUMN] = {
			lines: blocked ? [{ text: t('NEXT_BLOCKED') }] : [{ text: t('NEXT_HINT') }],
			action: this.canManage()
				? {
						label: t('NEW_SPRINT'),
						disabled: blocked || this.busy(),
						title: blocked ? t('NEXT_BLOCKED') : ''
					}
				: null
		};
		return info;
	});

	ngOnInit(): void {
		// [GARD] `?project=<id>` (Projekty → „Otwórz w Planowanych zadaniach”): the board opens on that project.
		const project = this.route?.snapshot?.queryParamMap?.get('project');
		if (project) this.projectId.set(project);
		const scope$ = combineLatest([this.availability.available$, this.availability.scope$]).pipe(
			filter(([available, scope]) => available && !!scope),
			map(([, scope]) => scope!),
			distinctUntilChanged((a, b) => a.organizationId === b.organizationId && a.userId === b.userId),
			takeUntilDestroyed(this.destroyRef)
		);
		scope$.subscribe((scope) => {
			this.scope.set({ organizationId: scope.organizationId, ...(scope.tenantId ? { tenantId: scope.tenantId } : {}) });
			this.meId.set(this.myEmployeeId());
			this.undoStack.set([]);
			void this.loadMembers();
			void this.loadAll();
		});
		scope$
			.pipe(switchMap((scope) => this.optionsService.options(scope)))
			.subscribe((options) => this.options.set(options));
		this.destroyRef.onDestroy(() => {
			if (this.toastTimer) clearTimeout(this.toastTimer);
			if (this.searchTimer) clearTimeout(this.searchTimer);
		});
	}

	/** The signed-in user's employee, as the store has the user. */
	private myEmployeeId(): string | null {
		try {
			const user = this.store.user as { employee?: { id?: string } | null; employeeId?: string | null } | null;
			const id = user?.employee?.id ?? user?.employeeId ?? null;
			return id ? String(id) : null;
		} catch {
			return null;
		}
	}

	/** The organization's people the reader may list (an organization viewer gets everyone). */
	private async loadMembers(): Promise<void> {
		const scope = this.scope();
		if (!scope) return;
		try {
			let params = new HttpParams().set('organizationId', scope.organizationId);
			if (scope.tenantId) params = params.set('tenantId', scope.tenantId);
			const answer = await firstValueFrom(
				this.http.get<IPagination<Parameters<typeof personName>[0] & { user?: { imageUrl?: string | null } }>>(
					`${API_PREFIX}/employee/members`,
					{ params }
				)
			);
			this.members.set(
				(answer?.items ?? [])
					.filter((person) => !!person.id)
					.map((person) => {
						const name = personName(person) || String(person.id);
						return { id: String(person.id), name, imageUrl: person.user?.imageUrl ?? null, ai: isAiPerson(name) };
					})
			);
		} catch {
			this.members.set([]);
		}
	}

	/** The sprints, their tasks and the backlog. */
	protected async loadAll(): Promise<void> {
		const scope = this.scope();
		if (!scope) return;
		this.loading.set(true);
		this.failed.set(false);
		try {
			const params = new HttpParams().set('data', JSON.stringify({ findInput: scope }));
			const answer = await firstValueFrom(
				this.http.get<IPagination<IOrganizationSprint> | IOrganizationSprint[]>(`${API_PREFIX}/organization-sprint`, {
					params
				})
			);
			this.sprints.set(datedSprints(Array.isArray(answer) ? answer : (answer?.items ?? [])));
			await Promise.all([this.loadSprintTasks(), this.loadBacklog()]);
		} catch {
			this.failed.set(true);
		} finally {
			this.loading.set(false);
			this.fitSoon();
		}
	}

	/** Every task of each open sprint, page after page. */
	private async loadSprintTasks(): Promise<void> {
		const scope = this.scope();
		if (!scope) return;
		const read = ++this.sprintRead;
		const tasks = new Map<string, ITask[]>();
		for (const sprint of this.planning().columns) {
			const list: ITask[] = [];
			// The tasks' pagination counts its pages from 1 (`skip` is the page, not a row offset).
			for (let page = 1; ; page++) {
				let params = new HttpParams()
					.set('where[organizationId]', scope.organizationId)
					.set('where[organizationSprintId]', String(sprint.id))
					.set('take', SPRINT_PAGE)
					.set('skip', page);
				if (scope.tenantId) params = params.set('where[tenantId]', scope.tenantId);
				for (const relation of TASK_VIEWS_RELATIONS) params = params.append('relations[]', relation);
				const answer = await firstValueFrom(this.http.get<IPagination<ITask>>(`${API_PREFIX}/tasks/pagination`, { params }));
				const items = answer?.items ?? [];
				list.push(...items);
				if (!items.length || list.length >= (answer?.total ?? 0)) break;
			}
			tasks.set(String(sprint.id), list);
		}
		if (read === this.sprintRead) this.sprintTasks.set(tasks);
	}

	/**
	 * The newest open tasks out of any sprint: one page of {@link BACKLOG_PAGE}; more pages only for one project or a
	 * search (the organization keeps thousands of such tasks). Finished tasks are left out.
	 */
	private async loadBacklog(): Promise<void> {
		const scope = this.scope();
		if (!scope) return;
		const read = ++this.backlogRead;
		const filters = this.filters();
		const pages = backlogNarrowed(filters) ? this.backlogPages() : 1;
		const list: ITask[] = [];
		let total = 0;
		for (let page = 1; page <= pages; page++) {
			let params = new HttpParams()
				.set('where[organizationId]', scope.organizationId)
				// Any value that is not an id asks the platform for the tasks in no sprint.
				.set('where[organizationSprintId]', 'none')
				.set('where[isArchived]', 'false')
				.set('take', BACKLOG_PAGE)
				.set('skip', page)
				.set('order[createdAt]', 'DESC');
			if (scope.tenantId) params = params.set('where[tenantId]', scope.tenantId);
			if (filters.projectId) params = params.set('where[projectId]', filters.projectId);
			const term = filters.term.trim();
			if (term) params = params.set('where[title]', term);
			for (const relation of TASK_VIEWS_RELATIONS) params = params.append('relations[]', relation);
			const answer = await firstValueFrom(this.http.get<IPagination<ITask>>(`${API_PREFIX}/tasks/pagination`, { params }));
			const items = answer?.items ?? [];
			total = answer?.total ?? 0;
			list.push(...items);
			if (items.length < BACKLOG_PAGE) break;
		}
		if (read !== this.backlogRead) return;
		this.backlog.set(list.filter((task) => !isFinishedTask(task)));
		this.backlogTotal.set(total);
	}

	/** Reads the board again after a change. */
	private async reload(): Promise<void> {
		try {
			await Promise.all([this.loadSprintTasks(), this.loadBacklog()]);
		} catch {
			this.toastr.danger('TASK_VIEWS.ERROR');
		}
	}

	// ---------------------------------------------------------------- filters

	protected pickProject(id: string | null): void {
		this.projectId.set(id && id !== ALL ? id : null);
		this.backlogPages.set(1);
		void this.reloadBacklog();
	}

	protected pickEmployee(id: string | null): void {
		this.employeeId.set(id && id !== ALL ? id : null);
	}

	/** A click on a person of the strip shows only their tasks; another click shows everyone's again. */
	protected togglePerson(id: string): void {
		this.employeeId.set(this.employeeId() === id ? null : id);
	}

	protected search(term: string): void {
		this.term.set(term ?? '');
		if (this.searchTimer) clearTimeout(this.searchTimer);
		this.searchTimer = setTimeout(() => {
			this.backlogPages.set(1);
			void this.reloadBacklog();
		}, 400);
	}

	private async reloadBacklog(): Promise<void> {
		this.loading.set(true);
		try {
			await this.loadBacklog();
		} catch {
			this.toastr.danger('TASK_VIEWS.ERROR');
		} finally {
			this.loading.set(false);
		}
	}

	protected pickLoadSprint(id: string): void {
		this.loadSprintId.set(id);
	}

	// ---------------------------------------------------------------- the board

	protected openTask(id: ID): void {
		void this.router.navigate([TASK_PAGE_LINK, id]);
	}

	/** The button above a column's cards: more of the backlog, or a new sprint. */
	protected columnAction(columnId: string): void {
		if (columnId === BACKLOG_COLUMN) {
			this.backlogPages.set(this.backlogPages() + 1);
			void this.reloadBacklog();
		} else if (columnId === NEXT_SPRINT_COLUMN) {
			void this.newSprint();
		}
	}

	private taskById(id: ID): ITask | undefined {
		return this.boardTasks().find((task) => String(task.id) === String(id)) ??
			[...this.backlog(), ...[...this.sprintTasks().values()].flat()].find((task) => String(task.id) === String(id));
	}

	private referenceOf(task: ITask | undefined): string {
		return (task && (taskReferenceOf(task) ?? task.title)) || '';
	}

	/** A card dropped in another column: the task joins that sprint, or leaves its sprint for „Nieprzypisane”. */
	protected async moveCard(move: BoardMove): Promise<void> {
		const sprintId = (move.changes.organizationSprintId ?? null) as ID | null;
		const task = this.taskById(move.taskId);
		const sprint = sprintId ? this.planning().columns.find((candidate) => candidate.id === sprintId) : null;
		const reference = this.referenceOf(task);
		const message = sprint
			? this.translate.instant('TASK_VIEWS.PLAN.ADDED', { name: sprint.name, task: reference })
			: this.translate.instant('TASK_VIEWS.PLAN.REMOVED', { task: reference });
		await this.change(move.taskId, { organizationSprintId: sprintId }, message);
	}

	/** A person of the strip dropped on a card: they join the task. */
	protected async assign(drop: { taskId: ID; personId: string }): Promise<void> {
		const task = this.taskById(drop.taskId);
		const person = this.people().find((candidate) => candidate.id === drop.personId);
		const reference = this.referenceOf(task);
		if (!person) return;
		if (isOnTask(task, person.id)) {
			this.showToast(this.translate.instant('TASK_VIEWS.PLAN.ALREADY', { person: person.name, task: reference }), false);
			return;
		}
		let message = this.translate.instant('TASK_VIEWS.PLAN.ASSIGNED', { person: person.name, task: reference });
		let warn = false;
		const sprint = task?.organizationSprintId
			? this.planning().columns.find((candidate) => candidate.id === task.organizationSprintId)
			: null;
		if (sprint && task) {
			const hours = (loadByPerson(this.sprintTasks().get(String(sprint.id)) ?? []).get(person.id) ?? 0) +
				(Number(task.estimate) > 0 ? Number(task.estimate) / 3600 : 0);
			const capacity = personCapacityHours(sprint);
			if (capacity && hours > capacity) {
				warn = true;
				message += ' ' + this.translate.instant('TASK_VIEWS.PLAN.OVERLOAD', {
					hours: hoursText(hours),
					capacity,
					name: sprint.name
				});
			}
		}
		await this.change(drop.taskId, { addMemberIds: [person.id as ID] }, message, warn);
	}

	/** Sends one change of one task; on success it can be taken back from the toast or the header. */
	private async change(taskId: ID, changes: ITaskBulkChanges, message: string, warn = false): Promise<void> {
		const scope = this.scope();
		const built = scope && this.canEdit() && !this.busy() ? bulkRequest([taskId], changes, scope, TASK_SELECTION_LIMIT) : null;
		if (!scope || !built || 'refusal' in built) {
			if (!this.canEdit()) this.toastr.warning('TASK_VIEWS.PLAN.NO_RIGHT');
			void this.reload();
			return;
		}
		this.busy.set(true);
		try {
			const outcome = await firstValueFrom(this.api.bulkUpdate(built.request));
			const summary = summarizeOutcome(outcome);
			if (summary.refused || !summary.applied) {
				this.toastr.warning('TASK_VIEWS.PLAN.REFUSED');
			} else {
				const undo = undoRequest(outcome, scope);
				if (undo) this.undoStack.update((stack) => [...stack.slice(-19), { request: undo, message }]);
				this.showToast(message, !!undo, warn);
				this.api.notify('tasks');
			}
		} catch {
			this.toastr.danger('TASK_VIEWS.PLAN.FAILED');
		} finally {
			await this.reload();
			this.busy.set(false);
		}
	}

	/** Takes back the latest change. */
	protected async undo(): Promise<void> {
		const entry = this.undoStack().at(-1);
		if (!entry || this.busy()) return;
		this.undoStack.update((stack) => stack.slice(0, -1));
		this.busy.set(true);
		try {
			const outcome = await firstValueFrom(this.api.bulkUpdate(entry.request));
			const summary = summarizeOutcome(outcome);
			this.showToast(
				summary.refused
					? this.translate.instant('TASK_VIEWS.BULK.UNDO_PARTIAL', { applied: summary.applied, refused: summary.refused })
					: this.translate.instant('TASK_VIEWS.PLAN.UNDONE'),
				false
			);
			this.api.notify('tasks');
		} catch {
			this.toastr.danger('TASK_VIEWS.BULK.UNDO_FAILED');
		} finally {
			await this.reload();
			this.busy.set(false);
		}
	}

	private showToast(message: string, undo: boolean, warn = false): void {
		this.toast.set({ message, undo, warn });
		if (this.toastTimer) clearTimeout(this.toastTimer);
		this.toastTimer = setTimeout(() => this.toast.set(null), warn ? BULK_UNDO_WINDOW_MS : BULK_UNDO_WINDOW_MS * 0.6);
	}

	protected closeToast(): void {
		this.toast.set(null);
	}

	// ---------------------------------------------------------------- the team strip

	protected isAi(id: string): boolean {
		return !!this.people().find((person) => person.id === id)?.ai;
	}

	/** A person picked up from the strip: what a card takes when they are dropped on it. */
	protected dragPerson(event: DragEvent, person: PlanningPerson): void {
		if (!event.dataTransfer) return;
		event.dataTransfer.setData(PERSON_DRAG_TYPE, person.id);
		event.dataTransfer.setData('text/plain', person.name);
		event.dataTransfer.effectAllowed = 'copy';
	}

	// ---------------------------------------------------------------- sprints

	/** A sprint's days, numbers only: the same in every language (14.12 – 18.12.2026). */
	protected dates(sprint: Pick<IOrganizationSprint, 'startDate' | 'endDate'> | null | undefined): string {
		if (!sprint?.startDate || !sprint?.endDate) return '';
		return `${formatDate(sprint.startDate, 'd.MM', this.locale)} – ${formatDate(sprint.endDate, 'd.MM.y', this.locale)}`;
	}

	/**
	 * A new sprint of the organization, the working week after the open sprint ending last: one sprint runs at a
	 * time and the next ones are planned ahead in their own days, so it is offered while a sprint is open, unless
	 * that week overlaps an open sprint (then the button says why). Days the dialog changes onto an open sprint are
	 * refused here, before the server would.
	 */
	protected async newSprint(): Promise<void> {
		const scope = this.scope();
		if (!scope || this.busy() || !this.canManage() || !this.canStart()) return;
		const sprints = this.sprints();
		const result: SprintDialogResult = await firstValueFrom(
			this.dialogs.open(SprintDialogComponent, {
				context: { mode: 'new', initial: planNextSprint(sprintToFollow(sprints)), closingName: null, summary: null }
			}).onClose
		);
		if (!result) return;
		const overlap = overlappingSprint(sprints, result);
		if (overlap) {
			this.toastr.danger('TASK_VIEWS.PLAN.OVERLAP', undefined, { name: overlap.name ?? '', dates: this.dates(overlap) });
			return;
		}
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.http.post<IOrganizationSprint>(`${API_PREFIX}/organization-sprint`, {
					...scope,
					...this.sprintBody(result),
					status: newSprintStatus(sprints, result.startDate)
				})
			);
			this.showToast(this.translate.instant('TASK_VIEWS.PLAN.SPRINT_CREATED', { name: result.name }), false);
			this.api.notify('tasks');
			await this.loadAll();
		} catch (error) {
			const text = (error as { error?: { message?: unknown } })?.error?.message;
			const message = typeof text === 'string' ? text : '';
			this.toastr.danger(
				message.includes('one sprint runs at a time')
					? 'TASK_VIEWS.PLAN.SERVER_ONE_AT_A_TIME'
					: message.includes('overlaps') || message.includes('need dates') || message.includes('only one sprint is active')
						? message
						: 'TASK_VIEWS.SPRINT.SAVE_FAILED'
			);
		} finally {
			this.busy.set(false);
		}
	}

	private sprintBody(plan: SprintPlan) {
		return {
			name: plan.name,
			goal: plan.goal || null,
			startDate: plan.startDate.toISOString(),
			endDate: plan.endDate.toISOString(),
			length: Math.max(1, Math.round((plan.endDate.getTime() - plan.startDate.getTime()) / DAY_MS))
		};
	}

	// ---------------------------------------------------------------- layout

	/** Makes the board as tall as the window leaves it, so only the columns scroll. */
	protected fit(): void {
		const board = this.host.nativeElement.querySelector('ngx-task-views-board .board') as HTMLElement | null;
		const page = this.host.nativeElement.closest('nb-layout-column') as HTMLElement | null;
		if (!board || !page) return;
		board.style.height = '';
		const over = page.scrollHeight - page.clientHeight;
		if (over > 0) board.style.height = `${Math.max(360, board.getBoundingClientRect().height - over - 2)}px`;
	}

	private fitSoon(): void {
		setTimeout(() => this.fit(), 50);
		setTimeout(() => this.fit(), 600);
	}
}
