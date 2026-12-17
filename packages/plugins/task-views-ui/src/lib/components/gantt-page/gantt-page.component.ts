import { formatDate } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	inject,
	LOCALE_ID,
	NgZone,
	OnInit,
	signal,
	ViewEncapsulation
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { NbButtonModule, NbCardModule, NbIconModule, NbSelectModule, NbSpinnerModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { combineLatest, firstValueFrom, Observable, of } from 'rxjs';
import { distinctUntilChanged, filter, map, switchMap } from 'rxjs/operators';
import {
	ID,
	IOrganizationSprint,
	IPagination,
	ITask,
	ITaskBulkUpdateInput,
	PermissionsEnum
} from '@gauzy/contracts';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { ReactHostDirective } from '@gauzy/ui-react';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import {
	BULK_UNDO_WINDOW_MS,
	TASK_PAGE_LINK,
	TASK_SELECTION_LIMIT,
	TASK_VIEWS_RELATIONS
} from '../../task-views-ui.constants';
import { bulkRequest, summarizeOutcome, undoRequest } from '../../models/bulk-undo';
import { currentSprint, datedSprints, SPRINT_COLUMNS, sprintColumnOf } from '../../models/current-sprint';
import {
	dateOnlyOfDay,
	daysOfBar,
	GANTT_COLUMN_TONE,
	GANTT_NOBODY,
	GANTT_SPRINTS_MAX,
	GANTT_TASKS_MAX,
	GANTT_UNDATED,
	GanttGroupBy,
	ganttGroupsOf,
	ganttLayoutOf,
	GanttReschedule,
	GanttSpan,
	ganttTreeOf,
	GanttTreeTask,
	GanttZoom,
	isoWeekOf,
	sprintOfWeek
} from '../../models/gantt';
import { NO_PROJECT, projectKeyOf, tasksOfProjects } from '../../models/sprint-board-projects';
import { EVERYONE, initialFilters, KnownPerson, personOptions, tasksOfPerson } from '../../models/task-board-filters';
import { dateOfDayNumber, dayNumberOf, dayOfStoredDate, isDoneTask } from '../../models/timeline';
import { taskReferenceOf } from '../../models/task-reference';
import { TaskViewsApiService, TaskViewsScope } from '../../services/task-views-api.service';
import { TaskViewsAvailabilityService } from '../../services/task-views-availability.service';
import { EMPTY_OPTIONS, personName, TaskViewsOptionsService } from '../../services/task-views-options.service';
import { GanttChart, GanttChartProps, GanttCommand } from './GanttChart';

/** A page of tasks (the platform's maximum for the tasks' pagination). */
const PAGE = 100;

/** The undo offered after a bar was dragged. */
interface PendingUndo {
	message: string;
	request: ITaskBulkUpdateInput | null;
}

/**
 * [GARD] Tasks → Harmonogram (Gantt): the tasks of the sprints picked (the current one by default) — or, with no
 * sprint picked, of the projects picked — as bars from their start to their due date, grouped by project or by person,
 * the organization's sprints as shaded bands with their names, today as a line, by days, weeks or months. A bar's
 * colour is its column on the Sprint board. A click opens the task; who may edit tasks drags a bar (or one of its ends)
 * to other days, saved through the bulk route, with an Undo.
 */
@Component({
	selector: 'ngx-task-views-gantt-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbSelectModule,
		NbSpinnerModule,
		NbTooltipModule,
		TranslatePipe,
		ReactHostDirective
	],
	templateUrl: './gantt-page.component.html',
	styleUrl: './gantt-page.component.scss',
	// The chart is drawn by React (SVAR Gantt), outside Angular's scoped styles: the rules are global, under the host's tag.
	encapsulation: ViewEncapsulation.None
})
export class GanttPageComponent implements OnInit {
	private readonly http = inject(HttpClient);
	private readonly api = inject(TaskViewsApiService);
	private readonly optionsService = inject(TaskViewsOptionsService);
	private readonly availability = inject(TaskViewsAvailabilityService);
	private readonly store = inject(Store);
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	private readonly toastr = inject(ToastrService);
	private readonly locale = inject(LOCALE_ID);
	private readonly destroyRef = inject(DestroyRef);
	private readonly translate = inject(TranslateService);
	private readonly zone = inject(NgZone);

