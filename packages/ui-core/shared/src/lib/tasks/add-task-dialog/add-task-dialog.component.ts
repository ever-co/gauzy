import { Component, Inject, Input, OnInit, ChangeDetectionStrategy, ViewChild } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { FormControl, UntypedFormBuilder, UntypedFormGroup, Validators } from '@angular/forms';
import { NbDatepickerComponent, NbDialogRef } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import moment from 'moment';
import { firstValueFrom, fromEvent } from 'rxjs';
import { filter, tap } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { distinctUntilChange } from '@gauzy/ui-core/common';
import {
	ID,
	IEmployee,
	IOrganization,
	IOrganizationProject,
	IOrganizationProjectModule,
	IOrganizationSprint,
	IOrganizationTeam,
	ISelectedEmployee,
	ITag,
	ITask,
	TaskStatusEnum
} from '@gauzy/contracts';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import {
	EmployeesService,
	OrganizationProjectModuleService,
	OrganizationTeamsService,
	SprintService,
	Store,
	TasksService
} from '@gauzy/ui-core/core';
import { TaskStatusSelectComponent } from '../task-status-select/task-status-select.component';
import { isListOpen, isProjectOfClient, openSprints } from './add-task-dialog.utils';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ngx-add-task-dialog',
	templateUrl: './add-task-dialog.component.html',
	styleUrls: ['./add-task-dialog.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class AddTaskDialogComponent extends TranslationBaseComponent implements OnInit {
	employees: IEmployee[] = [];
	teams: IOrganizationTeam[] = [];
	selectedMembers: string[] = [];
	/**
	 * A task is assigned to one person. A task that already has several (a shared one, kept from before) stays as it
	 * is, so opening it does not drop anyone; it can be narrowed to one by hand.
	 */
	singleMember = true;
	selectedTeams: string[] = [];
	selectedModules: string[] = [];
	selectedTask: ITask;
	availableModules: IOrganizationProjectModule[] = [];
	/** The running and upcoming sprints of the task's project, offered for a new task. */
	availableSprints: IOrganizationSprint[] = [];
	organization: IOrganization;
	@Input() createTask = false;
	/**
	 * The task's parent is the opener's to say, as a new subtask's is: the field shows it and cannot change it. Its
	 * value leaves the form's answer with it, so the opener sets the parent on what it saves.
	 */
	@Input() parentLocked = false;
	/*
	 * Payment Mutation Form
	 */
	public form: UntypedFormGroup = AddTaskDialogComponent.buildForm(this.fb);

	/** The status picker, whose statuses give the open one a task put in a sprint takes. */
	@ViewChild(TaskStatusSelectComponent) statusSelect?: TaskStatusSelectComponent;

	/** The due date's calendar, which Escape closes: it does not close itself on it, as the other lists do. */
	@ViewChild('taskDueDatePicker') dueDatePicker?: NbDatepickerComponent<Date>;

	/**
	 * Optional client the project list is narrowed to; empty lists every project, as before.
	 * Kept out of `form` on purpose: a task has no client of its own, so it must not reach the task payload.
	 */
	public readonly organizationContactControl = new FormControl<ID | null>(null);

	constructor(
		public readonly dialogRef: NbDialogRef<AddTaskDialogComponent>,
		private readonly fb: UntypedFormBuilder,
		private readonly store: Store,
		public readonly translateService: TranslateService,
		private readonly employeesService: EmployeesService,
		private readonly tasksService: TasksService,
		private readonly organizationTeamsService: OrganizationTeamsService,
		private organizationProjectModuleService: OrganizationProjectModuleService,
		private readonly sprintService: SprintService,
		@Inject(DOCUMENT) private readonly document: Document
	) {
		super(translateService);
	}

	static buildForm(fb: UntypedFormBuilder): UntypedFormGroup {
		return fb.group({
			number: [{ value: '', disabled: true }],
			title: [null, Validators.required],
			project: [],
			projectId: [],
			parentId: [],
			// A sprint belongs to a project: there is none to pick until the task has a project.
			organizationSprintId: [{ value: null, disabled: true }],
			status: [TaskStatusEnum.OPEN, Validators.required],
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
			modules: [],
			taskStatus: [],
			taskSize: [],
			taskPriority: []
		});
	}

	/*
	 * Getter & Setter for task
	 */
	_task: ITask;

	get task(): ITask {
		return this._task;
	}

	@Input() set task(value: ITask) {
		this.selectedTask = value;
		this._task = value;
	}

	/** Callers also pass an id-less `selectedTask` to prefill a new task, so only an id means editing. */
	get isEditing(): boolean {
		return !!this.selectedTask?.id;
	}

	/** The dialog's heading: editing a task, adding a subtask under a fixed parent, or creating a task. */
	get headingKey(): string {
		if (this.isEditing) {
			return 'TASKS_PAGE.EDIT_TASK';
		}
		return this.parentLocked ? 'TASK_VIEW.ADD_SUBTASK' : 'TASKS_PAGE.CREATE_TASK';
	}

	/** The task's short reference for the dialog header, e.g. `GAU-42`. */
	get taskReference(): string {
		if (!this.isEditing) {
			return '';
		}
		// `taskNumber` is a server-side virtual column (prefix + number), absent from ITask.
		return (this.selectedTask as any).taskNumber || '';
	}

	ngOnInit() {
		this.keepEscapeForOpenList();

		if (this.parentLocked) {
			this.form.get('parentId').disable();
		}

		// Subscribed first, so the project the task being edited already has (set by `initializeForm`) and
		// the page's selected project (set below) load their modules too. They used to load only when the
		// project selector re-applied the URL's project, which it no longer does over a form's own project.
		this.form
			.get('projectId')
			.valueChanges.pipe(untilDestroyed(this))
			.subscribe(() => {
				this.loadAvailableModules();
				this.onProjectChangedForSprint();
			});

		this.form
			.get('organizationSprintId')
			.valueChanges.pipe(untilDestroyed(this))
			.subscribe((sprintId: ID | null) => this.onSprintSelected(sprintId));

		const storeOrganization$ = this.store.selectedOrganization$;
		const storeEmployee$ = this.store.selectedEmployee$;
		const storeProject$ = this.store.selectedProject$;
		storeOrganization$
			.pipe(
				distinctUntilChange(),
				filter((organization: IOrganization) => !!organization),
				tap((organization: IOrganization) => (this.organization = organization)),
				tap(() => this.loadEmployees()),
				tap(() => this.loadTeams()),
				tap(() => this.loadAvailableModules()),
				tap(() => this.initializeForm()),
				tap(() => this.onProjectChangedForSprint()),

				untilDestroyed(this)
			)
			.subscribe();
		storeEmployee$
			.pipe(
				distinctUntilChange(),
				filter((employee: ISelectedEmployee) => !!employee && !!employee.id),
				tap((employee: ISelectedEmployee) => {
					if (!this.selectedTask) {
						this.selectedMembers = [employee.id];
					}
				}),
				untilDestroyed(this)
			)
			.subscribe();
		storeProject$
			.pipe(
				distinctUntilChange(),
				filter((project: IOrganizationProject) => !!project && !!project.id),
				tap((project: IOrganizationProject) => {
					if (!this.selectedTask) {
						this.form.get('project').setValue(project);
						this.form.get('projectId').setValue(project.id);
						this.form.updateValueAndValidity();
					}
				}),
				untilDestroyed(this)
			)
			.subscribe();

		this.organizationContactControl.valueChanges
			.pipe(untilDestroyed(this))
			.subscribe((organizationContactId) => this.onClientChanged(organizationContactId));
	}

	/**
	 * Escape pressed in an open list (sprint, project, module, due date...) closes that list only. The dialog closes
	 * on Escape's keyup heard on the document, while a list closes on its keydown: so whether a list was open is read
	 * on the keydown, before it closes, and that keyup is stopped on the window, before the document hears it. The
	 * lists close themselves, except the due date's calendar, which is closed here.
	 */
	private keepEscapeForOpenList(): void {
		const view = this.document.defaultView;
		if (!view) return;
		let listWasOpen = false;
		fromEvent<KeyboardEvent>(this.document, 'keydown', { capture: true })
			.pipe(
				filter((event) => event.key === 'Escape'),
				untilDestroyed(this)
			)
			.subscribe(() => {
				listWasOpen = isListOpen(this.document);
				if (this.dueDatePicker?.isShown) {
					this.dueDatePicker.hide();
				}
			});
		fromEvent<KeyboardEvent>(view, 'keyup', { capture: true })
			.pipe(
				filter((event) => event.key === 'Escape'),
				untilDestroyed(this)
			)
			.subscribe((event) => {
				if (listWasOpen) {
					event.stopPropagation();
				}
				listWasOpen = false;
			});
	}

	/**
	 * Clears the selected project when it does not belong to the client the project list is now narrowed to.
	 *
	 * @param organizationContactId The picked client, or `null` once it is cleared.
	 */
	onClientChanged(organizationContactId: ID | null): void {
		if (!isProjectOfClient(this.form.get('project').value, organizationContactId)) {
			this.clearProject();
		}
	}

	/**
	 * Clears the selected project together with its modules: modules belong to a project, and
	 * `loadAvailableModules` keeps the old project's list when there is no project, so they would
	 * otherwise be saved on a task without one.
	 */
	private clearProject(): void {
		this.selectedModules = [];
		this.availableModules = [];
		this.form.patchValue({ project: null, projectId: null, modules: [] });
	}

	/**
	 * Keeps the sprint in step with the project: a sprint belongs to one project, so one picked for another project
	 * is cleared (the task would land on that project's sprint board), and the list is read again for the new one.
	 * Without a project the field stays shut. A task being edited keeps its sprint: the field is for a new task.
	 */
	private onProjectChangedForSprint(): void {
		if (this.isEditing) return;
		const projectId: ID | null = this.form.get('projectId')?.value ?? null;
		const sprintControl = this.form.get('organizationSprintId');
		const picked = this.availableSprints.find((sprint) => sprint.id === sprintControl.value);
		if (sprintControl.value && picked?.projectId !== projectId) {
			sprintControl.setValue(null);
		}
		if (projectId) {
			sprintControl.enable({ emitEvent: false });
		} else {
			this.availableSprints = [];
			sprintControl.setValue(null, { emitEvent: false });
			sprintControl.disable({ emitEvent: false });
		}
		this.loadAvailableSprints();
	}

	/**
	 * A task put in a sprint starts there as open, in the board's open column: the status is set to the
	 * organization's open one, and can still be changed before saving. Clearing the sprint leaves the status.
	 *
	 * @param sprintId The sprint picked, or `null` once it is cleared.
	 */
	onSprintSelected(sprintId: ID | null): void {
		if (!sprintId || this.isEditing) return;
		const statuses = this.statusSelect?.statuses$.value ?? [];
		const open = statuses.find(
			(status) => status.value === 'open' || status.name?.toLowerCase() === TaskStatusEnum.OPEN.toLowerCase()
		);
		if (open && this.form.get('taskStatus').value?.id !== open.id) {
			this.form.get('taskStatus').setValue(open);
		}
	}

	/**
	 * Loads the running and upcoming sprints of the task's project. An answer for a project no longer selected is
	 * dropped, as with the modules.
	 */
	private async loadAvailableSprints(): Promise<void> {
		const projectId = this.form.get('projectId')?.value;
		if (!this.organization || !projectId || this.isEditing) return;
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;
		let items: IOrganizationSprint[] = [];
		try {
			({ items = [] } = await firstValueFrom(
				this.sprintService.getAllSprints({ projectId, organizationId, tenantId }, [])
			));
		} catch {
			// The service has told the person already; the field stays empty, and the task can be saved without it.
		}
		if (this.form.get('projectId')?.value !== projectId) return;
		this.availableSprints = openSprints(items);
	}

	initializeForm() {
		if (this.selectedTask) {
			const {
				description,
				dueDate,
				estimate,
				members,
				project,
				parent,
				status,
				tags,
				teams,
				title,
				priority,
				size,
				taskStatus,
				taskSize,
				modules,
				taskPriority
			} = this.selectedTask;
			const duration = moment.duration(estimate, 'seconds');

			// Load both members and teams - now supporting dual assignment
			this.selectedMembers = (members || []).map((member) => member.id);
			this.singleMember = this.selectedMembers.length <= 1;
			this.selectedTeams = (teams || []).map((team) => team.id);
			this.selectedModules = (modules || []).map((module) => module.id);

			this.form.patchValue({
				title,
				project,
				projectId: project ? project.id : null,
				parentId: parent ? parent.id : null,
				status,
				priority,
				size,
				// `asDays`, not `days`: `days()` wraps at a month and would drop the rest on save.
				// `|| null` leaves an unset part showing its placeholder instead of a 0.
				estimateDays: Math.floor(duration.asDays()) || null,
				estimateHours: duration.hours() || null,
				estimateMinutes: duration.minutes() || null,
				dueDate: dueDate ? new Date(dueDate) : null,
				description,
				tags,
				teams: this.selectedTeams,
				members: this.selectedMembers,
				modules: this.selectedModules,
				taskStatus,
				taskSize,
				taskPriority
			});
		}
	}

	onSave() {
		if (this.form.valid) {
			// Set both members and teams - now supporting dual assignment
			this.form
				.get('members')
				.setValue(
					(this.selectedMembers || []).map((id) => this.employees.find((e) => e.id === id)).filter((e) => !!e)
				);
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
			const { estimateDays, estimateHours, estimateMinutes } = this.form.value;

			const estimate = estimateDays * 24 * 60 * 60 + estimateHours * 60 * 60 + estimateMinutes * 60;

			estimate ? (this.form.value.estimate = estimate) : (this.form.value.estimate = null);

			if (this.createTask) {
				firstValueFrom(this.tasksService.createTask(this.form.value)).then((task) => {
					this.dialogRef.close(task);
				});
			} else {
				this.dialogRef.close(this.form.value);
			}
		}
	}

	selectedTagsHandler(tags: ITag[]) {
		this.form.get('tags').setValue(tags);
		this.form.get('tags').updateValueAndValidity();
	}

	selectedProject(project: IOrganizationProject) {
		// The selector lists the picked client's projects, but its list is not only the server's answer (a project
		// created elsewhere is appended to it), so the pick is checked too: the task would be saved on it.
		// `id` skips the empty "All Projects" entry the selector reports when its project is cleared: that is no
		// project, not another client's.
		if (project?.id && !isProjectOfClient(project, this.organizationContactControl.value)) {
			this.clearProject();
			return;
		}
		this.form.get('project').setValue(project);
		this.form.get('project').updateValueAndValidity();
	}

	async loadEmployees() {
		if (!this.organization) {
			return;
		}
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		const { items = [] } = await firstValueFrom(
			this.employeesService.getAll(['user'], {
				organizationId,
				tenantId
			})
		);
		this.employees = items;
	}

	onMembersSelected(members: string[] | string | null) {
		this.selectedMembers = ([] as string[]).concat(members ?? []).filter(Boolean);
	}

	async loadTeams() {
		if (!this.organization) {
			return;
		}
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		const { items = [] } = await this.organizationTeamsService.getAll(['members'], { organizationId, tenantId });
		this.teams = items;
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
		const projectId = this.form.get('projectId')?.value;
		if (!this.organization || !projectId) return;
		const modules = await firstValueFrom(
			this.organizationProjectModuleService.getAllModulesByProjectId({ projectId })
		);

		// The project changed (or a client cleared it) while this answer was on its way: it lists another
		// project's modules, which must not be offered, or saved, for the current one.
		if (this.form.get('projectId')?.value !== projectId) return;
		this.availableModules = modules?.items || [];
	}

	/**
	 * Retrieves the value of a form control by its name.
	 *
	 * @param control - The name of the form control whose value is to be retrieved.
	 * @returns string - The value of the form control. If the control is not found or the value is null, an empty string is returned.
	 */
	getControlValue(control: string): string {
		// Retrieve the form control using the given control name.
		const formControl = this.form.get(control);

		// If the control exists, return its value. Otherwise, return an empty string.
		return formControl ? formControl.value : '';
	}
}
