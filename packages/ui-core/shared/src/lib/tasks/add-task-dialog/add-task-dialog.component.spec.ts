import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { of, Subject } from 'rxjs';
import {
	IOrganization,
	IOrganizationProject,
	IOrganizationProjectModule,
	IOrganizationSprint,
	IPagination,
	ITaskStatus,
	ITask,
	IUser,
	TaskStatusEnum
} from '@gauzy/contracts';
import { AddTaskDialogComponent } from './add-task-dialog.component';
import { AddTaskDialogModule } from './add-task-dialog.module';
import {
	AuthService,
	EmployeesService,
	OrganizationProjectModuleService,
	SprintService,
	Store
} from '@gauzy/ui-core/core';
import { ProjectSelectorComponent } from '../../selectors/project/project/project.component';
import { ContactSelectorComponent } from '../../contact-selector/contact-selector.component';
import { NO_SPRINT, SprintSelectComponent } from '../sprint-select/sprint-select.component';
describe('AddTaskDialogComponent', () => {
	let component: AddTaskDialogComponent;
	let fixture: ComponentFixture<AddTaskDialogComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			// Not standalone: import its NgModule. EmployeesService and AuthService are provided by the host feature
			// modules in the app.
			imports: [AddTaskDialogModule],
			providers: [EmployeesService, AuthService],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		fixture = TestBed.createComponent(AddTaskDialogComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	it('leaves the parent to the user, and heads a new task as one', () => {
		expect(component.form.get('parentId').enabled).toBe(true);
		expect(component.headingKey).toBe('TASKS_PAGE.CREATE_TASK');
	});

	/*
	 * An organization's "require task" asks for a task when tracking time; it says nothing about a task's parent,
	 * so a task is created without one even then.
	 */
	it('never requires a parent, even where the organization requires a task to track time', () => {
		component.organization = { id: 'organization-1', requireTask: true } as IOrganization;
		fixture.detectChanges();

		expect(component.form.get('parentId').valid).toBe(true);
		expect(fixture.nativeElement.querySelector('label[for="parentTask"] .required-mark')).toBeNull();
	});

	describe('a parent fixed by the opener', () => {
		const PARENT = { id: 'parent-1', title: 'The parent' } as ITask;
		let store: Store;

		beforeEach(async () => {
			// The form takes the task once the organization is known.
			store = TestBed.inject(Store);
			store.user = { id: 'user-1', tenantId: 'tenant-1' } as IUser;
			store.selectedOrganization = { id: 'organization-1', tenantId: 'tenant-1' } as IOrganization;
			fixture = TestBed.createComponent(AddTaskDialogComponent);
			component = fixture.componentInstance;
			component.selectedTask = { parent: PARENT, status: TaskStatusEnum.OPEN } as ITask;
			component.parentLocked = true;
			fixture.detectChanges();
			await fixture.whenStable();
		});

		afterEach(() => {
			store.selectedOrganization = null;
		});

		it('shows the field but does not let it change', () => {
			expect(component.form.get('parentId').disabled).toBe(true);
		});

		it('heads the dialog as adding a subtask', () => {
			expect(component.headingKey).toBe('TASK_VIEW.ADD_SUBTASK');
		});

		it('leaves the parent out of what it answers: the opener sets it', () => {
			component.form.get('title').setValue('A subtask');

			expect(component.form.getRawValue().parentId).toBe(PARENT.id);
			expect(component.form.value).not.toHaveProperty('parentId');
		});

		it('still heads a task being edited as an edit', () => {
			component.selectedTask = { id: 'task-1', parent: PARENT } as ITask;

			expect(component.headingKey).toBe('TASKS_PAGE.EDIT_TASK');
		});
	});

	describe('optional client', () => {
		const ACME = 'client-acme';
		const GLOBEX = 'client-globex';

		const projectSelector = (): ProjectSelectorComponent =>
			fixture.debugElement.query(By.directive(ProjectSelectorComponent)).componentInstance;

		/** A project of the other client, as the project selector would report it. */
		const intranet = { id: 'project-2', name: 'Intranet', organizationContactId: GLOBEX } as IOrganizationProject;

		const selectProject = (organizationContactId: string | null) => {
			component.form.patchValue({
				project: { id: 'project-1', name: 'Website', organizationContactId },
				projectId: 'project-1'
			});
		};

		it('offers a client selector, empty by default', () => {
			expect(fixture.debugElement.query(By.directive(ContactSelectorComponent))).toBeTruthy();
			expect(component.organizationContactControl.value).toBeNull();
		});

		it('leaves the project list unfiltered while no client is picked', () => {
			expect(projectSelector().organizationContactId).toBeFalsy();
		});

		it('narrows the project list to the picked client', () => {
			component.organizationContactControl.setValue(ACME);
			fixture.detectChanges();

			expect(projectSelector().organizationContactId).toBe(ACME);
		});

		it('clears a selected project that belongs to another client', () => {
			selectProject(GLOBEX);

			component.organizationContactControl.setValue(ACME);

			expect(component.form.get('projectId').value).toBeNull();
			expect(component.form.get('project').value).toBeNull();
		});

		it("offers none of the previous list's projects while the picked client's list loads", () => {
			projectSelector().projects = [intranet];

			component.organizationContactControl.setValue(ACME);
			fixture.detectChanges();

			expect(projectSelector().projects).toEqual([]);
		});

		it('does not keep a project of another client picked in the project selector', () => {
			component.organizationContactControl.setValue(ACME);
			fixture.detectChanges();

			projectSelector().selectProject(intranet);

			expect(component.form.get('projectId').value).toBeNull();
			expect(component.form.get('project').value).toBeNull();
		});

		it('keeps a project of the picked client picked in the project selector', () => {
			const website = { id: 'project-1', name: 'Website', organizationContactId: ACME } as IOrganizationProject;
			component.organizationContactControl.setValue(ACME);
			fixture.detectChanges();

			projectSelector().selectProject(website);

			expect(component.form.get('projectId').value).toBe('project-1');
			expect(component.form.get('project').value).toEqual(website);
		});

		it("clears that project's modules with it, so none are saved on a task without a project", () => {
			selectProject(GLOBEX);
			component.availableModules = [{ id: 'module-1', name: 'Checkout' } as IOrganizationProjectModule];
			component.onModulesSelected(['module-1']);
			component.form.patchValue({ modules: ['module-1'] });

			component.organizationContactControl.setValue(ACME);

			expect(component.selectedModules).toEqual([]);
			expect(component.availableModules).toEqual([]);
			expect(component.form.get('modules').value).toEqual([]);
		});

		it('ignores modules that arrive for a project the client cleared meanwhile', async () => {
			const answer = new Subject<IPagination<IOrganizationProjectModule>>();
			jest.spyOn(TestBed.inject(OrganizationProjectModuleService), 'getAllModulesByProjectId').mockReturnValue(
				answer
			);
			component.organization = { id: 'organization-1' } as IOrganization;
			selectProject(GLOBEX); // asks for the project's modules

			component.organizationContactControl.setValue(ACME); // clears the project before they arrive
			answer.next({ items: [{ id: 'module-1', name: 'Checkout' } as IOrganizationProjectModule], total: 1 });
			await fixture.whenStable();

			expect(component.availableModules).toEqual([]);
		});

		it('names the client field with its label, for screen readers', () => {
			const input: HTMLInputElement = fixture.nativeElement.querySelector('ga-contact-selector input');

			expect(input.id).toBe('add-task-client');
			expect(fixture.nativeElement.querySelector('label[for="add-task-client"]')).toBeTruthy();
		});

		it('keeps a selected project of the picked client', () => {
			selectProject(ACME);
			component.onModulesSelected(['module-1']);

			component.organizationContactControl.setValue(ACME);

			expect(component.form.get('projectId').value).toBe('project-1');
			expect(component.selectedModules).toEqual(['module-1']);
		});

		it('keeps the selected project when the client is cleared again', () => {
			selectProject(ACME);
			component.organizationContactControl.setValue(ACME);
			fixture.detectChanges();
			expect(projectSelector().organizationContactId).toBe(ACME);

			component.organizationContactControl.setValue(null);
			fixture.detectChanges();

			expect(component.form.get('projectId').value).toBe('project-1');
			expect(projectSelector().organizationContactId).toBeFalsy();
		});

		it('never sends the client with the task', () => {
			component.organizationContactControl.setValue(ACME);

			expect(component.form.value).not.toHaveProperty('organizationContactId');
			expect(component.form.value).not.toHaveProperty('organizationContact');
		});
	});

	/*
	 * The modules a project offers load when the dialog's project changes. They used to load only because the
	 * project selector re-applied the URL's project after its first list; it no longer does that over a project
	 * the form already has, so the dialog must load them for its own starting project.
	 */
	describe("the starting project's modules", () => {
		const checkout = { id: 'module-1', name: 'Checkout' } as IOrganizationProjectModule;
		const website = { id: 'project-1', name: 'Website' } as IOrganizationProject;
		let store: Store;

		beforeEach(() => {
			jest.spyOn(TestBed.inject(OrganizationProjectModuleService), 'getAllModulesByProjectId').mockReturnValue(
				of({ items: [checkout], total: 1 })
			);
			store = TestBed.inject(Store);
			store.user = { id: 'user-1', tenantId: 'tenant-1' } as IUser;
			store.selectedOrganization = { id: 'organization-1', tenantId: 'tenant-1' } as IOrganization;
		});

		afterEach(() => {
			store.selectedProject = null;
			store.selectedOrganization = null;
		});

		const open = async (task?: ITask) => {
			const dialog = TestBed.createComponent(AddTaskDialogComponent);
			dialog.componentInstance.task = task;
			dialog.detectChanges();
			await dialog.whenStable();
			return dialog.componentInstance;
		};

		it('keeps the modules of a task saved unchanged', async () => {
			const dialog = await open({
				id: 'task-1',
				title: 'Checkout flow',
				status: TaskStatusEnum.OPEN,
				project: website,
				modules: [checkout],
				members: [],
				teams: []
			} as ITask);

			expect(dialog.availableModules).toEqual([checkout]);

			dialog.onSave();

			expect(dialog.form.get('modules').value).toEqual([checkout]);
		});

		it("offers the page's selected project's modules to a new task", async () => {
			store.selectedProject = website;

			const dialog = await open();

			expect(dialog.form.get('projectId').value).toBe('project-1');
			expect(dialog.availableModules).toEqual([checkout]);
		});
	});

	/*
	 * [GARD] Sprints belong to the organization: the Sprint field lists its running and upcoming sprints whatever the
	 * task's project, also with none. A new task opens in the current sprint; "no sprint" saves it in none. A task
	 * keeps its own project, so its time is still counted for that project.
	 */
	describe('sprint of a task', () => {
		const DAY = 24 * 60 * 60 * 1000;
		const at = (days: number) => new Date(Date.now() + days * DAY);
		const website = { id: 'project-1', name: 'Website' } as IOrganizationProject;
		const shop = { id: 'project-2', name: 'Shop' } as IOrganizationProject;
		const sprint = (id: string, from: number, to: number, extra = {}) =>
			({ id, name: id, projectId: null, startDate: at(from), endDate: at(to), ...extra }) as IOrganizationSprint;
		/** The organization's sprints, none of them in a project. */
		let organizationSprints: IOrganizationSprint[];
		const statusOf = (name: string) => ({ id: `status-${name}`, name, value: name.toLowerCase() }) as ITaskStatus;
		let store: Store;
		let getAllSprints: jest.SpyInstance;

		beforeEach(() => {
			organizationSprints = [
				sprint('Next', 7, 14),
				sprint('Ended', -21, -7),
				sprint('Now', -3, 4),
				sprint('Closed early', -3, 4, { status: 'completed' })
			];
			jest.spyOn(TestBed.inject(OrganizationProjectModuleService), 'getAllModulesByProjectId').mockReturnValue(
				of({ items: [], total: 0 })
			);
			getAllSprints = jest
				.spyOn(TestBed.inject(SprintService), 'getAllSprints')
				.mockImplementation(() => of({ items: organizationSprints, total: organizationSprints.length }));
			store = TestBed.inject(Store);
			store.user = { id: 'user-1', tenantId: 'tenant-1' } as IUser;
			store.selectedOrganization = { id: 'organization-1', tenantId: 'tenant-1' } as IOrganization;
		});

		afterEach(() => {
			store.selectedProject = null;
			store.selectedOrganization = null;
		});

		const open = async (task?: ITask) => {
			const dialog = TestBed.createComponent(AddTaskDialogComponent);
			dialog.componentInstance.task = task;
			dialog.detectChanges();
			await dialog.whenStable();
			dialog.detectChanges();
			return dialog;
		};
		const pickProject = async (dialog: ComponentFixture<AddTaskDialogComponent>, project: IOrganizationProject | null) => {
			dialog.componentInstance.form.get('projectId').setValue(project?.id ?? null);
			dialog.detectChanges();
			await dialog.whenStable();
		};
		const field = (dialog: ComponentFixture<AddTaskDialogComponent>): SprintSelectComponent =>
			dialog.debugElement.query(By.directive(SprintSelectComponent)).componentInstance;
		/** The person picks an entry of the list. */
		const pickSprint = (dialog: ComponentFixture<AddTaskDialogComponent>, id: string) =>
			dialog.debugElement
				.query(By.css('ga-sprint-select ng-select'))
				.triggerEventHandler('ngModelChange', id);
		const existing = (extra: Partial<ITask> = {}) =>
			({
				id: 'task-1',
				title: 'Checkout flow',
				status: TaskStatusEnum.OPEN,
				project: website,
				members: [],
				teams: [],
				...extra
			}) as ITask;

		it('is open without a project, listing the running and upcoming sprints of the organization', async () => {
			const fixture = await open();
			const dialog = fixture.componentInstance;

			expect(dialog.form.get('projectId').value).toBeFalsy();
			expect(dialog.form.get('organizationSprintId').enabled).toBe(true);
			expect(field(fixture).sprints().map((it) => it.name)).toEqual(['Now', 'Next']);
			// The organization's sprints alone: no project in the question, and no tasks with them.
			expect(getAllSprints).toHaveBeenCalledWith({ organizationId: 'organization-1', tenantId: 'tenant-1' }, []);
			expect(fixture.nativeElement.textContent).not.toContain('SELECT_PROJECT_FIRST');
		});

		it('puts a new task in the current sprint when the field is left alone', async () => {
			const fixture = await open();
			const dialog = fixture.componentInstance;
			await pickProject(fixture, website);
			dialog.form.get('title').setValue('Checkout flow');

			dialog.onSave();

			expect(dialog.form.value).toEqual(
				expect.objectContaining({ organizationSprintId: 'Now', projectId: 'project-1' })
			);
		});

		it('saves the task in no sprint when "no sprint" is picked', async () => {
			const fixture = await open();
			const dialog = fixture.componentInstance;

			pickSprint(fixture, NO_SPRINT);
			dialog.form.get('title').setValue('Checkout flow');
			dialog.onSave();

			expect(dialog.form.value).toHaveProperty('organizationSprintId', null);
		});

		it('opens on "no sprint" when no sprint runs today', async () => {
			organizationSprints = [sprint('Next', 7, 14), sprint('Ended', -21, -7)];

			const fixture = await open();

			expect(fixture.componentInstance.form.get('organizationSprintId').value).toBeNull();
			expect(field(fixture).sprints().map((it) => it.name)).toEqual(['Next']);
		});

		it('keeps the sprint and the list when the project changes, or is cleared', async () => {
			const fixture = await open();
			const dialog = fixture.componentInstance;
			// The sprints were read as the dialog opened (the suite's own dialog, opened before, read them too).
			const readsOnOpening = getAllSprints.mock.calls.length;
			await pickProject(fixture, website);
			pickSprint(fixture, 'Next');

			await pickProject(fixture, shop);

			expect(dialog.form.get('organizationSprintId').value).toBe('Next');
			expect(field(fixture).sprints().map((it) => it.name)).toEqual(['Now', 'Next']);

			await pickProject(fixture, null);

			expect(dialog.form.get('organizationSprintId').value).toBe('Next');
			expect(dialog.form.get('organizationSprintId').enabled).toBe(true);
			// Read once for the organization, not again for each project.
			expect(getAllSprints).toHaveBeenCalledTimes(readsOnOpening);
		});

		it('sets a new task put in a sprint by hand to open', async () => {
			const fixture = await open();
			const dialog = fixture.componentInstance;
			dialog.statusSelect.statuses$.next([statusOf('Open'), statusOf('In progress')]);
			dialog.form.get('taskStatus').setValue(statusOf('In progress'));

			pickSprint(fixture, 'Next');

			expect(dialog.form.get('taskStatus').value).toEqual(statusOf('Open'));
			dialog.form.get('title').setValue('Checkout flow');
			dialog.onSave();
			expect(dialog.form.value).toEqual(expect.objectContaining({ organizationSprintId: 'Next', status: 'Open' }));
		});

		it('leaves the status the opener gave when the task only opens in the current sprint', async () => {
			const fixture = await open({ status: 'In progress', taskStatus: statusOf('In progress') } as ITask);
			const dialog = fixture.componentInstance;
			dialog.statusSelect.statuses$.next([statusOf('Open'), statusOf('In progress')]);

			expect(dialog.form.get('organizationSprintId').value).toBe('Now');
			expect(dialog.form.get('taskStatus').value).toEqual(statusOf('In progress'));
		});

		it('shows the sprint of a task being edited, and moves it to another without touching its project', async () => {
			const fixture = await open(existing({ organizationSprintId: 'Now' }));
			const dialog = fixture.componentInstance;

			expect(dialog.form.get('organizationSprintId').value).toBe('Now');

			pickSprint(fixture, 'Next');
			dialog.onSave();

			expect(dialog.form.value).toEqual(
				expect.objectContaining({ organizationSprintId: 'Next', projectId: 'project-1' })
			);
		});

		it('puts a task of any project that had no sprint into one', async () => {
			const fixture = await open(existing({ project: shop }));
			const dialog = fixture.componentInstance;

			// An edit does not open in the current sprint by itself.
			expect(dialog.form.get('organizationSprintId').value).toBeNull();

			pickSprint(fixture, 'Now');
			dialog.onSave();

			expect(dialog.form.value).toEqual(
				expect.objectContaining({ organizationSprintId: 'Now', projectId: 'project-2' })
			);
		});

		it('takes an edited task out of its sprint with "no sprint"', async () => {
			const fixture = await open(existing({ organizationSprintId: 'Now' }));
			const dialog = fixture.componentInstance;

			pickSprint(fixture, NO_SPRINT);
			dialog.onSave();

			expect(dialog.form.value).toHaveProperty('organizationSprintId', null);
		});

		it('does not state the sprint of an edited task whose sprint was left alone', async () => {
			const fixture = await open(existing({ organizationSprintId: 'Now' }));
			const dialog = fixture.componentInstance;
			dialog.form.get('title').setValue('Checkout flow, renamed');

			dialog.onSave();

			expect(dialog.form.value).not.toHaveProperty('organizationSprintId');
		});

		it('names the ended sprint an edited task is still in', async () => {
			const fixture = await open(existing({ organizationSprintId: 'Ended' }));
			fixture.detectChanges();

			expect(fixture.nativeElement.querySelector('ga-sprint-select').textContent).toContain('Ended');
		});

		it('names the field with its label, for screen readers', async () => {
			const fixture = await open();

			expect(fixture.nativeElement.querySelector('ga-sprint-select input').id).toBe('add-task-sprint');
			expect(fixture.nativeElement.querySelector('label[for="add-task-sprint"]')).toBeTruthy();
		});
	});

	/*
	 * Escape in an open list closes the list, not the dialog. The dialog (Nebular) closes on Escape's keyup heard on
	 * the document; that listener stands in for it here.
	 */
	describe('Escape', () => {
		let dialogClosed: jest.Mock;
		const closeOnEsc = (event: KeyboardEvent) => event.key === 'Escape' && dialogClosed();
		const escape = (target: EventTarget) => {
			target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
		};

		beforeEach(() => {
			dialogClosed = jest.fn();
			document.addEventListener('keyup', closeOnEsc);
		});

		afterEach(() => {
			document.removeEventListener('keyup', closeOnEsc);
			document.querySelectorAll('.ng-dropdown-panel, nb-option-list').forEach((it) => it.remove());
		});

		it.each([
			['a sprint or project list', 'div', 'ng-dropdown-panel'],
			["the modules' list", 'nb-option-list', '']
		])('closes only %s that is open', (_case, tag, className) => {
			const list = document.createElement(tag);
			if (className) list.className = className;
			document.body.appendChild(list);

			escape(fixture.nativeElement);

			expect(dialogClosed).not.toHaveBeenCalled();
		});

		it("closes the due date's calendar, which does not close itself on Escape, and not the dialog", () => {
			const hide = jest.fn();
			component.dueDatePicker = { isShown: true, hide } as any;
			const calendar = document.createElement('nb-datepicker-container');
			document.body.appendChild(calendar);

			escape(fixture.nativeElement);
			calendar.remove();

			expect(hide).toHaveBeenCalledTimes(1);
			expect(dialogClosed).not.toHaveBeenCalled();
		});

		it('closes the dialog when no list is open', () => {
			escape(fixture.nativeElement);

			expect(dialogClosed).toHaveBeenCalledTimes(1);
		});

		it('closes the dialog on the next Escape, once the list has closed', () => {
			const list = document.createElement('div');
			list.className = 'ng-dropdown-panel';
			document.body.appendChild(list);
			escape(fixture.nativeElement);
			list.remove();

			escape(fixture.nativeElement);

			expect(dialogClosed).toHaveBeenCalledTimes(1);
		});
	});
});