	protected readonly chart = GanttChart as never;
	protected readonly everyoneValue = EVERYONE;
	protected readonly noProject = NO_PROJECT;
	protected readonly sprintsMax = GANTT_SPRINTS_MAX;
	private readonly language = this.translate.currentLang;

	protected readonly scope = signal<TaskViewsScope | null>(null);
	protected readonly sprints = signal<IOrganizationSprint[]>([]);
	protected readonly sprintsRead = signal(false);
	/** The sprints picked (the current one by default); none: the projects picked, in every sprint. */
	protected readonly sprintIds = signal<string[]>([]);
	protected readonly projectIds = signal<string[]>([]);
	protected readonly employeeId = signal<string | null>(null);
	protected readonly groupBy = signal<GanttGroupBy>('project');
	protected readonly zoom = signal<GanttZoom>('day');
	/** Whether the last fold button folded every group (the button then unfolds them). */
	protected readonly folded = signal(false);
	protected readonly tasks = signal<ITask[]>([]);
	protected readonly loading = signal(false);
	protected readonly failed = signal(false);
	protected readonly busy = signal(false);
	/** The tasks of the projects were more than the page reads at once. */
	protected readonly truncated = signal<number | null>(null);
	protected readonly undo = signal<PendingUndo | null>(null);
	protected readonly today = signal(new Date());
	protected readonly meId = signal<string | null>(null);
	private readonly members = signal<KnownPerson[]>([]);
	private readonly options = signal(EMPTY_OPTIONS);
	private read = 0;
	private undoTimer: ReturnType<typeof setTimeout> | null = null;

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

	/** Where the tasks are read from: the sprints picked, else the projects picked, else nothing yet. */
	protected readonly source = computed(() => {
		if (this.sprintIds().length) return { kind: 'sprints' as const, ids: this.sprintIds() };
		const projects = this.projectIds().filter((id) => id !== NO_PROJECT);
		if (projects.length) return { kind: 'projects' as const, ids: projects };
		return { kind: 'none' as const, ids: [] as string[] };
	});

	/** The sprints newest first, as the select lists them. */
	protected readonly sprintsNewestFirst = computed(() => [...this.sprints()].reverse());
	protected readonly current = computed(() => currentSprint(this.sprints()));
	protected readonly isOnCurrent = computed(() => {
		const ids = this.sprintIds();
		return ids.length === 1 && ids[0] === this.current()?.id;
	});
	protected readonly sprintLabel = computed(() => {
		this.language();
		const ids = this.sprintIds();
		if (!ids.length) return this.translate.instant('TASK_VIEWS.GANTT.NO_SPRINT');
		if (ids.length === 1) {
			const sprint = this.sprints().find((s) => s.id === ids[0]);
			return sprint ? `${sprint.name} · ${this.sprintDates(sprint)}` : '';
		}
		return this.translate.instant('TASK_VIEWS.GANTT.SPRINTS_PICKED', { count: ids.length });
	});

	/** Every project of the organization, with how many of the tasks read are in it (when read by sprint). */
	protected readonly projects = computed(() => {
		const counts = new Map<string, number>();
		const names = new Map<string, string>();
		for (const task of this.tasks()) {
			const key = projectKeyOf(task);
			counts.set(key, (counts.get(key) ?? 0) + 1);
			if (task.project?.name) names.set(key, task.project.name);
		}
		for (const project of this.options().project) names.set(String(project.id), project.label);
		const bySprint = this.source().kind === 'sprints';
		const list = [...names.entries()].map(([id, name]) => ({ id, name, count: bySprint ? (counts.get(id) ?? 0) : null }));
		if (counts.has(NO_PROJECT)) list.push({ id: NO_PROJECT, name: '', count: bySprint ? counts.get(NO_PROJECT)! : null });
		return list.sort(
			(a, b) =>
				Number(a.id === NO_PROJECT) - Number(b.id === NO_PROJECT) ||
				Number((b.count ?? 0) > 0) - Number((a.count ?? 0) > 0) ||
				a.name.localeCompare(b.name, 'pl')
		);
	});

