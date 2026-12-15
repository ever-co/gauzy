import { of } from 'rxjs';
import { IOrganization, IOrganizationSprint, ITask, IUser } from '@gauzy/contracts';
import { AuthService, SprintService, Store, TasksService, ToastrService } from '@gauzy/ui-core/core';
import { TaskSelectorComponent } from './task.component';

/**
 * [GARD] A task added in the task selector by its title alone (the quick way to add one) goes into the organization's
 * current sprint, like a task made in the task form, and keeps the project it is added for.
 */
describe('TaskSelectorComponent: the sprint of a task added by its title', () => {
	const DAY = 24 * 60 * 60 * 1000;
	const at = (days: number) => new Date(Date.now() + days * DAY);
	const sprint = (id: string, from: number, to: number) =>
		({ id, name: id, projectId: null, startDate: at(from), endDate: at(to) }) as IOrganizationSprint;

	let createTask: jest.Mock;
	let getOrganizationSprints: jest.Mock;
	let selector: TaskSelectorComponent;

	beforeEach(() => {
		createTask = jest.fn((task: ITask) => of({ id: 'task-new', ...task }));
		getOrganizationSprints = jest.fn().mockResolvedValue([sprint('Ended', -14, -8), sprint('Now', -1, 3), sprint('Next', 6, 10)]);
		selector = new TaskSelectorComponent(
			{ createTask } as unknown as TasksService,
			{ error: jest.fn() } as unknown as ToastrService,
			{ user: { id: 'user-1', employee: { id: 'employee-1' } } as IUser } as unknown as Store,
			{} as AuthService,
			{ getOrganizationSprints } as unknown as SprintService
		);
		selector.organization = { id: 'organization-1', tenantId: 'tenant-1' } as IOrganization;
	});

	it('puts the task in the current sprint of the organization, in the project it is added for', async () => {
		selector.projectId = 'project-urbanisci';

		await selector.createNew('Mapa zasadnicza');

		expect(getOrganizationSprints).toHaveBeenCalledWith('organization-1', 'tenant-1');
		expect(createTask).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Mapa zasadnicza', projectId: 'project-urbanisci', organizationSprintId: 'Now' })
		);
	});

	it('puts a task without a project in the current sprint too', async () => {
		await selector.createNew('Telefon do gminy');

		const task = createTask.mock.calls[0][0];
		expect(task.organizationSprintId).toBe('Now');
		expect(task).not.toHaveProperty('projectId');
	});

	it('leaves the task in no sprint when none runs today, or the sprints cannot be read', async () => {
		getOrganizationSprints.mockResolvedValue([sprint('Next', 6, 10)]);
		await selector.createNew('First');
		getOrganizationSprints.mockResolvedValue([]);
		await selector.createNew('Second');

		expect(createTask).toHaveBeenCalledTimes(2);
		for (const [task] of createTask.mock.calls) {
			expect(task).not.toHaveProperty('organizationSprintId');
		}
	});
});
