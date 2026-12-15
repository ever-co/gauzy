import { Component, Input, OnInit, ChangeDetectionStrategy } from '@angular/core';
import {
	BaseEntityEnum,
	ID,
	IEmployee,
	IOrganizationProject,
	IOrganizationProjectModule,
	IOrganizationTeam,
	ITag,
	ITask,
	TaskStatusEnum
} from '@gauzy/contracts';
import { UntypedFormBuilder, UntypedFormGroup, Validators } from '@angular/forms';
import { NbDialogRef } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import * as moment from 'moment';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import {
	EmployeesService,
	ErrorHandlingService,
	OrganizationProjectModuleService,
	OrganizationProjectsService,
	OrganizationTeamsService,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { statesSprint } from '@gauzy/ui-core/shared';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';

const initialTaskValue = {
	title: '',
	project: null,
	status: '',
	members: null,
	teams: null,
	estimate: null,
	dueDate: null,
	description: '',
	tags: null,
	taskStatus: null,
	taskSize: null,
	taskPriority: null
};

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ngx-team-task-dialog',
	templateUrl: './team-task-dialog.component.html',
	styleUrls: ['./team-task-dialog.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class TeamTaskDialogComponent extends TranslationBaseComponent implements OnInit {
	selectedTaskId: string;
	projects: IOrganizationProject[];
	employees: IEmployee[] = [];
	teams: IOrganizationTeam[] = [];
	selectedMembers: string[];
	selectedTeams: string[];
	selectedModules: string[] = [];
	selectedTask: ITask;

	/** Entity type the record-side Documents panel attaches its links to. */
	readonly documentEntity = BaseEntityEnum.Task;
	availableModules: IOrganizationProjectModule[] = [];
	organizationId: string;
	tenantId: string;
	tags: ITag[] = [];
	@Input() task: Partial<ITask> = {};

	public form: UntypedFormGroup = TeamTaskDialogComponent.buildForm(this.fb);

	constructor(
		public readonly dialogRef: NbDialogRef<TeamTaskDialogComponent>,
		private readonly fb: UntypedFormBuilder,
		private readonly store: Store,
		private readonly _organizationsStore: Store,
		private readonly organizationProjectsService: OrganizationProjectsService,
		readonly translateService: TranslateService,
		private readonly toastrService: ToastrService,
		private readonly errorHandler: ErrorHandlingService,
		private readonly organizationTeamsService: OrganizationTeamsService,
		private readonly organizationProjectModuleService: OrganizationProjectModuleService,
		private readonly employeesService: EmployeesService
	) {
		super(translateService);
	}

	static buildForm(fb: UntypedFormBuilder): UntypedFormGroup {
		return fb.group({
			number: [{ value: '', disabled: true }],
			title: [null, Validators.required],
			project: [],
			projectId: [],
			// [GARD] The organization's sprint the task is in, whatever its project.
			organizationSprintId: [null],
			modules: [],
			status: [TaskStatusEnum.OPEN],
			priority: [],
			size: [],
			members: [],
			estimateDays: [],
			estimateHours: [null, [Validators.min(0), Validators.max(23)]],
			estimateMinutes: [null, [Validators.min(0), Validators.max(59)]],
			dueDate: [],
			description: [],
			tags: [],
			teams: [],
			taskStatus: [],
			taskSize: [],
			taskPriority: []
		});
	}

	private async loadProjects() {
		const { organizationId, tenantId } = this;
		const { items } = await this.organizationProjectsService.getAll([], {
			organizationId,
			tenantId
		});

		if (items) this.projects = items;
	}

	async ngOnInit() {
		this.tenantId = this.store.user.tenantId;
		this.organizationId = this._organizationsStore.selectedOrganization.id;

		await this.loadProjects();
		await this.loadTeams();
		await this.loadEmployees();
		await this.loadAvailableModules();

		this.form
			.get('projectId')
			.valueChanges.pipe(untilDestroyed(this))
			.subscribe(() => this.loadAvailableModules());

		this.initializeForm(Object.assign({}, initialTaskValue, this.selectedTask || this.task));
	}

	initializeForm({
		title,
		description,
		project,
		status,
		members,
		teams,
		modules,
		estimate,
		dueDate,
		tags,
		priority,
		size,
		taskStatus,
		taskSize,
		taskPriority
	}: ITask) {
		const duration = moment.duration(estimate, 'seconds');
		// Load both members and teams - now supporting dual assignment
		this.selectedMembers = (members || []).map((member) => member.id);
		this.selectedTeams = (teams || []).map((team) => team.id);
		this.selectedModules = (modules || []).map((module) => module.id);

		this.form.patchValue({
			title,
			project,
			projectId: project ? project.id : null,
			status,
			priority,
			size,
			modules: this.selectedModules,
			estimateDays: duration.days(),
			estimateHours: duration.hours(),
			estimateMinutes: duration.minutes(),
			dueDate: dueDate ? new Date(dueDate) : null,
			members: this.selectedMembers,
			description,
			tags,
			teams: this.selectedTeams,
			taskStatus,
			taskSize,
			taskPriority
		});
		this.tags = this.form.get('tags').value || [];
		// [GARD] A task being edited shows the sprint it is in; a new one opens in the current sprint.
		if (this.isEditing) {
			this.form.get('organizationSprintId').setValue(this.originalSprintId, { emitEvent: false });
		}
	}

	/**
	 * Whether the dialog opened on a task that exists. A copy made on this page opens the same way, so it too leaves
	 * the sprint unstated unless one is picked.
	 */
	get isEditing(): boolean {
		return !!this.selectedTask?.id;
	}

	/** The sprint the task being edited is in, as the dialog opened on it. */
	private get originalSprintId(): ID | null {
		return this.selectedTask?.organizationSprintId ?? this.selectedTask?.organizationSprint?.id ?? null;
	}

	addNewProject = (name: string): Promise<IOrganizationProject> => {
		const { organizationId, tenantId } = this;
		try {
			this.toastrService.success('NOTES.ORGANIZATIONS.EDIT_ORGANIZATIONS_PROJECTS.ADD_PROJECT', { name });
			return this.organizationProjectsService.create({
				name,
				organizationId,
				tenantId
			});
		} catch (error) {
			this.errorHandler.handleError(error);
		}
	};

	onSave() {
		if (this.form.valid) {
			// Set members (employees) - now supporting dual assignment
			this.form
				.get('members')
				.setValue(
					(this.selectedMembers || []).map((id) => this.employees.find((e) => e.id === id)).filter((e) => !!e)
				);

			// Set teams
			this.form
				.get('teams')
				.setValue(
					(this.selectedTeams || []).map((id) => this.teams.find((e) => e.id === id)).filter((e) => !!e)
				);

			const selectedModules = this.selectedModules || [];
			const mappedModules = selectedModules
				.map((id) => this.availableModules?.find((e) => e?.id === id))
				.filter(Boolean);
			this.form.get('modules')?.setValue(mappedModules);
			this.form.get('status').setValue(this.form.get('taskStatus').value?.name);
			this.form.get('priority').setValue(this.form.get('taskPriority').value?.name);
			this.form.get('size').setValue(this.form.get('taskSize').value?.name);
			// [GARD] An edit that left the sprint alone does not state it, so the answer cannot move the task.
			const sprintControl = this.form.get('organizationSprintId');
			if (!statesSprint(this.isEditing, this.originalSprintId, sprintControl.value)) {
				sprintControl.disable({ emitEvent: false });
			}
			this.dialogRef.close(this.form.value);
		}
	}

	selectedTagsHandler(currentSelection: ITag[]) {
		this.form.get('tags').setValue(currentSelection);
	}

	selectedProject(project: IOrganizationProject) {
		this.form.patchValue({ project });
	}

	async loadEmployees() {
		const { organizationId, tenantId } = this;
		if (!organizationId) {
			return;
		}

		const { items = [] } = await firstValueFrom(
			this.employeesService.getAll(['user'], {
				organizationId,
				tenantId
			})
		);
		this.employees = items;
	}

	onMembersSelected(members: string[]) {
		this.selectedMembers = members;
	}

	async loadTeams() {
		const { organizationId, tenantId } = this;
		if (!organizationId) {
			return;
		}
		this.teams = (
			await this.organizationTeamsService.getMyTeams({
				organizationId,
				tenantId
			})
		).items;
	}

	onTeamsSelected(teamsSelection: string[]) {
		this.selectedTeams = teamsSelection;
	}

	onModulesSelected(modules: string[]) {
		this.selectedModules = modules;
	}

	/**
	 * Loads available modules based on the selected project ID.
	 */
	private async loadAvailableModules() {
		const { organizationId } = this;
		if (!organizationId) return;
		const projectId = this.form.get('projectId')?.value;
		if (!projectId) {
			this.availableModules = [];
			return;
		}
		try {
			const modulesResponse = await firstValueFrom(
				this.organizationProjectModuleService.get<IOrganizationProjectModule>({
					projectId
				})
			);
			this.availableModules = modulesResponse?.items || [];
		} catch (error) {
			this.availableModules = [];
			this.errorHandler.handleError(error);
			this.toastrService.danger('Error loading modules', 'Error');
		}
	}
}