	protected readonly people = computed(() => {
		const known = [
			...this.options().assignees.map((person) => ({ id: String(person.id), label: person.label })),
			...this.members()
		];
		return personOptions(known, this.tasks(), this.meId(), true);
	});
	protected readonly pickedPersonLabel = computed(() => {
		this.language();
		const id = this.employeeId();
		const person = id ? this.people().find((candidate) => candidate.id === id) : null;
		if (!person) return this.translate.instant('TASK_VIEWS.SPRINT.EVERYONE');
		return this.personLabel(person);
	});

	/** The tasks shown: of the projects picked (by sprint, the projects filter here) and of the person picked. */
	protected readonly shownTasks = computed(() => {
		const byProject =
			this.source().kind === 'sprints' ? tasksOfProjects(this.tasks(), this.projectIds()) : this.tasks();
		return tasksOfPerson(byProject, this.employeeId());
	});

	protected readonly layout = computed(() => {
		const sprintsById = new Map(this.sprints().map((sprint) => [String(sprint.id), sprint]));
		const focus = new Set(this.sprintIds());
		const groupBy = this.groupBy();
		const person = this.employeeId();
		return ganttLayoutOf(
			this.shownTasks().map((task) => {
				const sprint =
					(task.organizationSprintId ? sprintsById.get(String(task.organizationSprintId)) : null) ??
					task.organizationSprint ??
					null;
				let groups = ganttGroupsOf(task, groupBy);
				// By person with one person picked: their row only, not the rows of the others on a shared task.
				if (groupBy === 'person' && person) groups = groups.filter((group) => group.key === person);
				return {
					id: String(task.id),
					title: task.title ?? '',
					startDate: task.startDate ?? null,
					dueDate: task.dueDate ?? null,
					isDone: isDoneTask(task),
					sprint,
					groups: groups.length ? groups : [{ key: GANTT_NOBODY, name: '' }]
				};
			}),
			{
				today: this.today(),
				zoom: this.zoom(),
				sprints: this.sprints().map((sprint) => ({
					id: String(sprint.id),
					name: sprint.name ?? '',
					startDate: sprint.startDate,
					endDate: sprint.endDate,
					focus: focus.has(String(sprint.id))
				}))
			}
		);
	});

	/** The rows SVAR draws: a summary row per group, its tasks under it, each with its colour and its tooltip. */
	protected readonly treeTasks = computed<GanttTreeTask[]>(() => {
		this.language();
		const byId = new Map(this.shownTasks().map((task) => [String(task.id), task]));
		const statuses = this.options().status;
		const layout = this.layout();
		const tree = ganttTreeOf(
			layout,
			(group) => this.groupLabel(group.key, group.name),
			(id) => {
				const task = byId.get(id);
				return task ? { title: task.title ?? '', tone: GANTT_COLUMN_TONE[sprintColumnOf(task, statuses)] } : null;
			}
		);
		const spans = new Map(
			layout.rows.flatMap((row) => (row.kind === 'task' && row.bar ? [[row.taskId, row.bar] as const] : []))
		);
		return tree.map((row) => {
			const task = row.taskId ? byId.get(row.taskId) : null;
			if (!task) return row;
			const bar = spans.get(row.taskId!);
			const column = sprintColumnOf(task, statuses);
			const reference = taskReferenceOf(task);
			return {
				...row,
				text: `${reference ? reference + ' ' : ''}${task.title ?? ''}`,
				tooltip: bar
					? this.tooltipOf(task, bar.span, column, bar.isOverdue)
					: `${task.title ?? ''}\n${this.translate.instant('TASK_VIEWS.GANTT.UNDATED_HINT')}`
			};
		});
	});

	/** The days SVAR draws: the layout's, to the day after the last. */
	protected readonly range = computed(() => {
		const layout = this.layout();
		const first = dayNumberOf(layout.firstDay);
		return { start: dateOfDayNumber(first), end: dateOfDayNumber(first + layout.dayCount) };
	});

	/** A command to the chart (scroll to today, fold or unfold every group). */
	protected readonly command = signal<GanttCommand | null>(null);
	private commandSeq = 0;

