// Must stay first: see timer.service.spec.ts.
import '../../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Task } from '../../core/entities/internal';
import {
	ITaskProjectCorrection,
	ITrackedContext,
	TASK_PROJECT_MISMATCH,
	TaskProjectMismatch,
	assertEditKeepsTaskInProject,
	projectIdAgreeingWithTask
} from './organization-tracking-requirements';

/**
 * GARD: a time entry that names a project and a task of ANOTHER project (the desktop timer kept the task selected
 * after its project changed) is no longer written as sent. A timer or a tracker upload is filed under the task's
 * project, so no time is lost; an entry a person fills in is refused with a 400 they can read.
 */

const EMPLOYEE = { employeeId: 'employee-1', organizationId: 'organization-1', tenantId: 'tenant-1' };

/** A manager that knows one task, in the employee's organization. */
function managerWithTask(task: { id: string; projectId: string | null } | null) {
	const findOne = jest.fn(async () => task);
	return { manager: { findOne } as unknown as EntityManager, findOne };
}

describe('projectIdAgreeingWithTask', () => {
	it.each([TaskProjectMismatch.CORRECT, TaskProjectMismatch.REFUSE])(
		'keeps the project the task is in (%s)',
		async (onMismatch) => {
			const { manager, findOne } = managerWithTask({ id: 'task-1', projectId: 'project-a' });
			const context = { projectId: 'project-a', taskId: 'task-1' };

			const projectId = await projectIdAgreeingWithTask(manager, EMPLOYEE, context, onMismatch);

			expect(projectId).toBe('project-a');
			expect(findOne).toHaveBeenCalledWith(Task, {
				where: { id: 'task-1', tenantId: 'tenant-1', organizationId: 'organization-1' },
				select: { id: true, projectId: true }
			});
		}
	);

	it("files the entry under the task's project and tells of it, when it corrects", async () => {
		const { manager } = managerWithTask({ id: 'task-1', projectId: 'project-of-task' });
		const corrections: ITaskProjectCorrection[] = [];

		const projectId = await projectIdAgreeingWithTask(
			manager,
			EMPLOYEE,
			{ projectId: 'project-other', taskId: 'task-1' },
			TaskProjectMismatch.CORRECT,
			(correction) => corrections.push(correction)
		);

		expect(projectId).toBe('project-of-task');
		expect(corrections).toEqual([
			{ taskId: 'task-1', sentProjectId: 'project-other', taskProjectId: 'project-of-task' }
		]);
	});

	it('refuses the entry with a 400 in Polish and English that names both fields, when it refuses', async () => {
		const { manager } = managerWithTask({ id: 'task-1', projectId: 'project-of-task' });
		const corrected = jest.fn();

		const error = await projectIdAgreeingWithTask(
			manager,
			EMPLOYEE,
			{ projectId: 'project-other', taskId: 'task-1' },
			TaskProjectMismatch.REFUSE,
			corrected
		).catch((caught) => caught);

		expect(error).toBeInstanceOf(BadRequestException);
		expect(error.getStatus()).toBe(400);
		expect(error.getResponse()).toMatchObject({
			code: TASK_PROJECT_MISMATCH,
			fields: ['projectId', 'taskId'],
			projectId: 'project-other',
			taskId: 'task-1',
			taskProjectId: 'project-of-task'
		});
		expect(error.getResponse().message).toContain('Zadanie należy do innego projektu');
		expect(error.getResponse().message).toContain('The task belongs to another project');
		expect(corrected).not.toHaveBeenCalled();
	});

	it.each<[string, ITrackedContext]>([
		['no task', { projectId: 'project-a' }],
		['no project', { taskId: 'task-1' }],
		['neither', {}],
		['an empty project', { projectId: null, taskId: 'task-1' }]
	])('leaves an entry with %s as sent, without reading the task', async (_name, context) => {
		const { manager, findOne } = managerWithTask({ id: 'task-1', projectId: 'project-of-task' });

		const projectId = await projectIdAgreeingWithTask(manager, EMPLOYEE, context, TaskProjectMismatch.REFUSE);

		expect(projectId).toBe(context.projectId);
		expect(findOne).not.toHaveBeenCalled();
	});

	it.each([
		['a task without a project', { id: 'task-1', projectId: null }],
		['a task that is not found in the organization', null]
	])('leaves the project as sent for %s', async (_name, task) => {
		const { manager } = managerWithTask(task);
		const context = { projectId: 'project-a', taskId: 'task-1' };

		const projectId = await projectIdAgreeingWithTask(manager, EMPLOYEE, context, TaskProjectMismatch.REFUSE);

		expect(projectId).toBe('project-a');
	});
});

describe('assertEditKeepsTaskInProject', () => {
	const STORED_MISMATCH = { projectId: 'project-other', taskId: 'task-1' };

	it('lets an entry stored with a mismatched pair keep it, without reading the task', async () => {
		const { manager, findOne } = managerWithTask({ id: 'task-1', projectId: 'project-of-task' });

		await assertEditKeepsTaskInProject(manager, EMPLOYEE, STORED_MISMATCH, { ...STORED_MISMATCH });

		expect(findOne).not.toHaveBeenCalled();
	});

	it.each([
		['the project', { projectId: 'project-third', taskId: 'task-1' }],
		['the task', { projectId: 'project-other', taskId: 'task-2' }]
	])('refuses an edit that changes %s and leaves a mismatched pair', async (_name, edited) => {
		const { manager } = managerWithTask({ id: edited.taskId, projectId: 'project-of-task' });

		const error = await assertEditKeepsTaskInProject(manager, EMPLOYEE, STORED_MISMATCH, edited).catch(
			(caught) => caught
		);

		expect(error).toBeInstanceOf(BadRequestException);
		expect(error.getResponse()).toMatchObject({ code: TASK_PROJECT_MISMATCH });
	});

	it('accepts an edit that puts the entry under the project of its task', async () => {
		const { manager } = managerWithTask({ id: 'task-1', projectId: 'project-of-task' });
		const edited = { projectId: 'project-of-task', taskId: 'task-1' };

		await expect(assertEditKeepsTaskInProject(manager, EMPLOYEE, STORED_MISMATCH, edited)).resolves.toBeUndefined();
	});

	it('accepts an edit that takes the task off the entry', async () => {
		const { manager, findOne } = managerWithTask({ id: 'task-1', projectId: 'project-of-task' });
		const edited = { projectId: 'project-other', taskId: null };

		await expect(assertEditKeepsTaskInProject(manager, EMPLOYEE, STORED_MISMATCH, edited)).resolves.toBeUndefined();
		expect(findOne).not.toHaveBeenCalled();
	});
});
