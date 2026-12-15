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
	 * A new task can go straight into a running or upcoming sprint of its project, as open. A sprint belongs to one
	 * project, so the field waits for a project, and a sprint of another project does not stay picked.
	 */
	describe('sprint of a new task', () => {
		const DAY = 24 * 60 * 60 * 1000;
		const at = (days: number) => new Date(Date.now() + days * DAY);
		const website = { id: 'project-1', name: 'Website' } as IOrganizationProject;
		const shop = { id: 'project-2', name: 'Shop' } as IOrganizationProject;
		const sprint = (id: string, projectId: string, from: number, to: number, extra = {}) =>
			({ id, name: id, projectId, startDate: at(from), endDate: at(to), ...extra }) as IOrganizationSprint;
		const sprints: Record<string, IOrganizationSprint[]> = {
			'project-1': [
				sprint('Next', 'project-1', 7, 14),
				sprint('Ended', 'project-1', -21, -7),
				sprint('Now', 'project-1', -3, 4),
				sprint('Closed early', 'project-1', -3, 4, { status: 'completed' })
			],
			'project-2': [sprint('Shop now', 'project-2', -1, 6)]
		};
		const statusOf = (name: string) => ({ id: `status-${name}`, name, value: name.toLowerCase() }) as ITaskStatus;
		let store: Store;
		let getAllSprints: jest.SpyInstance;

		beforeEach(() => {
			jest.spyOn(TestBed.inject(OrganizationProjectModuleService), 'getAllModulesByProjectId').mockReturnValue(
				of({ items: [], total: 0 })
			);
			getAllSprints = jest
				.spyOn(TestBed.inject(SprintService), 'getAllSprints')
				.mockImplementation(({ projectId }) => of({ items: sprints[projectId] ?? [], total: 0 }));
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
			return dialog;
		};
		const pickProject = async (dialog: ComponentFixture<AddTaskDialogComponent>, project: IOrganizationProject) => {
			dialog.componentInstance.form.get('projectId').setValue(project.id);
			dialog.detectChanges();
			await dialog.whenStable();
		};

		it('waits for a project: no sprint can be picked without one', async () => {
			const { componentInstance: dialog } = await open();

			expect(dialog.form.get('organizationSprintId').disabled).toBe(true);
			expect(dialog.availableSprints).toEqual([]);
			expect(dialog.form.value.organizationSprintId).toBeUndefined();
		});

		it("offers the project's running and upcoming sprints, the running one first, alone", async () => {
			const fixture = await open();
			await pickProject(fixture, website);
			const dialog = fixture.componentInstance;

			expect(dialog.form.get('organizationSprintId').enabled).toBe(true);
			expect(dialog.availableSprints.map((it) => it.name)).toEqual(['Now', 'Next']);
			// The sprints alone: their tasks are not needed for a list of names.
			expect(getAllSprints).toHaveBeenLastCalledWith(
				{ projectId: 'project-1', organizationId: 'organization-1', tenantId: 'tenant-1' },
				[]
			);
		});

		it('saves the task in the picked sprint, as open', async () => {
			const fixture = await open();
			await pickProject(fixture, website);
			const dialog = fixture.componentInstance;
			dialog.statusSelect.statuses$.next([statusOf('Open'), statusOf('In progress')]);
			dialog.form.get('taskStatus').setValue(statusOf('In progress'));

			dialog.form.get('organizationSprintId').setValue('Now');

			expect(dialog.form.get('taskStatus').value).toEqual(statusOf('Open'));
			dialog.form.get('title').setValue('Checkout flow');
			dialog.onSave();
			expect(dialog.form.value).toEqual(expect.objectContaining({ organizationSprintId: 'Now', status: 'Open' }));
		});

		it('clears the sprint with its ×, so the task is saved in none', async () => {
			const fixture = await open();
			await pickProject(fixture, website);
			const dialog = fixture.componentInstance;
			dialog.form.get('organizationSprintId').setValue('Now');
			fixture.detectChanges();

			const field = fixture.debugElement.query(By.css('ng-select[formcontrolname="organizationSprintId"]'));
			field.nativeElement.querySelector('.ng-clear-wrapper').click();
			fixture.detectChanges();

			expect(dialog.form.get('organizationSprintId').value).toBeNull();
			expect(dialog.form.get('organizationSprintId').enabled).toBe(true);
		});

		it('clears a sprint of the project left behind, and lists the new project\'s sprints', async () => {
			const fixture = await open();
			await pickProject(fixture, website);
			const dialog = fixture.componentInstance;
			dialog.form.get('organizationSprintId').setValue('Now');

			await pickProject(fixture, shop);

			expect(dialog.form.get('organizationSprintId').value).toBeNull();
			expect(dialog.availableSprints.map((it) => it.name)).toEqual(['Shop now']);
		});

		it('keeps the sprint when the same project is set again', async () => {
			const fixture = await open();
			await pickProject(fixture, website);
			const dialog = fixture.componentInstance;
			dialog.form.get('organizationSprintId').setValue('Now');

			await pickProject(fixture, website);

			expect(dialog.form.get('organizationSprintId').value).toBe('Now');
		});

		it('clears the sprint once the project is cleared, and shuts the field', async () => {
			const fixture = await open();
			await pickProject(fixture, website);
			const dialog = fixture.componentInstance;
			dialog.form.get('organizationSprintId').setValue('Now');

			dialog.form.get('projectId').setValue(null);
			await fixture.whenStable();

			expect(dialog.form.get('organizationSprintId').disabled).toBe(true);
			expect(dialog.form.value.organizationSprintId).toBeUndefined();
		});

		it('is not offered on a task being edited, which keeps its sprint', async () => {
			const fixture = await open({
				id: 'task-1',
				title: 'Checkout flow',
				status: TaskStatusEnum.OPEN,
				project: website,
				organizationSprintId: 'Now',
				members: [],
				teams: []
			} as ITask);

			expect(fixture.debugElement.query(By.css('ng-select[formcontrolname="organizationSprintId"]'))).toBeNull();
			expect(fixture.componentInstance.form.value.organizationSprintId).toBeUndefined();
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