	/** The sprints by day number, for the bands and the header's week row. */
	private readonly sprintDays = computed(() => {
		const focus = new Set(this.sprintIds());
		return this.sprints().map((sprint, index) => ({
			sprint,
			index,
			start: dayOfStoredDate(sprint.startDate),
			end: dayOfStoredDate(sprint.endDate),
			focus: focus.has(String(sprint.id))
		}));
	});

	/** The classes of a day column: weekend, a sprint's band (alternating, the picked ones stronger), today. */
	private readonly dayClass = (date: Date): string => {
		const day = dayNumberOf(date);
		const classes: string[] = [];
		const weekday = date.getDay();
		if (weekday === 0 || weekday === 6) classes.push('wx-weekend', 'gz-weekend');
		const band = this.sprintDays().find((it) => it.start !== null && it.end !== null && it.start <= day && day <= it.end);
		if (band) classes.push('gz-sprint', band.index % 2 ? 'gz-sprint-odd' : 'gz-sprint-even', band.focus ? 'gz-sprint-focus' : '');
		if (band && band.start === day) classes.push('gz-sprint-first');
		if (day === dayNumberOf(this.today())) classes.push('gz-today');
		return classes.filter(Boolean).join(' ');
	};

	/**
	 * The header's week: the sprint that has it (its name and days; of overlapping sprints, the picked one), else the
	 * ISO week. A new function for each pick of sprints, so the chart draws its header again.
	 */
	private readonly weekLabelFor = (picked: readonly string[]) => (weekStart: Date, compact: boolean): string => {
		const sprint = sprintOfWeek(this.sprints(), weekStart, picked);
		if (sprint) {
			const name = sprint.name ?? '';
			if (compact) return name.replace(/^Sprint\s+/i, 'S');
			return `${name} · ${this.sprintDates(sprint)}`;
		}
		return compact
			? `T${isoWeekOf(weekStart)}`
			: this.translate.instant('TASK_VIEWS.GANTT.WEEK', { week: isoWeekOf(weekStart), date: this.format(weekStart, 'd.MM') });
	};
	private readonly monthLabel = (date: Date): string => this.format(date, 'LLLL y');
	private readonly dayLabel = (date: Date): string => `${date.getDate()} ${this.format(date, 'EEEEEE')}`;

	/** The props of the React chart. */
	protected readonly chartProps = computed<Record<string, unknown>>(() => {
		this.language();
		const range = this.range();
		const props: GanttChartProps = {
			tasks: this.treeTasks(),
			start: range.start,
			end: range.end,
			zoom: this.zoom(),
			editable: this.canEdit(),
			polish: String(this.language() || 'pl').startsWith('pl'),
			taskColumn: this.translate.instant('TASK_VIEWS.GANTT.TASK_COLUMN'),
			weekLabel: this.weekLabelFor(this.sprintIds()),
			monthLabel: this.monthLabel,
			dayLabel: this.dayLabel,
			dayClass: this.dayClass,
			command: this.command(),
			onOpen: (taskId) => this.zone.run(() => this.openTask(taskId)),
			onReschedule: (taskId, start, end) =>
				this.zone.run(() => {
					const { startDay, dueDay } = daysOfBar(start, end);
					void this.reschedule({ taskId, startDay, dueDay });
				})
		};
		return props as unknown as Record<string, unknown>;
	});

	/** The legend: the colour of each column of the Sprint board. */
	protected readonly legend = computed(() => {
		this.language();
		return SPRINT_COLUMNS.map((column) => ({
			tone: GANTT_COLUMN_TONE[column],
			label: this.translate.instant(`TASK_VIEWS.SPRINT.COLUMN.${column}`)
		}));
	});

	constructor() {
		let midnight: ReturnType<typeof setTimeout> | null = null;
		const refresh = () => {
			const now = new Date();
			if (dayNumberOf(now) !== dayNumberOf(this.today())) this.today.set(now);
			const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
			if (midnight) clearTimeout(midnight);
			midnight = setTimeout(refresh, Math.max(1_000, next.getTime() - now.getTime() + 1_000));
		};
		refresh();
		this.destroyRef.onDestroy(() => {
			if (midnight) clearTimeout(midnight);
			if (this.undoTimer) clearTimeout(this.undoTimer);
		});
	}

