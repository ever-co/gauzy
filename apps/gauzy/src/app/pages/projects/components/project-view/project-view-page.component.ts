import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	HostListener,
	OnDestroy,
	OnInit,
	ViewChild
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { NbDialogService, NbTooltipDirective } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { BehaviorSubject, combineLatest, firstValueFrom } from 'rxjs';
import { distinctUntilChanged, filter, first, map } from 'rxjs/operators';
import { TranslateService } from '@ngx-translate/core';
import * as moment from 'moment-timezone';
import {
	BaseEntityEnum,
	CrudActionEnum,
	FeatureEnum,
	ID,
	IOrganization,
	IOrganizationProject,
	IPagination,
	ITask,
	ITaskStatus,
	PermissionsEnum,
	TaskStatusEnum
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import {
	CommentService,
	ErrorHandlingService,
	OrganizationProjectsService,
	OrganizationProjectStore,
	Store,
	TasksService,
	TimesheetStatisticsService,
	ToastrService
} from '@gauzy/ui-core/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { DocumentLinksPanelComponent } from '@gauzy/plugin-docs-ui';
import {
	AddTaskDialogComponent,
	ArchiveConfirmationComponent,
	HashNumberPipe,
	ProjectModuleMutationComponent,
	IRecordViewSection,
	IRecordViewStatus,
	RecordViewPageState,
	recordViewPageStateOf
} from '@gauzy/ui-core/shared';
import {
	buildTaskViewSections,
	taskStatusOf,
	TASK_VIEW_RELATIONS
} from '../../../tasks/components/task-view/task-view-sections';
import { newTaskStatusOf } from '../../../tasks/components/task-view/task-view-page.utils';
import { IProjectQuickLookCard, ProjectQuickLookComponent } from '../project-quick-look/project-quick-look.component';
import { ProjectDeleteDialogComponent } from './project-delete-dialog/project-delete-dialog.component';
import { ProjectPublicDialogComponent } from './project-public-dialog/project-public-dialog.component';
import {
	initialsOf,
	ITaskProgress,
	ITaskWorker,
	projectWorkedTimeOf,
	scopedTaskStatusesOf,
	taskProgressOf,
	taskWorkersOf
} from './project-view.utils';

/** The windows the page's figures can be read over — the same as the team and employee pages. */
export enum ProjectViewPeriod {
	THIS_WEEK = 'THIS_WEEK',
	THIS_MONTH = 'THIS_MONTH',
	LAST_30_DAYS = 'LAST_30_DAYS'
}

/** The page's tabs, in the manner of Jira's project pages; the open one is in the URL (`?tab=`). */
export type ProjectViewTab = 'overview' | 'board' | 'activity' | 'comments' | 'documents' | 'goals';

const TABS: ProjectViewTab[] = ['overview', 'board', 'activity', 'comments', 'documents', 'goals'];

/** The task dialog's estimate, in the separate fields it asks it in. */
interface ITaskEstimateFields {
	estimateDays?: number | null;
	estimateHours?: number | null;
	estimateMinutes?: number | null;
}

/**
 * What the task dialog answers on Save: the task's fields, its title always set (the form requires it), with the
 * estimate in its separate fields; the page adds the estimate in seconds, the organization and, for an edit, the id.
 */
type TaskDialogResult = Omit<Partial<ITask>, 'title' | 'estimate'> & Pick<ITask, 'title'> & ITaskEstimateFields;

/** Tabs whose figures read over the period, and so show the period switcher. */
const PERIOD_TABS = new Set<ProjectViewTab>(['overview']);

/**
 * A project on its own page, `/pages/organization/projects/view/:id`: what the project list's View
 * button opens. The URL is the project's — bookmark it, share it, reload it. Its body is the project
 * quick look the team and employee pages open in a drawer, laid out as a page, over everyone's time
 * on the project in the chosen period.
 *
 * The page belongs to the organization selected in the header, like the list: a project of another
 * organization reads "not found", and switching the organization reloads the page.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-project-view-page',
	templateUrl: './project-view-page.component.html',
	styleUrls: ['../../../employees/view-employee/view-employee.component.scss', './project-view-page.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class ProjectViewPageComponent extends TranslationBaseComponent implements OnInit, OnDestroy {
	/** The list a project belongs to, for the page's back button. */
	readonly backLink = '/pages/organization/projects';
	readonly periods: ProjectViewPeriod[] = Object.values(ProjectViewPeriod);
	readonly tabs: { id: ProjectViewTab; label: string; icon: string }[] = [
		{ id: 'overview', label: 'PROJECT_VIEW.TABS.OVERVIEW', icon: 'home-outline' },
		{ id: 'board', label: 'PROJECT_VIEW.TABS.BOARD', icon: 'grid-outline' },
		{ id: 'activity', label: 'PROJECT_VIEW.TABS.ACTIVITY', icon: 'list-outline' },
		{ id: 'comments', label: 'PROJECT_VIEW.TABS.COMMENTS', icon: 'message-square-outline' },
		{ id: 'documents', label: 'PROJECT_VIEW.TABS.DOCUMENTS', icon: 'file-text-outline' },
		{ id: 'goals', label: 'PROJECT_VIEW.TABS.GOALS', icon: 'flag-outline' }
	];
	tab: ProjectViewTab = 'overview';

	state: RecordViewPageState = 'loading';
	/** The project as the quick look opens it: its name and logo; the quick look reads the rest. */
	card: IProjectQuickLookCard | null = null;
	/** The project is archived: no list offers it, but its page still opens (from a link, a time log, a task). */
	isArchived = false;
	organization: IOrganization | null = null;

	/** An archive or a delete is being confirmed or saved: the header's actions wait for it. */
	busy = false;
	/** The task dialog is being opened or its task saved: a second press opens no second one. */
	addingTask = false;
	/** The open task is being read for its dialog, or saved: a second press opens no second one. */
	editingTask = false;
	/** The module dialog is open: a second press opens no second one. */
	addingModule = false;
	/** The page is being read again. */
	refreshing = false;
	/** Bumped by a refresh: the board, the activity and the comments read again, keeping what is on screen. */
	reloadKey = 0;
	/** The page covers the screen. */
	isFullScreen = false;
	/** The project on screen, as read. */
	project: IOrganizationProject | null = null;
	/** The viewer manages the project, which lets them edit, archive and delete it. */
	private isManager = false;
	/** The organization's projects by name, to step through. */
	private projects: IOrganizationProject[] = [];
	private projectsSequence = 0;
	/** The page was left: a change still saving must not navigate. */
	private destroyed = false;

	readonly period$ = new BehaviorSubject<ProjectViewPeriod>(ProjectViewPeriod.THIS_WEEK);
	get period(): ProjectViewPeriod {
		return this.period$.getValue();
	}
	set period(value: ProjectViewPeriod) {
		this.period$.next(value);
	}

	/** The Documents, once opened. */
	@ViewChild(DocumentLinksPanelComponent) private readonly documentsPanel?: DocumentLinksPanelComponent;

	/** The Overview, once opened. */
	@ViewChild(ProjectQuickLookComponent) readonly quickLook?: ProjectQuickLookComponent;

	/**
	 * The Overview loads when first opened for the project on screen, then stays mounted behind the other tabs:
	 * it reads every task and the project's time, which a page opened on another tab has no use for.
	 */
	overviewOpened = false;

	/**
	 * The Board loads when first opened, then stays mounted behind the other tabs: a move still saving
	 * when the user leaves it must still reach the Overview when it lands.
	 */
	boardOpened = false;

	/** The Goals load when first opened, then stay mounted, so a dialog still open keeps its list. */
	goalsOpened = false;

	/** The Comments load when first opened, then stay mounted, so a draft survives a look at another tab. */
	commentsOpened = false;
	/** The project's comments, replies included, on the Comments tab; read with the project, kept by the tab. */
	commentCount = 0;
	/** The Comments tab has counted the comments for this project: its count is newer than the first read. */
	private commentCountFromTab = false;

	/** The Documents load when first opened, then stay mounted, so an upload in flight is not cut off. */
	documentsOpened = false;
	/** The project's attached documents, as the Documents tab last counted them. */
	documentCount = 0;
	/** Entity type the Documents tab attaches its links to. */
	readonly documentEntity = BaseEntityEnum.OrganizationProject;

	/**
	 * The task open in the drawer — the quick look the task lists open — named by `?task=<id>`, so it can
	 * be shared and Back closes it. `viewedTaskId` holds the drawer open while the task loads.
	 */
	viewedTaskId: string | null = null;
	viewedTask: ITask | null = null;
	viewSections: IRecordViewSection[] = [];
	viewStatus: IRecordViewStatus | null = null;
	viewState: RecordViewPageState = 'loading';
	/** The open task's time worked against its estimate, once read; `null` until then, or with neither. */
	viewProgress: ITaskProgress | null = null;
	/** The people who worked most on the open task, once read. */
	viewWorkers: ITaskWorker[] = [];

	private projectId: string | null = null;
	/** Bumped by every load; a load that is no longer the latest one when it answers is discarded. */
	private loadSequence = 0;
	private taskSequence = 0;
	private readonly hashNumberPipe = new HashNumberPipe();

	constructor(
		public readonly translateService: TranslateService,
		private readonly route: ActivatedRoute,
		private readonly router: Router,
		private readonly store: Store,
		private readonly projectsService: OrganizationProjectsService,
		private readonly tasksService: TasksService,
		private readonly statisticsService: TimesheetStatisticsService,
		private readonly commentService: CommentService,
		private readonly projectStore: OrganizationProjectStore,
		private readonly dialogService: NbDialogService,
		private readonly toastrService: ToastrService,
		private readonly errorHandlingService: ErrorHandlingService,
		private readonly http: HttpClient,
		private readonly cdr: ChangeDetectorRef
	) {
		super(translateService);
	}

	ngOnInit(): void {
		// The component is reused across `view/:id` navigations, and the page follows the header's
		// organization: either changing reloads.
		const id$ = this.route.paramMap.pipe(
			map((params) => params.get('id')),
			filter((id): id is string => !!id),
			distinctUntilChanged()
		);
		const organization$ = this.store.selectedOrganization$.pipe(
			filter((organization: IOrganization) => !!organization?.id),
			distinctUntilChanged((a: IOrganization, b: IOrganization) => a.id === b.id)
		);
		combineLatest([id$, organization$])
			.pipe(untilDestroyed(this))
			.subscribe(([id, organization]) => {
				const isOtherOrganization = this.organization?.id !== organization.id;
				this.projectId = id;
				this.organization = organization;
				void this.load();
				if (isOtherOrganization) {
					void this.loadProjects();
				}
			});
		// The open tab follows the URL, so a tab can be bookmarked, shared and reached with Back. It is checked
		// again when the feature flags land: they arrive after the page, and gate the Documents tab.
		combineLatest([
			this.route.queryParamMap.pipe(
				map((params) => params.get('tab') as ProjectViewTab),
				distinctUntilChanged()
			),
			this.store.featureOrganizations$,
			this.store.featureTenant$,
			this.store.featureToggles$
		])
			.pipe(untilDestroyed(this))
			.subscribe(([tab]) => this.openTab(TABS.includes(tab) && this.canOpenTab(tab) ? tab : 'overview'));
		// The task drawer follows the URL too, and reloads with the organization.
		combineLatest([this.route.queryParamMap.pipe(map((params) => params.get('task'))), organization$])
			.pipe(
				distinctUntilChanged(([a, orgA], [b, orgB]) => a === b && orgA.id === orgB.id),
				untilDestroyed(this)
			)
			.subscribe(([taskId]) => void this.loadTask(taskId));
		// The estimate is spelled out in the viewer's language.
		this.translateService.onLangChange.pipe(untilDestroyed(this)).subscribe(() => this.showTask(this.viewedTask));
	}

	ngOnDestroy(): void {
		this.destroyed = true;
		this.leaveFullScreen();
	}

	/** Closes the task drawer, dropping `?task=` from the URL in place. */
	closeTask(): void {
		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: { task: null },
			queryParamsHandling: 'merge',
			replaceUrl: true
		});
	}

	/** Loads (or reloads, after an error) the task `?task=` names into the drawer; none closes it. */
	async loadTask(taskId: string | null = this.viewedTaskId): Promise<void> {
		const sequence = ++this.taskSequence;
		this.viewedTaskId = taskId;
		this.viewProgress = null;
		this.viewWorkers = [];
		this.showTask(null);
		if (!taskId) return;
		this.viewState = 'loading';
		try {
			const task = await this.tasksService.getById(taskId, TASK_VIEW_RELATIONS);
			if (sequence !== this.taskSequence) return; // another task (or none) owns the drawer
			if (!task?.id || (task.organizationId && task.organizationId !== this.organization?.id)) {
				throw { status: 404 };
			}
			this.showTask(task);
			this.viewState = 'ready';
			void this.loadTaskProgress(task, sequence);
			void this.loadTaskWorkers(task, sequence);
		} catch (error) {
			if (sequence !== this.taskSequence) return;
			this.viewState = recordViewPageStateOf(error);
		}
	}

	/**
	 * The time worked on the open task, all time, against its estimate — or, without one, against the
	 * project's most-worked task, so the project's tasks are read. A failed read shows no progress.
	 */
	private async loadTaskProgress(task: ITask, sequence: number): Promise<void> {
		const projectId = task.projectId || this.card?.id;
		try {
			const rows = await this.statisticsService.getTasksStatistics({
				organizationId: this.organization?.id,
				tenantId: this.organization?.tenantId,
				...(projectId ? { projectIds: [projectId] } : { taskIds: [task.id] })
			});
			if (sequence !== this.taskSequence) return;
			const seconds = (rows || []).map((row) => Number(row.duration) || 0);
			const row = (rows || []).find((item) => item.id === task.id);
			this.viewProgress = taskProgressOf(Number(row?.duration) || 0, task.estimate, projectWorkedTimeOf(seconds));
		} catch {
			// The drawer stays without progress.
		}
	}

	/**
	 * Who worked most on the open task, all time: each employee's time on it, summed by the server. The
	 * project lets a manager of it see its members' time. A failed read lists no one.
	 */
	private async loadTaskWorkers(task: ITask, sequence: number): Promise<void> {
		const projectId = task.projectId || this.card?.id;
		try {
			const rows = await this.statisticsService.getTaskEmployees({
				organizationId: this.organization?.id,
				tenantId: this.organization?.tenantId,
				taskIds: [task.id],
				...(projectId ? { projectIds: [projectId] } : {})
			});
			if (sequence !== this.taskSequence) return;
			this.viewWorkers = taskWorkersOf(rows || []);
		} catch {
			// The drawer stays without its people.
		}
	}

	private showTask(task: ITask | null): void {
		this.viewedTask = task;
		if (!task) return;
		this.viewStatus = taskStatusOf(task);
		this.viewSections = buildTaskViewSections(task, {
			translate: (key) => this.getTranslation(key),
			hash: (value) => this.hashNumberPipe.transform(value)
		});
	}

	/** Opens a tab, keeping it in the URL without a new history entry per click. */
	selectTab(tab: ProjectViewTab): void {
		this.openTab(tab);
		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: { tab: tab === 'overview' ? null : tab },
			queryParamsHandling: 'merge',
			replaceUrl: true
		});
	}

	private openTab(tab: ProjectViewTab): void {
		this.tab = tab;
		if (tab === 'overview') this.overviewOpened = true;
		if (tab === 'board') this.boardOpened = true;
		if (tab === 'goals') this.goalsOpened = true;
		if (tab === 'comments') this.commentsOpened = true;
		if (tab === 'documents') this.documentsOpened = true;
	}

	/**
	 * Whether the Documents tab is offered: the same gates as its panel — DOCS_READ and the
	 * organization's Documents feature — so the tab never opens on an empty pane.
	 */
	get canSeeDocuments(): boolean {
		return this.store.hasPermission(PermissionsEnum.DOCS_READ) && this.store.hasFeatureEnabled(FeatureEnum.FEATURE_DOCUMENTS);
	}

	/** Whether the Goals tab is offered: the organization's Goals feature, as the menu's Goals. */
	get canSeeGoals(): boolean {
		return this.store.hasFeatureEnabled(FeatureEnum.FEATURE_GOAL);
	}

	/** Whether a tab is offered; one named in the URL that is not falls back to the Overview. */
	canOpenTab(tab: ProjectViewTab): boolean {
		if (tab === 'documents') return this.canSeeDocuments;
		if (tab === 'goals') return this.canSeeGoals;
		return true;
	}

	/** Whether the open tab reads over the period, and so shows the period switcher. */
	get showsPeriod(): boolean {
		return PERIOD_TABS.has(this.tab);
	}

	/**
	 * Loads (or reloads, after an error) the project the URL names.
	 *
	 * @param keep Keep the project on screen while it is read again, and if it cannot be.
	 */
	async load(keep = false): Promise<void> {
		const id = this.projectId;
		const organization = this.organization;
		if (!id || !organization) return;

		const sequence = ++this.loadSequence;
		if (!keep) {
			// Nothing of the previous project (or organization) stays on screen.
			this.card = null;
			this.project = null;
			this.isManager = false;
			this.isArchived = false;
			this.commentCount = 0;
			this.commentCountFromTab = false;
			this.documentCount = 0;
			this.state = 'loading';
		}
		try {
			const project = await firstValueFrom(this.projectsService.getById(id, ['image']));
			if (sequence !== this.loadSequence) return; // a newer navigation or organization switch owns the page
			if (!project?.id || (project.organizationId && project.organizationId !== organization.id)) {
				throw { status: 404 };
			}
			// Another project, or organization, starts unopened. Set here and not with the resets above: the first
			// load starts before the URL has named the tab.
			if (!keep) this.overviewOpened = this.tab === 'overview';
			this.project = project;
			this.card = {
				id: project.id,
				name: project.name,
				imageUrl: project.imageUrl || project.image?.fullUrl,
				initials: initialsOf(project.name)
			};
			this.isArchived = !!project.isArchived;
			this.state = 'ready';
			void this.loadCommentCount(project.id, sequence);
			void this.loadIsManager(project.id, sequence);
		} catch (error) {
			if (sequence !== this.loadSequence) return;
			if (keep) {
				this.errorHandlingService.handleError(error);
				return;
			}
			this.card = null;
			this.state = recordViewPageStateOf(error);
		}
	}

	/** As on the list: the projects' own permission, the one over the whole organization, or managing the project. */
	get canEdit(): boolean {
		return (
			this.isManager || this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_PROJECT_EDIT)
		);
	}

	get canDelete(): boolean {
		return (
			this.isManager ||
			this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_PROJECT_DELETE)
		);
	}

	/** As on the task list: the tasks' own permission, or the one over the whole organization. */
	get canAddTask(): boolean {
		return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_ADD);
	}

	/** As the server's create route for modules: the modules' own create permission, or the one over the whole organization. */
	get canAddModule(): boolean {
		return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.PROJECT_MODULE_CREATE);
	}

	/**
	 * Opens the module dialog on a new module of this project, as the project list's Add Module does; the dialog saves
	 * it. The opened tabs then read the project's tasks again, a module's tasks among them.
	 */
	async addModule(): Promise<void> {
		const { project } = this;
		if (!project || !this.canAddModule || this.addingModule) return;
		const sequence = this.loadSequence;
		this.addingModule = true;
		try {
			const module = await firstValueFrom(
				this.dialogService.open(ProjectModuleMutationComponent, {
					context: { project, createModule: true }
				}).onClose
			);
			if (module && sequence === this.loadSequence && !this.destroyed) {
				this.reloadKey++;
				this.reloadOverview();
			}
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.addingModule = false;
		}
	}

	/** As on the task's own page: the tasks' edit permission, or the one over the whole organization. */
	get canEditTask(): boolean {
		return this.store.hasAnyPermission(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT);
	}

	/**
	 * Opens the task dialog on the task in the drawer, as its own page's Edit does. The task is read again with its
	 * modules, which the dialog saves back — a dialog opened without them would unlink them all, so a failed read opens
	 * none. Once saved, the drawer, the Board and the Overview read it again.
	 */
	async editTask(): Promise<void> {
		const taskId = this.viewedTask?.id;
		const { organization } = this;
		if (!taskId || !organization || this.editingTask) return;
		const isCurrent = () => this.viewedTask?.id === taskId && !this.destroyed;
		this.editingTask = true;
		try {
			let selectedTask: ITask;
			try {
				selectedTask = await this.tasksService.getById(taskId, [...TASK_VIEW_RELATIONS, 'modules']);
			} catch (error) {
				this.toastrService.danger(error);
				return;
			}
			// The drawer moved on to another task, or closed, while the read was under way.
			if (!selectedTask?.id || !isCurrent()) return;
			const dialog = this.dialogService.open(AddTaskDialogComponent, { context: { selectedTask } });
			const data: TaskDialogResult | undefined = await firstValueFrom(dialog.onClose.pipe(first()));
			if (!data || this.destroyed) return;
			await firstValueFrom(
				this.tasksService.editTask({
					...data,
					estimate: this.estimateOf(data),
					organizationId: organization.id,
					tenantId: organization.tenantId,
					id: taskId
				})
			);
			if (this.destroyed) return;
			this.reloadKey++;
			this.reloadOverview();
			if (this.viewedTaskId === taskId) void this.loadTask(taskId);
		} catch {
			// The service has shown the error.
		} finally {
			this.editingTask = false;
		}
	}

	/**
	 * Opens the task dialog on a new task of this project: the project filled in, with the project's opening status.
	 * The task is saved on the project picked in the dialog — this one unless it was changed — and the Board and the
	 * Overview read their tasks again.
	 */
	async addTask(): Promise<void> {
		const { project, organization } = this;
		if (!project || !organization || this.addingTask) return;
		const sequence = this.loadSequence;
		const isCurrent = () => sequence === this.loadSequence && !this.destroyed;
		this.addingTask = true;
		try {
			const statuses = await this.readStatuses(project.id).catch((): ITaskStatus[] => []);
			if (!isCurrent()) return;
			const selectedTask = {
				project,
				projectId: project.id,
				status: TaskStatusEnum.OPEN,
				taskStatus: newTaskStatusOf(statuses)
			} as ITask;
			const dialog = this.dialogService.open(AddTaskDialogComponent, { context: { selectedTask } });
			const data: TaskDialogResult | undefined = await firstValueFrom(dialog.onClose.pipe(first()));
			if (!data || this.destroyed) return;
			// A project cleared in the dialog falls back to this one: the task is added from its page.
			const onProject = data.projectId ? { projectId: data.projectId } : { project, projectId: project.id };
			await firstValueFrom(
				this.tasksService.createTask({
					...data,
					...onProject,
					status: data.status || TaskStatusEnum.OPEN,
					estimate: this.estimateOf(data),
					organizationId: organization.id,
					tenantId: organization.tenantId
				})
			);
			if (!isCurrent()) return;
			this.reloadKey++;
			this.reloadOverview();
		} catch {
			// The service has shown the error.
		} finally {
			this.addingTask = false;
		}
	}

	/** The seconds the task dialog's estimate fields add up to, or none when they are blank. */
	private estimateOf({ estimateDays, estimateHours, estimateMinutes }: ITaskEstimateFields): number | null {
		const estimate =
			(Number(estimateDays) || 0) * 24 * 60 * 60 +
			(Number(estimateHours) || 0) * 60 * 60 +
			(Number(estimateMinutes) || 0) * 60;
		return estimate || null;
	}

	/** The statuses the project's tasks take, in their order, as the Board's columns. */
	private async readStatuses(projectId: string): Promise<ITaskStatus[]> {
		const { id: organizationId, tenantId } = this.organization;
		const read = async (where: Record<string, string>) =>
			(
				await firstValueFrom(
					this.http.get<IPagination<ITaskStatus>>(`${API_PREFIX}/task-statuses`, { params: toParams(where) })
				)
			)?.items || [];
		const statuses = await scopedTaskStatusesOf(read, { organizationId, tenantId, projectId });
		return [...statuses].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
	}

	/** Whether the viewer manages the project; a failed read leaves them with their permissions alone. */
	private async loadIsManager(projectId: ID, sequence: number): Promise<void> {
		const employeeId = this.store.user?.employee?.id;
		if (!employeeId) return;
		try {
			const isManager = await firstValueFrom(this.projectsService.isManagerOfProject(projectId, employeeId));
			if (sequence === this.loadSequence) this.isManager = !!isManager;
		} catch {
			// The permissions decide.
		}
	}

	get previousProject(): IOrganizationProject | null {
		return this.projectBeside(-1);
	}

	get nextProject(): IOrganizationProject | null {
		return this.projectBeside(1);
	}

	/**
	 * The project that many places from this one; none when this one is not listed (opened archived). One archived
	 * here is stepped from, but not to.
	 */
	private projectBeside(step: number): IOrganizationProject | null {
		const projects = this.projects.filter(({ id, isArchived }) => id === this.card?.id || !isArchived);
		const index = projects.findIndex(({ id }) => id === this.card?.id);
		return index < 0 ? null : (projects[index + step] ?? null);
	}

	/** Reads the organization's projects; without them there is nothing to step to. */
	private async loadProjects(): Promise<void> {
		const { id: organizationId, tenantId } = this.organization;
		const sequence = ++this.projectsSequence;
		// Nothing of the previous organization is stepped to meanwhile.
		this.projects = [];
		try {
			const { items } = await this.projectsService.getAll([], { organizationId, tenantId });
			if (sequence !== this.projectsSequence) return;
			this.projects = [...(items ?? [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
		} catch {
			// The page reads without them.
		}
	}

	/** Opens another project's page, on the tab this one is on. */
	openProject(project: IOrganizationProject | null): void {
		if (project) {
			void this.router.navigate(this.projectLink(project.id), { queryParams: this.tabParams });
		}
	}

	private projectLink(id: ID): string[] {
		return [this.backLink, 'view', id];
	}

	/** The open tab, as the URL names it. */
	private get tabParams(): { tab?: ProjectViewTab } {
		return this.tab === 'overview' ? {} : { tab: this.tab };
	}

	/** Copies the page's address, on the open tab, to paste in a chat or a ticket. */
	async copyLink(): Promise<void> {
		if (!this.card) return;
		const path = this.router.serializeUrl(
			this.router.createUrlTree(this.projectLink(this.card.id), { queryParams: this.tabParams })
		);
		const { origin, pathname, hash } = window.location;
		// The app routes by the hash (`/#/pages/…`); the link keeps to it.
		const url = hash.startsWith('#/') ? `${origin}${pathname}#${path}` : `${origin}${path}`;
		try {
			await navigator.clipboard.writeText(url);
			this.toastrService.success('EXPENSE_VIEW.LINK_COPIED');
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	/** Opens the project's edit page, as the list's Edit does. */
	edit(): void {
		if (this.card) {
			void this.router.navigate([this.backLink, this.card.id, 'edit']);
		}
	}

	/** Anyone in the organization may see the project; otherwise its members alone. Unset reads as public, as the server has it. */
	get isPublic(): boolean {
		return this.project?.public !== false;
	}

	/** Makes the project public, once confirmed, or private. */
	async toggleVisibility(): Promise<void> {
		const { project } = this;
		const isPublic = !this.isPublic;
		await this.change(
			() => (isPublic ? this.confirmPublic(project) : Promise.resolve(true)),
			async (isCurrent) => {
				const { id, organizationId, tenantId } = project;
				await this.projectsService.edit({ id, organizationId, tenantId, public: isPublic });
				this.toastrService.success('NOTES.ORGANIZATIONS.EDIT_ORGANIZATIONS_PROJECTS.VISIBILITY', {
					name: this.getTranslation(isPublic ? 'BUTTONS.PUBLIC' : 'BUTTONS.PRIVATE')
				});
				if (isCurrent()) {
					this.project = { ...this.project, public: isPublic };
					this.reloadOverview();
				}
			}
		);
	}

	private confirmPublic({ name }: IOrganizationProject): Promise<unknown> {
		return firstValueFrom(this.dialogService.open(ProjectPublicDialogComponent, { context: { name } }).onClose);
	}

	/** Reads the project and the opened tabs again. A comment being written and an upload in flight stay. */
	async refresh(): Promise<void> {
		if (!this.card || this.refreshing || this.busy) return;
		this.refreshing = true;
		try {
			this.reloadKey++;
			this.reloadOverview();
			void this.loadProjects();
			if (this.documentsPanel && !this.documentsPanel.uploading) {
				void this.documentsPanel.load();
			}
			await this.load(true);
		} finally {
			this.refreshing = false;
		}
	}

	/** Builds the Overview anew, now if it is open, else when it is opened next. */
	private reloadOverview(): void {
		if (!this.overviewOpened) return;
		this.overviewOpened = false;
		this.cdr.detectChanges();
		this.overviewOpened = this.tab === 'overview';
	}

	/**
	 * Shows the page on the whole screen, or puts it back. The browser's own full screen is asked for the document and
	 * not for the page alone, which would leave the dialogs and menus out; refused, the page still covers the app.
	 */
	toggleFullScreen(): void {
		if (this.isFullScreen) {
			this.leaveFullScreen();
			return;
		}
		this.isFullScreen = true;
		document.documentElement.requestFullscreen?.()?.catch(() => undefined);
	}

	/**
	 * Hides the tooltip of a button that moved away from the pointer, which is never told to leave it: at once, and
	 * once its own delay is over if it was still to open.
	 */
	hideTooltip(tooltip: NbTooltipDirective): void {
		tooltip.hide();
		setTimeout(() => !this.destroyed && tooltip.hide(), 250);
	}

	private leaveFullScreen(): void {
		if (!this.isFullScreen) return;
		this.isFullScreen = false;
		if (document.fullscreenElement) {
			document.exitFullscreen().catch(() => undefined);
		}
	}

	/** Escape, or the browser, left the full screen. */
	@HostListener('document:fullscreenchange')
	onFullScreenChange(): void {
		if (!document.fullscreenElement) {
			this.isFullScreen = false;
		}
	}

	/** Archives the project, once confirmed as on the list. Its page stays open, to bring it back from. */
	async archive(): Promise<void> {
		const { project } = this;
		await this.change(
			() =>
				firstValueFrom(
					this.dialogService.open(ArchiveConfirmationComponent, { context: { recordType: project.name } })
						.onClose
				),
			async (isCurrent) => {
				const archived = await this.projectsService.archive(project.id);
				// The pickers drop it, as they drop a deleted project.
				this.projectStore.organizationProjectAction = {
					project: { ...project, ...archived },
					action: CrudActionEnum.DELETED
				};
				this.toastrService.success('NOTES.ORGANIZATIONS.EDIT_ORGANIZATIONS_PROJECTS.ARCHIVE_PROJECT', {
					name: project.name
				});
				// Whatever page is open now: the list no longer offers it.
				this.projects = this.projects.map((item) =>
					item.id === project.id ? { ...item, isArchived: true } : item
				);
				if (isCurrent()) this.isArchived = true;
			}
		);
	}

	/** Brings the archived project back. */
	async unarchive(): Promise<void> {
		const { project } = this;
		await this.change(
			async () => true,
			async (isCurrent) => {
				const unarchived = await this.projectsService.unarchive(project.id);
				// The pickers offer it again, as they offer a new project.
				this.projectStore.organizationProjectAction = {
					project: { ...project, ...unarchived },
					action: CrudActionEnum.CREATED
				};
				this.toastrService.success('NOTES.ORGANIZATIONS.EDIT_ORGANIZATIONS_PROJECTS.UNARCHIVE_PROJECT', {
					name: project.name
				});
				if (isCurrent()) this.isArchived = false;
				// Opened archived, it was not among the projects to step through.
				void this.loadProjects();
			}
		);
	}

	/** Deletes the project, once its name was typed and the loss acknowledged, and goes back to the list. */
	async delete(): Promise<void> {
		const { project, card } = this;
		await this.change(
			() =>
				firstValueFrom(
					this.dialogService.open(ProjectDeleteDialogComponent, {
						context: { project, card },
						closeOnBackdropClick: false
					}).onClose
				),
			async (isCurrent) => {
				await this.projectsService.delete(project.id);
				this.projectStore.organizationProjectAction = { project, action: CrudActionEnum.DELETED };
				this.toastrService.success('NOTES.ORGANIZATIONS.EDIT_ORGANIZATIONS_PROJECTS.REMOVE_PROJECT', {
					name: project.name
				});
				if (isCurrent()) await this.router.navigateByUrl(this.backLink);
			}
		);
	}

	/**
	 * Runs one change of the project at a time, once confirmed.
	 *
	 * @param confirm Asks for the change. An answer that comes after another project was opened is dropped.
	 * @param save Makes the change; it is told whether the page still shows the project.
	 */
	private async change(
		confirm: () => Promise<unknown>,
		save: (isCurrent: () => boolean) => Promise<void>
	): Promise<void> {
		if (!this.project || this.busy) return;
		const sequence = this.loadSequence;
		const isCurrent = () => sequence === this.loadSequence && !this.destroyed;
		this.busy = true;
		try {
			if ((await confirm()) && isCurrent()) {
				await save(isCurrent);
			}
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
		}
	}

	/** The count the Documents tab reports after each load, upload or removal. */
	onDocumentCount(count: number): void {
		this.documentCount = count;
	}

	/** The count the Comments tab reports each time it reads its list, after a post or a delete among others. */
	onCommentCount(count: number): void {
		this.commentCountFromTab = true;
		this.commentCount = count;
	}

	/**
	 * The Comments tab's count, before the tab is opened; a failed read leaves the tab without one. An answer that
	 * comes after the tab has counted for itself is older than the tab's count, and is dropped.
	 */
	private async loadCommentCount(projectId: string, sequence: number): Promise<void> {
		try {
			const count = await this.commentService.count(BaseEntityEnum.OrganizationProject, projectId, {
				organizationId: this.organization?.id,
				tenantId: this.organization?.tenantId
			});
			if (sequence === this.loadSequence && !this.commentCountFromTab) this.commentCount = count;
		} catch {
			// The tab shows no count.
		}
	}

	/** "Oct 12 – Oct 18, 2026": the window the page's figures cover. */
	get rangeLabel(): string {
		const { start, end } = this.periodRange();
		const sameYear = start.year() === end.year();
		return `${start.format(sameYear ? 'MMM D' : 'll')} – ${end.format('ll')}`;
	}

	/** The period as ISO dates — stable strings, so the quick look reloads only when the window moves. */
	get periodStartIso(): string {
		return this.periodRange().start.toISOString();
	}

	get periodEndIso(): string {
		return this.periodRange().end.toISOString();
	}

	private periodRange(): { start: moment.Moment; end: moment.Moment } {
		switch (this.period) {
			case ProjectViewPeriod.THIS_MONTH:
				return { start: moment().startOf('month'), end: moment().endOf('month') };
			case ProjectViewPeriod.LAST_30_DAYS:
				return { start: moment().subtract(29, 'days').startOf('day'), end: moment().endOf('day') };
			case ProjectViewPeriod.THIS_WEEK:
			default:
				return { start: moment().startOf('week'), end: moment().endOf('week') };
		}
	}
}
