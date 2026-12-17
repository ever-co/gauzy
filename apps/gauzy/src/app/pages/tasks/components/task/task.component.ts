import { Component, OnDestroy, OnInit, ChangeDetectionStrategy, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { combineLatest, firstValueFrom, fromEvent, merge, Observable, Subject, timer } from 'rxjs';
import { debounceTime, filter, first, tap } from 'rxjs/operators';
import { TranslateService } from '@ngx-translate/core';
import { Cell } from 'angular2-smart-table';
import { NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	ErrorHandlingService,
	MyTasksStoreService,
	ServerDataSource,
	Store,
	TasksStoreService,
	TaskTrashService,
	TeamTasksStoreService,
	GenericFavoriteService
} from '@gauzy/ui-core/core';
import {
	AddTaskDialogComponent,
	ALL_PROJECT_SELECTED,
	AssignedToComponent,
	CreatedByUserComponent,
	CreatedAtComponent,
	DateViewComponent,
	DeleteConfirmationComponent,
	EmployeesMergedTeamsComponent,
	HashNumberPipe,
	InputFilterComponent,
	IPaginationBase,
	IRecordViewSection,
	IRecordViewStatus,
	NotesWithTagsComponent,
	OrganizationTeamFilterComponent,
	PaginationFilterBaseComponent,
	ProjectComponent,
	StatusViewComponent,
	TaskStatusFilterComponent
} from '@gauzy/ui-core/shared';
import {
	ComponentLayoutStyleEnum,
	ID,
	IOrganization,
	IOrganizationProject,
	ISelectedEmployee,
	ITask,
	PermissionsEnum,
	TaskListTypeEnum,
	IFavorite,
	BaseEntityEnum
} from '@gauzy/contracts';
import { API_PREFIX, ComponentEnum, distinctUntilChange } from '@gauzy/ui-core/common';
import { MyTaskDialogComponent } from './../my-task-dialog/my-task-dialog.component';
import { TeamTaskDialogComponent } from '../team-task-dialog/team-task-dialog.component';
import { buildTaskViewSections, taskStatusOf } from '../task-view/task-view-sections';
import { TaskListSource } from './task-list.source';

/** The largest page the API serves: its `take` is at most 100. */
const MAX_PAGE_SIZE = 100;

/** [GARD] How often My Tasks reads its tasks again by itself. */
const MY_TASKS_REFRESH_MS = 60_000;

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ngx-tasks',
	templateUrl: './task.component.html',
	styleUrls: ['task.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class TaskComponent extends PaginationFilterBaseComponent implements OnInit, OnDestroy {
	private _refresh$: Subject<boolean> = new Subject();
	private _tasks: ITask[] = [];
	/** Numbers each read of the list as it starts, so that a read others have overtaken no longer writes the list. */
	private _readSeq = 0;
	/** The number taken by the last new list (another organization, project, team or layout). */
	private _resetAt = 0;
	/** The read number at the last new list of another organization, employee, project, team or filter (not a layout). */
	private _contextResetAt = 0;
	/** The number taken by the latest read in place of the card grid. */
	private _shownReadAt = 0;
	/** The read that turned the loading state on: it turns it off, or a read in place that covers it does. */
	private _loadingRead = 0;
	/**
	 * Card grid pages that answered while a read in place covered them: kept until that read succeeds, and put back
	 * in their place if it fails.
	 */
	private _coveredPages: { read: number; page: number; size: number; rows: ITask[]; count: number; failed?: boolean }[] =
		[];
	/** The reads in place of the card grid still under way. */
	private readonly _pendingShownReads = new Set<number>();
	/** The number taken by the latest read in place that wrote the list: the pages read before it are its own. */
	private _appliedShownRead = 0;
	settingsSmartTable: object;
	loading: boolean = false;
	disableButton: boolean = true;
	smartTableSource: ServerDataSource;
	availableTasks$: Observable<ITask[]>;
	tasks$: Observable<ITask[]> = this._taskStore.tasks$;
	myTasks$: Observable<ITask[]> = this._myTaskStore.myTasks$;
	teamTasks$: Observable<ITask[]> = this._teamTaskStore.tasks$;
	selectedTask: ITask;

	/*
	 * Read-only View: a quick look in the right-side drawer; the drawer's expand
	 * icon opens the task's own full-width page (TaskViewPageComponent). One
	 * wiring serves all three task pages (dashboard / me / team) — they share
	 * this component and toolbar.
	 */
	viewedTask: ITask;
	viewSections: IRecordViewSection[] = [];
	/** Shared by the drawer header's lozenge and the Details status row. */
	viewStatus: IRecordViewStatus;

	viewComponentName: ComponentEnum;
	dataLayoutStyle = ComponentLayoutStyleEnum.TABLE;
	componentLayoutStyleEnum = ComponentLayoutStyleEnum;
	public organization: IOrganization;
	viewMode: TaskListTypeEnum = TaskListTypeEnum.GRID;
	taskListTypeEnum = TaskListTypeEnum;
	defaultProject = ALL_PROJECT_SELECTED;
	taskSubject$: Subject<boolean> = this.subject$;
	selectedEmployee: ISelectedEmployee;
	selectedEmployeeId: ID;
	selectedProject: IOrganizationProject;
	selectedTeamIds: string[] = [];
	public favoriteTasks: IFavorite[] = [];
	/** Whether the platform keeps a trash for the organization's tasks (`GAUZY_TASK_TRASH_ENABLED`): the header links it. */
	public hasTrash = false;
	private readonly _taskTrash = inject(TaskTrashService);

	constructor(
		private readonly dialogService: NbDialogService,
		private readonly _taskStore: TasksStoreService,
		private readonly _myTaskStore: MyTasksStoreService,
		private readonly _teamTaskStore: TeamTasksStoreService,
		public readonly translateService: TranslateService,
		private readonly _router: Router,
		private readonly _activatedRoute: ActivatedRoute,
		private readonly _store: Store,
		private readonly route: ActivatedRoute,
		private readonly httpClient: HttpClient,
		private readonly _errorHandlingService: ErrorHandlingService,
		private readonly _hashNumberPipe: HashNumberPipe,
		private readonly genericFavoriteService: GenericFavoriteService
	) {
		super(translateService);
		this.initTasks();
		this.setView();
	}

	/**
	 * If, default project is selected from header
	 *
	 * @returns
	 */
	get isDefaultProject() {
		if (this.selectedProject) {
			return this.selectedProject.id === this.defaultProject.id;
		}
		return true;
	}

	/**
	 * return store instance as per page
	 */
	get storeInstance() {
		if (this.isTasksPage()) {
			return this._taskStore;
		} else if (this.isMyTasksPage()) {
			return this._myTaskStore;
		} else if (this.isTeamTaskPage()) {
			return this._teamTaskStore;
		}
	}

	private initTasks(): void {
		const path = this._activatedRoute.snapshot.url[0].path;
		if (path === 'me') {
			this.viewComponentName = ComponentEnum.MY_TASKS;
			this.availableTasks$ = this.myTasks$;
			return;
		}
		if (path === 'team') {
			this.viewComponentName = ComponentEnum.TEAM_TASKS;
			this.availableTasks$ = this.teamTasks$;
			return;
		}
		this.viewComponentName = ComponentEnum.ALL_TASKS;
		this.availableTasks$ = this.tasks$;
		return;
	}

	private _applyTranslationOnSmartTable() {
		this.translateService.onLangChange
			.pipe(
				tap(() => this._loadSmartTableSettings()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	private _loadSmartTableSettings() {
		const pagination: IPaginationBase = this.getPagination();
		this.settingsSmartTable = {
			actions: false,
			selectedRowIndex: -1,
			// The table rebuilds its rows each time it reads its page, which drops its own highlight: the selected
			// task keeps it by id, so a task read again in place stays highlighted.
			rowClassFunction: (row: { getData: () => ITask }) =>
				this.selectedTask && row.getData()?.id === this.selectedTask.id ? 'selected' : '',
			pager: {
				display: false,
				perPage: pagination ? pagination.itemsPerPage : 10
			},
			noDataMessage: this.getTranslation('SM_TABLE.NO_DATA.TASK'),
			columns: {
				taskNumber: {
					title: this.getTranslation('TASKS_PAGE.TASK_ID'),
					type: 'string',
					// Fixed so values like #GAU-7777 fit on one line; the nowrap
					// itself is a scoped rule in task.component.scss.
					width: '90px',
					filter: {
						type: 'custom',
						component: InputFilterComponent
					},
					filterFunction: (prefix: string) => {
						this.setFilter({ field: 'prefix', search: prefix });
					},
					valuePrepareFunction: (value: string, cell: Cell) => {
						return this._hashNumberPipe.transform(value);
					}
				},
				parent: {
					title: this.getTranslation('TASKS_PAGE.PARENT_TASK'),
					type: 'string',
					width: '10%',
					filter: {
						type: 'custom',
						component: InputFilterComponent
					},
					filterFunction: (prefix: string) => {
						this.setFilter({ field: 'parent.prefix', search: prefix });
					},
					valuePrepareFunction: (value: ITask, cell: Cell) => {
						const parentTaskNumber = cell.getRow().getData()?.parent?.taskNumber;
						if (!parentTaskNumber) return '-';
						return this._hashNumberPipe.transform(parentTaskNumber);
					}
				},
				description: {
					title: this.getTranslation('TASKS_PAGE.TASKS_TITLE'),
					type: 'custom',
					width: '25%',
					class: 'align-row',
					renderComponent: NotesWithTagsComponent,
					componentInitFunction: (instance: NotesWithTagsComponent, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					},
					filter: {
						type: 'custom',
						component: InputFilterComponent
					},
					filterFunction: (value) => {
						this.setFilter({ field: 'title', search: value });
					}
				},
				project: {
					title: this.getTranslation('TASKS_PAGE.TASKS_PROJECT'),
					type: 'custom',
					isFilterable: false,
					renderComponent: ProjectComponent,
					componentInitFunction: (instance: ProjectComponent, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					}
				},
				createdAt: {
					title: this.getTranslation('SM_TABLE.CREATED_AT'),
					type: 'custom',
					// One of the few columns that declared no width, so `table-layout:
					// auto` sized it against neighbours that demand far more min-content
					// room (Project's logo + name, Creator's avatar + name, the Members
					// people list) and it came out narrower than its own header. The
					// content is a fixed-width formatted date rather than a share of the
					// table, so this is px like `taskNumber` above, not a percentage:
					// enough for "Created At" plus its sort arrow on one line at the
					// header token size, with the `ll` date sitting under it.
					width: '110px',
					isFilterable: false,
					renderComponent: CreatedAtComponent,
					componentInitFunction: (instance: CreatedAtComponent, cell: Cell) => {
						instance.value = cell.getValue();
					}
				},
				createdByUser: {
					title: this.getTranslation('TASKS_PAGE.TASKS_CREATOR'),
					type: 'custom',
					renderComponent: CreatedByUserComponent<ITask>,
					componentInitFunction: (instance: CreatedByUserComponent<ITask>, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					},
					filter: {
						type: 'custom',
						component: InputFilterComponent
					},
					filterFunction: (value: string) => {
						this.setFilter({
							field: 'createdByUser.firstName',
							search: value
						});
					}
				},
				...this.getColumnsByPage(),
				dueDate: {
					title: this.getTranslation('TASKS_PAGE.DUE_DATE'),
					type: 'custom',
					filter: {
						type: 'custom',
						component: InputFilterComponent
					},
					filterFunction: (value) => {
						this.setFilter({ field: 'dueDate', search: value });
					},
					renderComponent: DateViewComponent,
					componentInitFunction: (instance: DateViewComponent, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					}
				},
				status: {
					title: this.getTranslation('TASKS_PAGE.TASKS_STATUS'),
					type: 'custom',
					width: '10%',
					renderComponent: StatusViewComponent,
					componentInitFunction: (instance: StatusViewComponent, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					},
					filter: {
						type: 'custom',
						component: TaskStatusFilterComponent
					},
					filterFunction: (value) => {
						this.setFilter({ field: 'status', search: value?.name });
					}
				}
			}
		};
	}

	private getColumnsByPage() {
		if (this.isTasksPage()) {
			return {
				employeesMergedTeams: {
					title:
						this.getTranslation('TASKS_PAGE.TASK_MEMBERS') +
						'/' +
						this.getTranslation('TASKS_PAGE.TASK_TEAMS'),
					type: 'custom',
					isFilterable: false,
					// [GARD] Built in the browser (members and teams): the API cannot sort by it.
					isSortable: false,
					renderComponent: EmployeesMergedTeamsComponent,
					componentInitFunction: (instance: EmployeesMergedTeamsComponent, cell: Cell) => {
						instance.value = cell.getRawValue();
						instance.rowData = cell.getRow().getData();
					}
				}
			};
		} else if (this.isMyTasksPage()) {
			return {
				assignTo: {
					title: this.getTranslation('TASKS_PAGE.TASK_ASSIGNED_TO'),
					type: 'custom',
					isFilterable: false,
					// [GARD] Built in the browser (team names): the API cannot sort by it.
					isSortable: false,
					renderComponent: AssignedToComponent,
					componentInitFunction: (instance: AssignedToComponent, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					}
				}
			};
		} else if (this.isTeamTaskPage()) {
			return {
				assignTo: {
					title: this.getTranslation('TASKS_PAGE.TASK_ASSIGNED_TO'),
					type: 'custom',
					width: '12%',
					// [GARD] Built in the browser (team names): the API cannot sort by it.
					isSortable: false,
					renderComponent: AssignedToComponent,
					componentInitFunction: (instance: AssignedToComponent, cell: Cell) => {
						instance.value = cell.getValue();
						instance.rowData = cell.getRow().getData();
					},
					filter: {
						type: 'custom',
						component: OrganizationTeamFilterComponent
					},
					filterFunction: (value) => {
						this.setFilter({
							field: 'teams',
							search: value ? [value.id] : []
						});
					}
				}
			};
		} else {
			return {};
		}
	}

	ngOnInit() {
		this._loadSmartTableSettings();
		this._applyTranslationOnSmartTable();
		this.taskSubject$
			.pipe(
				debounceTime(400),
				tap(() => this.clearItem()),
				tap(() => this.getTasks()),
				untilDestroyed(this)
			)
			.subscribe();
		this.pagination$
			.pipe(
				debounceTime(100),
				distinctUntilChange(),
				tap(() => this.taskSubject$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
		const storeOrganization$ = this._store.selectedOrganization$;
		const storeEmployee$ = this._store.selectedEmployee$;
		const storeProject$ = this._store.selectedProject$;
		const storeTeam$ = this._store.selectedTeam$;
		combineLatest([storeOrganization$, storeEmployee$, storeProject$, storeTeam$])
			.pipe(
				distinctUntilChange(),
				filter(([organization]) => !!organization),
				tap(([organization, employee, project, team]) => {
					if (this.organization?.id !== organization.id) this.hasTrash = false;
					this.organization = organization;
					// Only the answer for the organization still selected shows the link: a slower one for the previous
					// organization changes nothing.
					void this._taskTrash
						.isEnabledOrFalse(organization.id, organization.tenantId)
						.then((hasTrash) => {
							if (this.organization?.id === organization.id) this.hasTrash = hasTrash;
						});
					this.selectedEmployeeId = employee?.id || null;
					this.selectedProject = project;
					this.selectedTeamIds = team?.id ? [team.id] : [];
					this.viewMode = project?.taskListType || TaskListTypeEnum.GRID;
				}),
				tap(() => this._startNewList()),
				tap(() => this._refresh$.next(true)),
				tap(() => this.taskSubject$.next(true)),
				tap(() => this.loadFavoriteTasks()),
				untilDestroyed(this)
			)
			.subscribe();
		this.route.queryParamMap
			.pipe(
				filter((params) => !!params && params.get('openAddDialog') === 'true'),
				debounceTime(1000),
				tap(() => this.createTaskDialog()),
				untilDestroyed(this)
			)
			.subscribe();
		this._refresh$
			.pipe(
				filter(() => this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => this.refreshPagination()),
				tap(() => (this._tasks = [])),
				untilDestroyed(this)
			)
			.subscribe();
		this._refreshMyTasksByItself();
	}

	/**
	 * [GARD] My Tasks keeps itself up to date: every minute, and when the browser tab is shown again, the tasks on
	 * screen are read again in place (the page, the selection and the open drawer stay), so a task someone else assigns
	 * shows without reloading the page. Nothing is read while the tab is hidden or a read is still under way.
	 */
	private _refreshMyTasksByItself(): void {
		if (!this.isMyTasksPage()) {
			return;
		}
		const shown = fromEvent(document, 'visibilitychange').pipe(filter(() => document.visibilityState === 'visible'));
		merge(timer(MY_TASKS_REFRESH_MS, MY_TASKS_REFRESH_MS), shown)
			.pipe(
				filter(() => document.visibilityState === 'visible' && !this.loading && !!this.smartTableSource),
				tap(() => void this._reloadShownTasks()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	setView() {
		this._store
			.componentLayout$(this.viewComponentName)
			.pipe(
				distinctUntilChange(),
				tap((componentLayout) => (this.dataLayoutStyle = componentLayout)),
				tap(() => this.refreshPagination()),
				// The same organization, employee, project, team and filters: the table may read the card grid's source
				tap(() => this._startNewList(false)),
				filter((componentLayout) => componentLayout === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => (this._tasks = [])),
				tap(() => this.taskSubject$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/*
	 * Register Smart Table Source Config
	 */
	setSmartTableSource() {
		if (!this.organization) {
			return;
		}

		this.loading = true;

		const read = ++this._readSeq;
		this._loadingRead = read;
		const source: ServerDataSource = new TaskListSource(this.httpClient, {
			...this._taskSourceConf(),
			finalize: (error?: unknown) => {
				// A source the page has replaced since (another page, filter or layout) no longer writes the list.
				if (source !== this.smartTableSource) {
					return;
				}
				// Another organization, employee, project, team or filter has started a new list since: in every layout, a
				// read of the list before it no longer writes it. Its own read follows once the selection settles.
				if (read <= this._contextResetAt) {
					return;
				}
				// The card grid adds each page it reads to the ones shown, so its page reads give way to a new list and to
				// the reads in place. Every other layout shows the one page its source has just read, whenever the source
				// was made: a switch from the card grid on its first page makes no new source, and the table then reads
				// the card grid's.
				if (this.dataLayoutStyle === this.componentLayoutStyleEnum.CARDS_GRID) {
					// A new list (another organization, project, team, layout or filter) has started since.
					if (read <= this._resetAt) {
						return;
					}
					// A read in place that started after this page read and already wrote the list has shown its page: this
					// answer has nothing to add.
					if (read < this._appliedShownRead) {
						return;
					}
					// One still under way covers the page: the page's answer (or its failure) waits, in case that read fails.
					if (read < this._shownReadAt) {
						const { page, perPage } = source.getPaging();
						this._coveredPages.push(
							error
								? { read, page, size: perPage, rows: [], count: null, failed: true }
								: { read, page, size: perPage, rows: source.getData(), count: source.count() }
						);
						return;
					}
				}
				if (read === this._loadingRead) {
					this.loading = false;
				}
				// A failed read keeps what the list shows (the source still holds its previous answer), and is reported
				// once, here.
				if (error) {
					this._errorHandlingService.handleError(error);
					return;
				}
				// The card grid adds each page it reads to the ones shown; the table and the sprint view show one page.
				if (this.dataLayoutStyle === this.componentLayoutStyleEnum.CARDS_GRID) {
					this._tasks.push(...source.getData());
				} else {
					this._tasks = source.getData();
				}
				this.storeInstance.loadAllTasks(this._tasks);
				this.setPagination({
					...this.getPagination(),
					totalItems: source.count()
				});
				this._followReadTasks();
			}
		});
		this.smartTableSource = source;
	}

	/**
	 * Starts a new list (another organization, employee, project, team, layout or filter): reads still under way no
	 * longer write it.
	 *
	 * @param newContext - false for a layout switch alone: the table may then read the source the card grid read with,
	 * so only the card grid's own reads give way.
	 */
	private _startNewList(newContext = true): void {
		this._resetAt = ++this._readSeq;
		if (newContext) {
			this._contextResetAt = this._resetAt;
		}
		this._coveredPages = [];
		this._pendingShownReads.clear();
	}

	/** A column filter starts a new list: a read in place still under way must not put unfiltered rows back. */
	protected override setFilter(filter: { field: string; search: unknown }, doEmit = true): void {
		this._startNewList();
		super.setFilter(filter, doEmit);
	}

	/**
	 * How the list reads its tasks: the page's endpoint, the relations it shows and the active filters.
	 */
	private _taskSourceConf() {
		const { tenantId } = this._store.user;
		const { id: organizationId } = this.organization;

		return {
			...(this.viewComponentName === ComponentEnum.ALL_TASKS
				? { endPoint: `${API_PREFIX}/tasks/pagination` }
				: {}),
			...(this.viewComponentName === ComponentEnum.TEAM_TASKS ? { endPoint: `${API_PREFIX}/tasks/team` } : {}),
			...(this.viewComponentName === ComponentEnum.MY_TASKS ? { endPoint: `${API_PREFIX}/tasks/me` } : {}),
			relations: [
				'members',
				'members.user',
				'project',
				'parent',
				'modules',
				'tags',
				'teams',
				'teams.members',
				'teams.members.employee',
				'teams.members.employee.user',
				'createdByUser',
				'organizationSprint',
				'taskStatus',
				'taskSize',
				'taskPriority'
			],
			join: {
				alias: 'task',
				leftJoin: {
					members: 'task.members',
					user: 'members.user'
				}
			},
			where: {
				organizationId,
				tenantId,
				...(this.selectedProject && this.selectedProject.id
					? {
							...(this.viewMode === TaskListTypeEnum.SPRINT
								? {
										organizationSprintId: null
								  }
								: {}),
							projectId: this.selectedProject.id
					  }
					: {}),
				...(this.selectedEmployeeId
					? {
							members: {
								id: this.selectedEmployeeId
							}
					  }
					: {}),
				...(this.selectedTeamIds ? { teams: this.selectedTeamIds } : {}),
				...(this.filters.where ? this.filters.where : {})
			},
			resultMap: (task: ITask) => {
				return Object.assign({}, task, {
					employees: task.members ? task.members : undefined,
					assignTo: this._teamTaskStore._getTeamNames(task),
					employeesMergedTeams: [task.members, task.teams]
				});
			}
		};
	}

	async getTasks() {
		if (!this.organization) {
			return;
		}
		try {
			this.setSmartTableSource();

			const { activePage, itemsPerPage } = this.pagination;
			this.smartTableSource.setPaging(activePage, itemsPerPage, false);
			if (
				this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID ||
				this.viewMode === TaskListTypeEnum.SPRINT
			) {
				// A failed read is reported once, by the source's `finalize`, which also sets the total of a read that
				// writes the list: a failed or replaced read keeps the total shown (a new source counts 0 until it reads).
				await this.smartTableSource.getElements().catch(() => undefined);
			}
		} catch (error) {
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 * Reads the tasks on screen again after one of them was added, saved, duplicated or deleted, without the loading
	 * state that covers the whole card. The table keeps its page, the card grid keeps the pages already scrolled
	 * through, and the selection and the open drawer stay on their task with its new values. A first read, a page
	 * change and a filter change still go through `getTasks()`, with the loading state.
	 */
	private async _reloadShownTasks(): Promise<void> {
		if (!this.organization || !this.smartTableSource) {
			return;
		}

		// The table and the sprint view read their page again through their own source: same page, its `finalize` puts
		// the rows, the selection and the drawer in place, and the pager follows the source's new count.
		if (this.dataLayoutStyle !== ComponentLayoutStyleEnum.CARDS_GRID) {
			this.smartTableSource.refresh();
			return;
		}

		// The card grid holds every page scrolled through so far, so they are all read again: a task that moved up after
		// a delete fills the gap, and the next scroll skips nothing. A page read still under way is covered by this read
		// (it waits, in case this read fails); one that starts after it is kept after the pages read again.
		const read = ++this._readSeq;
		this._shownReadAt = read;
		this._pendingShownReads.add(read);
		const { activePage, itemsPerPage } = this.getPagination();
		const covered = activePage * itemsPerPage;
		// The rows a page read adds from now on come after the ones shown now, even when a page before them is still
		// under way and was never added: they are kept after the pages read again.
		const shownNow = Math.min(this._tasks.length, covered);
		// No read asks for more than the API's largest page: whole pages of the list, at most `MAX_PAGE_SIZE` tasks.
		const size = Math.max(itemsPerPage, Math.floor(MAX_PAGE_SIZE / itemsPerPage) * itemsPerPage);
		const sources = Array.from({ length: Math.ceil(covered / size) }, (_, index) => {
			const source = new ServerDataSource(this.httpClient, this._taskSourceConf());
			source.setPaging(index + 1, size, false);
			return source;
		});
		try {
			const pages: ITask[][] = await Promise.all(sources.map((source) => source.getElements()));
			this._pendingShownReads.delete(read);
			// A new list, or a newer read in place, has taken over since.
			if (read <= this._resetAt || read !== this._shownReadAt) {
				return;
			}
			this._tasks = [...pages.flat().slice(0, covered), ...this._tasks.slice(shownNow)];
			this._appliedShownRead = read;
			this._coveredPages = [];
			this.storeInstance.loadAllTasks(this._tasks);
			this.setPagination({
				...this.getPagination(),
				totalItems: sources[0].count()
			});
			// A page read it covers had turned the loading state on: this read answers for it.
			if (this._loadingRead < read) {
				this.loading = false;
			}
			this._followReadTasks();
		} catch (error) {
			this._pendingShownReads.delete(read);
			if (read > this._resetAt && read === this._shownReadAt) {
				this._putBackCoveredPages();
			}
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 * After the latest read in place failed, the pages it covered are as they were. An earlier read in place still under
	 * way becomes the latest and keeps the pages it covers, and the pages a read in place already wrote stay its own;
	 * every other covered page is released: a page read still under way writes the list when it answers, one that
	 * already answered goes back in its place, and a covered page read that failed lets go of the loading state it
	 * turned on.
	 */
	private _putBackCoveredPages(): void {
		this._shownReadAt = Math.max(this._appliedShownRead, ...this._pendingShownReads);
		const pages = this._coveredPages.filter(({ read }) => read > this._shownReadAt && read > this._resetAt);
		this._coveredPages = this._coveredPages.filter((page) => !pages.includes(page));
		if (pages.some(({ read }) => read === this._loadingRead)) {
			this.loading = false;
		}
		const answered = pages.filter(({ failed }) => !failed).sort((a, b) => a.page - b.page);
		if (!answered.length) {
			return;
		}
		for (const { page, size, rows } of answered) {
			this._tasks.splice((page - 1) * size, 0, ...rows);
		}
		this.storeInstance.loadAllTasks(this._tasks);
		this.setPagination({
			...this.getPagination(),
			totalItems: answered[answered.length - 1].count
		});
		this._followReadTasks();
	}

	/**
	 * After a read, the selection and the drawer follow their task to the object just read, so they show its new
	 * values. A task the list no longer holds (deleted, or no longer matching the filters) lets go of both.
	 */
	private _followReadTasks(): void {
		if (this.selectedTask) {
			const selected = this._tasks.find(({ id }) => id === this.selectedTask.id);
			this.selectTask({ isSelected: !!selected, data: selected ?? null });
		}
		if (this.viewedTask) {
			const viewed = this._tasks.find(({ id }) => id === this.viewedTask.id);
			if (viewed) {
				this._showInView(viewed);
			} else {
				this.closeView();
			}
		}
	}

	async createTaskDialog() {
		let dialog;
		if (this.isTasksPage()) {
			dialog = this.dialogService.open(AddTaskDialogComponent, {
				context: {}
			});
		} else if (this.isMyTasksPage()) {
			dialog = this.dialogService.open(MyTaskDialogComponent, {
				context: {}
			});
		} else if (this.isTeamTaskPage()) {
			dialog = this.dialogService.open(TeamTaskDialogComponent, {
				context: {}
			});
		}
		if (dialog) {
			const data: any = await firstValueFrom(dialog.onClose.pipe(first()));
			if (data) {
				const { estimateDays, estimateHours, estimateMinutes } = data;
				const estimate = estimateDays * 24 * 60 * 60 + estimateHours * 60 * 60 + estimateMinutes * 60;

				estimate ? (data.estimate = estimate) : (data.estimate = null);

				const { tenantId } = this._store.user;
				const { id: organizationId } = this.organization;
				const payload = Object.assign(data, {
					organizationId,
					tenantId
				});
				this.storeInstance
					.createTask(payload)
					.pipe(
						// Only the tasks on screen are read again: the page, the selection and the drawer stay.
						tap(() => void this._reloadShownTasks()),
						untilDestroyed(this)
					)
					.subscribe();
			}
		}
	}

	async editTaskDialog(selectedItem?: ITask) {
		if (selectedItem) {
			this.selectTask({
				isSelected: true,
				data: selectedItem
			});
		}
		// A drawer showing another task than the one edited no longer matches the selection. One showing this task
		// stays open and takes the saved values.
		if (this.viewedTask && this.viewedTask.id !== this.selectedTask?.id) {
			this.closeView();
		}
		let dialog;
		if (this.isTasksPage()) {
			dialog = this.dialogService.open(AddTaskDialogComponent, {
				context: {
					selectedTask: this.selectedTask
				}
			});
		} else if (this.isMyTasksPage()) {
			dialog = this.dialogService.open(MyTaskDialogComponent, {
				context: {
					selectedTask: this.selectedTask
				}
			});
		} else if (this.isTeamTaskPage()) {
			dialog = this.dialogService.open(TeamTaskDialogComponent, {
				context: {
					selectedTask: this.selectedTask
				}
			});
		}
		if (dialog) {
			const data: any = await firstValueFrom(dialog.onClose.pipe(first()));

			if (data) {
				const { estimateDays, estimateHours, estimateMinutes } = data;

				const estimate = estimateDays * 24 * 60 * 60 + estimateHours * 60 * 60 + estimateMinutes * 60;

				estimate ? (data.estimate = estimate) : (data.estimate = null);

				const { tenantId } = this._store.user;
				const { id: organizationId } = this.organization;
				const payload = Object.assign(data, {
					organizationId,
					tenantId
				});

				this.storeInstance
					.editTask({ ...payload, id: this.selectedTask.id })
					.pipe(
						// Only the tasks on screen are read again: the page, the selection and the drawer stay.
						tap(() => void this._reloadShownTasks()),
						untilDestroyed(this)
					)
					.subscribe();
			}
		}
	}

	async duplicateTaskDialog(selectedItem?: ITask) {
		if (selectedItem) {
			this.selectTask({
				isSelected: true,
				data: selectedItem
			});
		}
		let dialog;
		if (this.isTasksPage()) {
			dialog = this.dialogService.open(AddTaskDialogComponent, {
				context: {
					// Without the id the dialog reads this as a new task, not as an edit of the original.
					selectedTask: { ...this.selectedTask, id: undefined }
				}
			});
		} else if (this.isMyTasksPage()) {
			const selectedTask: ITask = Object.assign({}, this.selectedTask);
			// while duplicate my task, default selected employee should be logged in employee
			selectedTask.members = null;
			dialog = this.dialogService.open(MyTaskDialogComponent, {
				context: {
					selectedTask: selectedTask
				}
			});
		} else if (this.isTeamTaskPage()) {
			dialog = this.dialogService.open(TeamTaskDialogComponent, {
				context: {
					selectedTask: this.selectedTask
				}
			});
		}
		if (dialog) {
			const data: any = await firstValueFrom(dialog.onClose.pipe(first()));

			if (data) {
				const { estimateDays, estimateHours, estimateMinutes } = data;
				const estimate = estimateDays * 24 * 60 * 60 + estimateHours * 60 * 60 + estimateMinutes * 60;

				estimate ? (data.estimate = estimate) : (data.estimate = null);

				const { tenantId } = this._store.user;
				const { id: organizationId } = this.organization;
				const payload = Object.assign(data, {
					organizationId,
					tenantId
				});
				this.storeInstance
					.createTask(payload)
					.pipe(
						// Only the tasks on screen are read again: the page, the selection and the drawer stay.
						tap(() => void this._reloadShownTasks()),
						untilDestroyed(this)
					)
					.subscribe();
			}
		}
	}

	async deleteTask(selectedItem?: ITask) {
		if (selectedItem) {
			this.selectTask({
				isSelected: true,
				data: selectedItem
			});
		}
		const result = await firstValueFrom(this.dialogService.open(DeleteConfirmationComponent).onClose.pipe(first()));
		if (result) {
			this.storeInstance
				.delete(this.selectedTask.id)
				.pipe(
					// Only the tasks on screen are read again: the page, the selection and the drawer stay.
					tap(() => void this._reloadShownTasks()),
					untilDestroyed(this)
				)
				.subscribe();
		}
	}

	selectTask({ isSelected, data }) {
		this.disableButton = !isSelected;
		this.selectedTask = isSelected ? data : null;
	}

	/** Drawer heading follows the page flavour (dashboard / me / team). */
	get viewHeadingKey(): string {
		if (this.isMyTasksPage()) {
			return 'TASKS_PAGE.MY_TASK_HEADER';
		}
		if (this.isTeamTaskPage()) {
			return 'TASKS_PAGE.TEAM_TASKS_HEADER';
		}
		return 'TASKS_PAGE.HEADER';
	}

	/**
	 * Opens the read-only View of a task in the right-side drawer.
	 *
	 * @param selectedItem - Row the action was invoked from, when it came from the grid.
	 */
	viewTask(selectedItem?: ITask): void {
		if (selectedItem) {
			this.selectTask({ isSelected: true, data: selectedItem });
		}

		const task = selectedItem ?? this.selectedTask;
		if (!task) {
			return;
		}

		this._showInView(task);
	}

	/** Shows the task in the drawer: its header status and its sections. */
	private _showInView(task: ITask): void {
		this.viewStatus = taskStatusOf(task);
		this.viewSections = buildTaskViewSections(task, {
			translate: (key) => this.getTranslation(key),
			hash: (value) => this._hashNumberPipe.transform(value)
		});
		this.viewedTask = task;
	}

	closeView(): void {
		this.viewedTask = null;
	}

	isTasksPage() {
		return this.viewComponentName === ComponentEnum.ALL_TASKS;
	}

	isMyTasksPage() {
		return this.viewComponentName === ComponentEnum.MY_TASKS;
	}

	isTeamTaskPage() {
		return this.viewComponentName === ComponentEnum.TEAM_TASKS;
	}

	/**
	 * Open task settings page for a specific project.
	 *
	 * @param selectedProject - The project for which the task settings page should be opened.
	 */
	openTasksSettings(selectedProject: IOrganizationProject): void {
		if (
			this.isDefaultProject ||
			!this._store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_PROJECT_EDIT)
		) {
			return;
		}

		this._router.navigate(['/pages/tasks/settings', selectedProject.id], {
			state: selectedProject
		});
	}

	/*
	 * Clear selected item
	 */
	clearItem() {
		// The list is about to be reloaded, so whatever the drawer is showing is
		// about to go stale — close it rather than leave a detached record open.
		this.closeView();
		this.selectTask({
			isSelected: false,
			data: null
		});
	}

	ngOnDestroy(): void {}

	/**
	 * Loads the list of favorite tasks for the current user or all for admin using the generic service.
	 */
	async loadFavoriteTasks() {
		this.favoriteTasks = await this.genericFavoriteService.loadFavorites(
			BaseEntityEnum.Task,
			this.organization,
			this.selectedEmployeeId || this._store.user?.employee?.id
		);
	}

	/**
	 * Handle task favorite toggle event from the new component
	 */
	onTaskFavoriteToggled(_event: { isFavorite: boolean; favorite?: IFavorite }): void {
		// Reload favorites to keep the list in sync
		this.loadFavoriteTasks();
	}
}