	ngOnInit(): void {
		const scope$ = combineLatest([this.availability.available$, this.availability.scope$]).pipe(
			filter(([available, scope]) => available && !!scope),
			map(([, scope]) => scope!),
			distinctUntilChanged((a, b) => a.organizationId === b.organizationId && a.userId === b.userId),
			takeUntilDestroyed(this.destroyRef)
		);
		scope$.subscribe((scope) => {
			this.scope.set({ organizationId: scope.organizationId, ...(scope.tenantId ? { tenantId: scope.tenantId } : {}) });
			const me = this.myEmployeeId();
			this.meId.set(me);
			const filters = initialFilters('sprint', (this.route.snapshot?.queryParams ?? {}) as Record<string, string>, me);
			this.employeeId.set(filters.employeeId);
			this.projectIds.set(filters.projectIds);
			void this.loadMembers();
			void this.loadSprints(filters.sprintId);
		});
		scope$
			.pipe(switchMap((scope) => this.optionsService.options(scope)))
			.subscribe((options) => this.options.set(options));
	}

	private myEmployeeId(): string | null {
		try {
			const user = this.store.user as { employee?: { id?: string } | null; employeeId?: string | null } | null;
			const id = user?.employee?.id ?? user?.employeeId ?? null;
			return id ? String(id) : null;
		} catch {
			return null;
		}
	}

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

	/** The organization's sprints with dates; the chart opens on the one running today (or the one the address names). */
	protected async loadSprints(pickId?: string | null): Promise<void> {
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
			const sprints = datedSprints(Array.isArray(answer) ? answer : (answer?.items ?? []));
			this.sprints.set(sprints);
			this.sprintsRead.set(true);
			const picked = pickId && sprints.some((sprint) => sprint.id === pickId) ? pickId : null;
			const id = picked ?? (currentSprint(sprints)?.id as string | undefined) ?? null;
			this.sprintIds.set(id ? [String(id)] : []);
			await this.loadTasks();
		} catch {
			this.failed.set(true);
			this.loading.set(false);
		}
	}

	/** The tasks of the sprints picked (every one of each), or of the projects picked (at most {@link GANTT_TASKS_MAX}). */
	protected async loadTasks(): Promise<void> {
		const scope = this.scope();
		const source = this.source();
		const read = ++this.read;
		this.truncated.set(null);
		if (!scope || source.kind === 'none') {
			this.tasks.set([]);
			this.loading.set(false);
			return;
		}
		this.loading.set(true);
		this.failed.set(false);
		try {
			const tasks: ITask[] = [];
			const seen = new Set<string>();
			let total = 0;
			for (const id of source.ids) {
				// The tasks' pagination counts its pages from 1 (`skip` is the page, not a row offset).
				for (let page = 1; ; page++) {
					let params = new HttpParams()
						.set('where[organizationId]', scope.organizationId)
						.set(source.kind === 'sprints' ? 'where[organizationSprintId]' : 'where[projectId]', id)
						.set('take', PAGE)
						.set('skip', page);
					if (scope.tenantId) params = params.set('where[tenantId]', scope.tenantId);
					for (const relation of TASK_VIEWS_RELATIONS) params = params.append('relations[]', relation);
					const answer = await firstValueFrom(
						this.http.get<IPagination<ITask>>(`${API_PREFIX}/tasks/pagination`, { params })
					);
					const items = answer?.items ?? [];
					for (const item of items) {
						if (seen.has(String(item.id))) continue;
						seen.add(String(item.id));
						tasks.push(item);
					}
					const read_ = (page - 1) * PAGE + items.length;
					if (!items.length || read_ >= (answer?.total ?? 0)) {
						total += answer?.total ?? 0;
						break;
					}
					if (source.kind === 'projects' && tasks.length >= GANTT_TASKS_MAX) {
						total += answer?.total ?? 0;
						break;
					}
				}
				if (source.kind === 'projects' && tasks.length >= GANTT_TASKS_MAX) break;
			}
			if (read === this.read) {
				this.tasks.set(tasks);
				if (source.kind === 'projects' && total > tasks.length) this.truncated.set(total);
				this.folded.set(false);
				this.scrollSoon();
			}
		} catch {
			if (read === this.read) this.failed.set(true);
		} finally {
			if (read === this.read) this.loading.set(false);
		}
	}

	/** Other sprints picked (at most {@link GANTT_SPRINTS_MAX}, the newest kept); none: the projects picked. */
	protected pickSprints(ids: string[] | null): void {
		let picked = (ids ?? []).filter(Boolean).map(String);
		if (picked.length > GANTT_SPRINTS_MAX) {
			const order = new Map(this.sprints().map((sprint, index) => [String(sprint.id), index]));
			picked = picked.sort((a, b) => (order.get(b) ?? 0) - (order.get(a) ?? 0)).slice(0, GANTT_SPRINTS_MAX);
			this.toastr.warning('TASK_VIEWS.GANTT.SPRINTS_LIMIT', { count: GANTT_SPRINTS_MAX });
		}
		this.sprintIds.set(picked);
		void this.loadTasks();
	}

	protected currentSprint(): void {
		const sprint = this.current();
		if (sprint) this.pickSprints([String(sprint.id)]);
	}

	/** Projects picked: by sprint they filter what is read; with no sprint, they are what is read. */
	protected pickProjects(ids: string[] | null): void {
		this.projectIds.set((ids ?? []).filter(Boolean).map(String));
		if (this.source().kind !== 'sprints') void this.loadTasks();
	}

	protected pickEmployee(id: string | null): void {
		this.employeeId.set(id && id !== EVERYONE ? id : null);
	}

	protected setGroupBy(groupBy: GanttGroupBy): void {
		this.groupBy.set(groupBy);
		this.folded.set(false);
		this.scrollSoon();
	}

	protected setZoom(zoom: GanttZoom): void {
		this.zoom.set(zoom);
		this.scrollSoon();
	}

	/** Folds every group (or unfolds them all again). */
	protected toggleAll(): void {
		const fold = !this.folded();
		this.folded.set(fold);
		this.command.set({ seq: ++this.commandSeq, kind: 'fold', open: !fold });
	}

	/** Today near the left of the chart (two days before it in view). */
	protected goToday(): void {
		const day = dayNumberOf(this.today()) - (this.zoom() === 'month' ? 14 : 2);
		this.command.set({ seq: ++this.commandSeq, kind: 'scroll', date: dateOfDayNumber(day) });
	}

	/** Once the chart has its new rows (SVAR builds them anew), scrolls it to today. */
	private scrollSoon(): void {
		setTimeout(() => this.goToday(), 150);
	}

	protected personLabel(person: { name: string; me: boolean }): string {
		const me = this.translate.instant('TASK_VIEWS.MY.ME');
		return person.me ? (person.name ? `${me} (${person.name})` : me) : person.name;
	}

	protected openTask(taskId: string): void {
		if (taskId) void this.router.navigate([TASK_PAGE_LINK, taskId]);
	}

	/**
	 * Saves a bar's new days (both dates: a date the bar took from the sprint becomes the task's own) and offers the
	 * Undo. SVAR already shows the bar where it was dropped; when the platform does not take the change, the chart is
	 * drawn again from the tasks as they were.
	 */
	private async reschedule(change: GanttReschedule): Promise<void> {
		const scope = this.scope();
		const task = this.tasks().find((candidate) => String(candidate.id) === change.taskId);
		const redraw = () => this.tasks.set([...this.tasks()]);
		if (!scope || !task || this.busy() || !this.canEdit()) return redraw();
		const startDate = dateOnlyOfDay(change.startDay);
		const dueDate = dateOnlyOfDay(change.dueDay);
		const built = bulkRequest([task.id as ID], { startDate, dueDate }, scope, TASK_SELECTION_LIMIT);
		if ('refusal' in built) return redraw();
		this.busy.set(true);
		try {
			const outcome = await firstValueFrom(this.api.bulkUpdate(built.request));
			const summary = summarizeOutcome(outcome);
			if (summary.refused || !summary.applied) {
				this.toastr.warning('TASK_VIEWS.GANTT.MOVE_REFUSED');
				redraw();
				return;
			}
			// The task keeps its new dates here too (read by the next drawing), without drawing the chart anew now.
			Object.assign(task, { startDate, dueDate });
			this.offerUndo(
				this.translate.instant('TASK_VIEWS.GANTT.MOVED', {
					task: task.title ?? '',
					dates: this.dayRange(change.startDay, change.dueDay)
				}),
				undoRequest(outcome, scope)
			);
			this.api.notify('tasks');
		} catch {
			this.toastr.danger('TASK_VIEWS.GANTT.MOVE_FAILED');
			redraw();
		} finally {
			this.busy.set(false);
		}
	}

	private offerUndo(message: string, request: ITaskBulkUpdateInput | null): void {
		if (this.undoTimer) clearTimeout(this.undoTimer);
		this.undo.set({ message, request });
		this.undoTimer = setTimeout(() => this.clearUndo(), BULK_UNDO_WINDOW_MS);
	}

	protected clearUndo(): void {
		if (this.undoTimer) clearTimeout(this.undoTimer);
		this.undoTimer = null;
		this.undo.set(null);
	}

	protected async undoLast(): Promise<void> {
		const pending = this.undo();
		if (!pending?.request || this.busy()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.api.bulkUpdate(pending.request));
			this.clearUndo();
			this.toastr.success('TASK_VIEWS.GANTT.UNDONE');
			this.api.notify('tasks');
		} catch {
			this.toastr.danger('TASK_VIEWS.GANTT.MOVE_FAILED');
		} finally {
			this.busy.set(false);
		}
		await this.loadTasks();
	}

	// --- words ---------------------------------------------------------------------------------------------------

	private groupLabel(key: string, name: string): string {
		if (key === GANTT_UNDATED) return this.translate.instant('TASK_VIEWS.GANTT.UNDATED');
		if (key === NO_PROJECT) return this.translate.instant('TASK_VIEWS.SPRINT.NO_PROJECT');
		if (key === GANTT_NOBODY) return this.translate.instant('TASK_VIEWS.GANTT.NOBODY');
		if (this.groupBy() === 'person' && key === this.meId()) {
			return `${this.translate.instant('TASK_VIEWS.MY.ME')}${name ? ` (${name})` : ''}`;
		}
		return name || this.people().find((person) => person.id === key)?.name || key;
	}

	private tooltipOf(task: ITask, span: GanttSpan, column: string, overdue: boolean): string {
		const words = [this.dayRange(span.start, span.end)];
		words.push(this.translate.instant(`TASK_VIEWS.SPRINT.COLUMN.${column}`));
		if (span.startFromSprint && span.endFromSprint) words.push(this.translate.instant('TASK_VIEWS.GANTT.SPRINT_DATES'));
		else if (span.startFromSprint) words.push(this.translate.instant('TASK_VIEWS.GANTT.START_FROM_SPRINT'));
		else if (span.endFromSprint) words.push(this.translate.instant('TASK_VIEWS.GANTT.END_FROM_SPRINT'));
		if (span.invalid) words.push(this.translate.instant('TASK_VIEWS.TIMELINE.INVALID_RANGE'));
		if (overdue) words.push(this.translate.instant('TASK_VIEWS.TIMELINE.OVERDUE'));
		const reference = taskReferenceOf(task);
		return `${reference ? reference + ' ' : ''}${task.title ?? ''}\n${words.join(' · ')}`;
	}

	/** Two days as numbers (14.12–18.12.2026): the same in every language. */
	private dayRange(start: number, end: number): string {
		const a = dateOfDayNumber(start);
		const b = dateOfDayNumber(end);
		if (start === end) return formatDate(b, 'd.MM.y', this.locale);
		return `${formatDate(a, a.getFullYear() === b.getFullYear() ? 'd.MM' : 'd.MM.y', this.locale)}–${formatDate(b, 'd.MM.y', this.locale)}`;
	}

	private sprintDates(sprint: IOrganizationSprint): string {
		if (!sprint.startDate || !sprint.endDate) return '';
		return `${formatDate(sprint.startDate, 'd.MM', this.locale)}–${formatDate(sprint.endDate, 'd.MM.y', this.locale)}`;
	}

	/** A date in the language chosen in the app, when Angular has its locale data; else in the app's locale. */
	private format(date: Date, format: string): string {
		const language = this.language();
		if (language && language !== this.locale) {
			try {
				return formatDate(date, format, language);
			} catch {
				// No locale data registered for the language: the app's locale below.
			}
		}
		return formatDate(date, format, this.locale);
	}
}
