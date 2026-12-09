/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: an entity decorator is undefined when
 * the entity applies it if the graph is entered through anything but the entities.
 */
import '../core/entities/internal';

import { HttpStatus } from '@nestjs/common';
import { CommandBus, ICommand } from '@nestjs/cqrs';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import {
	ITaskCreateInput,
	ITaskLinkedIssueCreateInput,
	ITaskTemplateDependency,
	ITaskTemplateTask,
	ITaskTemplateWorkingCalendar,
	TaskRelatedIssuesRelationEnum,
	TaskTemplateDependencyKindEnum,
	TaskTemplateKindEnum
} from '@gauzy/contracts';
import { coreEntities } from '../core/entities';
import {
	OfficialHoliday,
	Organization,
	OrganizationProject,
	TaskTemplate,
	TaskTemplateDependency,
	TaskTemplateTask,
	Tenant
} from '../core/entities/internal';
import { ApiErrorCode, ApiException } from '../core/errors';
import { insertRow } from '../database/testing/insert-row';
import { OfficialHolidayService } from '../official-holiday/official-holiday.service';
import { TypeOrmOfficialHolidayRepository } from '../official-holiday/repository/type-orm-official-holiday.repository';
import { MikroOrmOfficialHolidayRepository } from '../official-holiday/repository/mikro-orm-official-holiday.repository';
import { OrganizationProjectService } from '../organization-project/organization-project.service';
import { TaskCreateCommand } from '../tasks/commands/task-create.command';
import { TaskLinkedIssueCreateCommand } from '../tasks/linked-issue/commands/task-linked-issue-create.command';
import { TaskTemplateService } from './task-template.service';
import { WorkingDayLine } from './task-template-dates';
import { TASK_TEMPLATE_MAX_WORKING_DAYS } from './task-template-plan';
import { TypeOrmTaskTemplateRepository } from './repository/type-orm-task-template.repository';
import { MikroOrmTaskTemplateRepository } from './repository/mikro-orm-task-template.repository';

const TENANT = '94640000-0000-4000-8000-00000000000a';
const ORGANIZATION = '94640000-0000-4000-8000-0000000000a1';
const PROJECT = '94640000-0000-4000-8000-0000000000b1';
const TEMPLATE = '94640000-0000-4000-8000-0000000000c1';
const SCOPE = { tenantId: TENANT, organizationId: ORGANIZATION };

function templateTask(key: string, fields: Partial<ITaskTemplateTask> = {}): ITaskTemplateTask {
	return {
		...SCOPE,
		templateId: TEMPLATE,
		key,
		title: `Task ${key}`,
		offsetDays: 0,
		durationDays: 1,
		sortOrder: 0,
		...fields
	};
}

function dependency(
	fromKey: string,
	toKey: string,
	fields: Partial<ITaskTemplateDependency> = {}
): ITaskTemplateDependency {
	return {
		...SCOPE,
		templateId: TEMPLATE,
		fromKey,
		toKey,
		kind: TaskTemplateDependencyKindEnum.FINISH_TO_START,
		lagDays: 0,
		...fields
	};
}

function template(
	tasks: ITaskTemplateTask[],
	dependencies: ITaskTemplateDependency[] = [],
	fields: Partial<TaskTemplate> = {}
): TaskTemplate {
	return Object.assign(new TaskTemplate(), {
		...SCOPE,
		id: TEMPLATE,
		kind: TaskTemplateKindEnum.PROJECT,
		name: 'Website build',
		isActive: true,
		isArchived: false,
		tasks,
		dependencies,
		...fields
	});
}

/** A command bus that answers each task create with `task-<key title>` and each link with `link-<n>`. */
function recordingCommandBus() {
	const commands: ICommand[] = [];
	const execute = jest.fn(async (command: ICommand) => {
		commands.push(command);
		if (command instanceof TaskCreateCommand) {
			return { id: `task-${command.input.title}` };
		}
		return { id: `link-${commands.length}` };
	});
	const taskInputs = () =>
		commands
			.filter((command) => command instanceof TaskCreateCommand)
			.map((command) => (command as TaskCreateCommand).input);
	const linkInputs = () =>
		commands
			.filter((command) => command instanceof TaskLinkedIssueCreateCommand)
			.map((command) => (command as TaskLinkedIssueCreateCommand).input);
	return { commandBus: { execute } as unknown as CommandBus, execute, taskInputs, linkInputs };
}

interface IServiceFixture {
	service: TaskTemplateService;
	execute: jest.Mock;
	taskInputs: () => ITaskCreateInput[];
	linkInputs: () => ITaskLinkedIssueCreateInput[];
	holidays: jest.Mock;
	projects: jest.Mock;
}

/** The service with its template read, project check and official holidays answered in memory. */
function serviceFor(
	stored: TaskTemplate,
	holidayRows: Array<Partial<OfficialHoliday>> = [],
	projectCount = 1
): IServiceFixture {
	const bus = recordingCommandBus();
	const holidays = jest.fn(async () => holidayRows);
	const projects = jest.fn(async () => projectCount);
	const service = new TaskTemplateService(
		{} as TypeOrmTaskTemplateRepository,
		{} as MikroOrmTaskTemplateRepository,
		{ find: holidays } as unknown as OfficialHolidayService,
		{ countBy: projects } as unknown as OrganizationProjectService,
		bus.commandBus
	);
	jest.spyOn(service, 'findOneByIdString').mockResolvedValue(stored);
	return {
		service,
		execute: bus.execute,
		taskInputs: bus.taskInputs,
		linkInputs: bus.linkInputs,
		holidays,
		projects
	};
}

async function refusal(promise: Promise<unknown>): Promise<ApiException> {
	const error = await promise.then(
		() => null,
		(reason: unknown) => reason
	);
	expect(error).toBeInstanceOf(ApiException);
	return error as ApiException;
}

/** Every tenth task is a parent, and the nine after it are its children. */
function parentKeyOfTenth(index: number): string | null {
	const offsetInGroup = index % 10;
	if (offsetInGroup === 0) {
		return null;
	}
	return `t${index - offsetInGroup}`;
}

describe('TaskTemplateService.instantiate', () => {
	it('dates the tasks on working days, past Saturday, Sunday and the official holidays, and creates nothing in a preview', async () => {
		// Wednesday 23 December 2026; Friday the 25th is a holiday of the organization.
		const { service, execute, holidays } = serviceFor(
			template([
				templateTask('design', { offsetDays: 0, durationDays: 3 }),
				templateTask('kickoff', { offsetDays: -1, durationDays: 1 }),
				templateTask('review', { offsetDays: 3, durationDays: 0, isMilestone: true }),
				templateTask('prepare', { offsetDays: -3, durationDays: 4 })
			]),
			[{ date: '2026-12-25' as unknown as Date, isRecurring: false }]
		);

		const plan = await service.instantiate(TEMPLATE, PROJECT, '2026-12-23', { preview: true });

		const days = Object.fromEntries(plan.tasks.map((task) => [task.key, [task.startDay, task.dueDay]]));
		expect(days).toEqual({
			design: ['2026-12-23', '2026-12-28'],
			kickoff: ['2026-12-22', '2026-12-22'],
			review: ['2026-12-29', '2026-12-29'],
			prepare: ['2026-12-18', '2026-12-23']
		});
		expect(plan).toMatchObject({
			templateId: TEMPLATE,
			projectId: PROJECT,
			anchorDay: '2026-12-23',
			preview: true
		});
		expect(plan.tasks.every((task) => task.taskId === null)).toBe(true);
		expect(holidays).toHaveBeenCalledWith({ where: SCOPE });
		expect(execute).not.toHaveBeenCalled();
	});

	it('starts on the first working day on or after an anchor that is not one', async () => {
		const { service } = serviceFor(template([templateTask('design'), templateTask('kickoff', { offsetDays: -1 })]));

		// Saturday 26 December 2026.
		const plan = await service.instantiate(TEMPLATE, PROJECT, '2026-12-26', { preview: true });

		expect(plan.tasks.map((task) => [task.key, task.startDay])).toEqual([
			['design', '2026-12-28'],
			['kickoff', '2026-12-25']
		]);
	});

	it.each([
		['an afternoon instant in UTC', '2026-12-01T15:00:00.000Z', 'UTC', '2026-12-01'],
		['an instant late in the evening of the zone', '2026-12-01T22:30:00.000Z', 'America/New_York', '2026-12-01'],
		['an instant already the next day in the zone', '2026-11-30T16:00:00.000Z', 'Asia/Tokyo', '2026-12-01']
	])('counts from the day %s falls on', async (_case, anchor, timeZone, anchorDay) => {
		const { service } = serviceFor(template([templateTask('design')]));

		const plan = await service.instantiate(TEMPLATE, PROJECT, new Date(anchor), { preview: true, timeZone });

		expect(plan.anchorDay).toBe(anchorDay);
		expect(plan.tasks[0].startDay).toBe(anchorDay);
	});

	it('refuses an anchor that is not a date', async () => {
		const { service } = serviceFor(template([templateTask('design')]));

		const error = await refusal(service.instantiate(TEMPLATE, PROJECT, 'not a date', { preview: true }));

		expect(error.getStatus()).toBe(HttpStatus.BAD_REQUEST);
		expect(error.code).toBe(ApiErrorCode.VALIDATION_FAILED);
	});

	it('reads the working days from the calendar the caller passes, not from the official holidays', async () => {
		const { service, holidays } = serviceFor(template([templateTask('design', { durationDays: 3 })]));
		const calendar: ITaskTemplateWorkingCalendar = {
			nonWorkingDays: jest.fn(async (from: string, to: string) =>
				['2026-12-24', '2026-12-25'].filter((day) => day >= from && day <= to)
			)
		};

		const plan = await service.instantiate(TEMPLATE, PROJECT, '2026-12-23', { preview: true, calendar });

		// The caller's calendar works on Saturday and Sunday.
		expect(plan.tasks[0]).toMatchObject({ startDay: '2026-12-23', dueDay: '2026-12-27' });
		expect(holidays).not.toHaveBeenCalled();
	});

	it('writes a dependency as its predecessor blocking its successor, the way a link reads from the task it starts', async () => {
		// A link reads "taskFrom <action> taskTo": the task page lists it on `build` as written (blocks review) and on
		// `review` turned round (is blocked by build), as the Jira sync writes "blocks" links.
		const { service, linkInputs } = serviceFor(
			template(
				[templateTask('review', { sortOrder: 1, offsetDays: 3 }), templateTask('build', { sortOrder: 2 })],
				[dependency('build', 'review')]
			)
		);

		await service.instantiate(TEMPLATE, PROJECT, '2026-12-01');

		expect(linkInputs()).toEqual([
			expect.objectContaining({
				taskFromId: 'task-Task build',
				taskToId: 'task-Task review',
				action: TaskRelatedIssuesRelationEnum.BLOCKS
			})
		]);
	});

	it('creates parents before their children and remaps parents and blocking links onto the new tasks', async () => {
		const { service, taskInputs, linkInputs } = serviceFor(
			template(
				[
					templateTask('build', { parentKey: 'phase', sortOrder: 1 }),
					templateTask('phase', { sortOrder: 2 }),
					templateTask('qa', { sortOrder: 3, offsetDays: 2 })
				],
				[dependency('build', 'qa', { kind: TaskTemplateDependencyKindEnum.START_TO_START, lagDays: 1 })]
			)
		);

		const result = await service.instantiate(TEMPLATE, PROJECT, '2026-12-01');

		expect(taskInputs().map((input) => [input.title, input.parentId])).toEqual([
			['Task phase', undefined],
			['Task build', 'task-Task phase'],
			['Task qa', undefined]
		]);
		expect(taskInputs()[0]).toMatchObject({
			...SCOPE,
			projectId: PROJECT,
			startDate: new Date('2026-12-01T00:00:00.000Z')
		});
		expect(linkInputs()).toEqual([
			{
				...SCOPE,
				taskFromId: 'task-Task build',
				taskToId: 'task-Task qa',
				action: TaskRelatedIssuesRelationEnum.BLOCKS
			}
		]);
		expect(result.tasks.find((task) => task.key === 'build')).toMatchObject({
			taskId: 'task-Task build',
			parentKey: 'phase',
			parentTaskId: 'task-Task phase'
		});
		expect(result.links).toEqual([
			{
				fromKey: 'build',
				toKey: 'qa',
				kind: 'SS',
				lagDays: 1,
				createsLink: true,
				predecessorTaskId: 'task-Task build',
				successorTaskId: 'task-Task qa',
				taskLinkedIssueId: 'link-4'
			}
		]);
	});

	it('creates only the tasks createTask accepts, each under its nearest created ancestor', async () => {
		const { service, taskInputs, linkInputs } = serviceFor(
			template(
				[
					templateTask('phase', { sortOrder: 1 }),
					templateTask('group', { parentKey: 'phase', sortOrder: 2 }),
					templateTask('leaf', { parentKey: 'group', sortOrder: 3, offsetDays: 1 })
				],
				[dependency('group', 'leaf')]
			)
		);

		const result = await service.instantiate(TEMPLATE, PROJECT, '2026-12-01', {
			createTask: (task) => task.key !== 'group'
		});

		expect(taskInputs().map((input) => [input.title, input.parentId])).toEqual([
			['Task phase', undefined],
			['Task leaf', 'task-Task phase']
		]);
		expect(linkInputs()).toEqual([]);
		expect(result.tasks.find((task) => task.key === 'group')).toMatchObject({
			createsTask: false,
			taskId: null,
			startDay: '2026-12-01'
		});
		expect(result.links[0]).toMatchObject({ createsLink: false, taskLinkedIssueId: null });
	});

	it('carries the estimate in seconds and the issue type, and what taskInput adds never moves the task', async () => {
		const { service, taskInputs } = serviceFor(
			template([templateTask('design', { estimate: 7.5, issueTypeId: 'issue-type-1', description: 'Mock-ups' })])
		);

		await service.instantiate(TEMPLATE, PROJECT, '2026-12-01', {
			timeZone: 'Europe/Paris',
			taskInput: () => ({ projectId: 'another-project', organizationId: 'another-organization', public: true })
		});

		expect(taskInputs()[0]).toMatchObject({
			...SCOPE,
			projectId: PROJECT,
			public: true,
			estimate: 27000,
			taskTypeId: 'issue-type-1',
			description: 'Mock-ups',
			startDate: new Date('2026-11-30T23:00:00.000Z')
		});
	});

	it('sends only the issue type of the template, and keeps the one taskInput adds to a task without one', async () => {
		const { service, taskInputs } = serviceFor(
			template([
				templateTask('design', { issueTypeId: 'issue-type-1', sortOrder: 1 }),
				templateTask('build', { sortOrder: 2 })
			])
		);
		const callerType = {
			taskTypeId: 'issue-type-2',
			taskType: { id: 'issue-type-2', name: 'Bug' }
		} as Partial<ITaskCreateInput>;

		await service.instantiate(TEMPLATE, PROJECT, '2026-12-01', { taskInput: () => callerType });

		const [design, build] = taskInputs();
		expect(design).toMatchObject({ taskTypeId: 'issue-type-1' });
		expect(design).not.toHaveProperty('taskType');
		expect(build).toMatchObject(callerType);
	});

	it('keeps the parent and the project the plan gives over the ones taskInput adds, a root task included', async () => {
		const { service, taskInputs } = serviceFor(
			template([
				templateTask('phase', { sortOrder: 1 }),
				templateTask('build', { parentKey: 'phase', sortOrder: 2 })
			])
		);
		const foreign = {
			parentId: 'foreign-parent',
			parent: { id: 'foreign-parent', title: 'Foreign' },
			project: { id: 'another-project', name: 'Another' },
			organization: { id: 'another-organization' },
			tenant: { id: 'another-tenant' }
		} as Partial<ITaskCreateInput>;

		const result = await service.instantiate(TEMPLATE, PROJECT, '2026-12-01', { taskInput: () => foreign });

		const [phase, build] = taskInputs();
		for (const field of ['parentId', 'parent', 'project', 'organization', 'tenant']) {
			expect(phase).not.toHaveProperty(field);
		}
		expect(build).toMatchObject({ ...SCOPE, projectId: PROJECT, parentId: 'task-Task phase' });
		expect(build).not.toHaveProperty('parent');
		expect(result.tasks.map((task) => [task.key, task.parentTaskId])).toEqual([
			['phase', null],
			['build', 'task-Task phase']
		]);
	});

	it.each([
		['inactive', { isActive: false }],
		['archived', { isArchived: true }]
	])('refuses an %s template and creates nothing', async (_state, fields) => {
		const { service, execute } = serviceFor(template([templateTask('design')], [], fields));

		const error = await refusal(service.instantiate(TEMPLATE, PROJECT, '2026-12-01'));

		expect(error.code).toBe(ApiErrorCode.TASK_TEMPLATE_INACTIVE);
		expect(error.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
		expect(execute).not.toHaveBeenCalled();
	});

	it('reads only a template of the kind the caller names', async () => {
		const { service } = serviceFor(template([templateTask('design')]));

		await service.instantiate(TEMPLATE, PROJECT, '2026-12-01', {
			kind: TaskTemplateKindEnum.HR_ONBOARDING,
			preview: true
		});

		expect(service.findOneByIdString).toHaveBeenCalledWith(TEMPLATE, {
			where: { kind: TaskTemplateKindEnum.HR_ONBOARDING },
			relations: { tasks: true, dependencies: true }
		});
	});

	it('refuses a project outside the template organization, even in a preview', async () => {
		const { service, execute, projects } = serviceFor(template([templateTask('design')]), [], 0);

		const error = await refusal(service.instantiate(TEMPLATE, PROJECT, '2026-12-01', { preview: true }));

		expect(error.getStatus()).toBe(HttpStatus.NOT_FOUND);
		expect(projects).toHaveBeenCalledWith({ id: PROJECT, ...SCOPE });
		expect(execute).not.toHaveBeenCalled();
	});

	it.each([
		['a parent it does not hold', [templateTask('build', { parentKey: 'phase' })], []],
		[
			'parents in a cycle',
			[templateTask('build', { parentKey: 'qa' }), templateTask('qa', { parentKey: 'build' })],
			[]
		],
		['a dependency on a task it does not hold', [templateTask('build')], [dependency('build', 'qa')]],
		['a task that depends on itself', [templateTask('build')], [dependency('build', 'build')]]
	])('refuses a template with %s before creating anything', async (_case, tasks, dependencies) => {
		const { service, execute } = serviceFor(template(tasks, dependencies));

		const error = await refusal(service.instantiate(TEMPLATE, PROJECT, '2026-12-01'));

		expect(error.code).toBe(ApiErrorCode.TASK_TEMPLATE_INVALID);
		expect(execute).not.toHaveBeenCalled();
	});

	it('refuses dependencies that close a cycle, naming the chain, even in a preview', async () => {
		const { service, execute } = serviceFor(
			template(
				[templateTask('build'), templateTask('qa'), templateTask('review'), templateTask('docs')],
				[
					dependency('docs', 'build'),
					dependency('build', 'qa'),
					dependency('qa', 'review'),
					dependency('review', 'build')
				]
			)
		);

		const error = await refusal(service.instantiate(TEMPLATE, PROJECT, '2026-12-01', { preview: true }));

		expect(error.code).toBe(ApiErrorCode.TASK_TEMPLATE_INVALID);
		expect(error.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
		expect(error.details).toEqual({ chain: ['build', 'qa', 'review', 'build'] });
		expect(execute).not.toHaveBeenCalled();
	});

	// Tuesday 1 December 2026: 3,650 working days of Monday to Friday are exactly 730 weeks, so the cap lands on a
	// Tuesday, and the last day of a task that lasts the cap on the Monday before it.
	it.each([
		['an offset of the cap', { offsetDays: TASK_TEMPLATE_MAX_WORKING_DAYS }, ['2040-11-27', '2040-11-27']],
		[
			'an offset of the cap back from the anchor',
			{ offsetDays: -TASK_TEMPLATE_MAX_WORKING_DAYS },
			['2012-12-04', '2012-12-04']
		],
		['a duration of the cap', { durationDays: TASK_TEMPLATE_MAX_WORKING_DAYS }, ['2026-12-01', '2040-11-26']]
	])(
		'plans a task with %s of working days',
		async (_case, fields, [startDay, dueDay]) => {
			const { service } = serviceFor(template([templateTask('design', fields)]));

			const plan = await service.instantiate(TEMPLATE, PROJECT, '2026-12-01', { preview: true });

			expect(plan.tasks[0]).toMatchObject({ startDay, dueDay });
		},
		30 * 1000
	);

	it.each([
		['an offset beyond the cap', { offsetDays: TASK_TEMPLATE_MAX_WORKING_DAYS + 1 }],
		['an offset beyond the cap back from the anchor', { offsetDays: -TASK_TEMPLATE_MAX_WORKING_DAYS - 1 }],
		['a duration beyond the cap', { durationDays: TASK_TEMPLATE_MAX_WORKING_DAYS + 1 }]
	])('refuses a task with %s of working days before reading a single working day', async (_case, fields) => {
		const load = jest.spyOn(WorkingDayLine.prototype, 'load');
		const calendar: ITaskTemplateWorkingCalendar = { nonWorkingDays: jest.fn(async () => []) };
		const { service, execute } = serviceFor(template([templateTask('design'), templateTask('build', fields)]));

		try {
			const error = await refusal(
				service.instantiate(TEMPLATE, PROJECT, '2026-12-01', { preview: true, calendar })
			);

			expect(error.code).toBe(ApiErrorCode.TASK_TEMPLATE_INVALID);
			expect(error.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
			expect(error.details).toEqual({ key: 'build', ...fields, max: TASK_TEMPLATE_MAX_WORKING_DAYS });
			expect(load).not.toHaveBeenCalled();
			expect(calendar.nonWorkingDays).not.toHaveBeenCalled();
			expect(execute).not.toHaveBeenCalled();
		} finally {
			load.mockRestore();
		}
	});

	it('plans and links dependencies that meet again without a cycle', async () => {
		const { service, linkInputs } = serviceFor(
			template(
				[templateTask('design'), templateTask('front'), templateTask('back'), templateTask('launch')],
				[
					dependency('design', 'front'),
					dependency('design', 'back'),
					dependency('front', 'launch'),
					dependency('back', 'launch')
				]
			)
		);

		const result = await service.instantiate(TEMPLATE, PROJECT, '2026-12-01');

		expect(linkInputs()).toHaveLength(4);
		expect(result.links.every((link) => link.createsLink)).toBe(true);
	});

	it('leaves out the tasks and dependencies of the template that were deleted', async () => {
		const deletedAt = new Date('2026-11-01T00:00:00.000Z');
		const { service, taskInputs, linkInputs } = serviceFor(
			template(
				[templateTask('design'), templateTask('dropped', { deletedAt })],
				[dependency('design', 'dropped', { deletedAt })]
			)
		);

		await service.instantiate(TEMPLATE, PROJECT, '2026-12-01');

		expect(taskInputs().map((input) => input.title)).toEqual(['Task design']);
		expect(linkInputs()).toEqual([]);
	});

	it('dates and creates a template of 500 tasks in under 3 seconds', async () => {
		const tasks = Array.from({ length: 500 }, (_, index) =>
			templateTask(`t${index}`, {
				sortOrder: index,
				offsetDays: index - 100,
				durationDays: 5,
				parentKey: parentKeyOfTenth(index)
			})
		);
		const dependencies = tasks.slice(1).map((task, index) => dependency(tasks[index].key, task.key));
		const { service, taskInputs, linkInputs } = serviceFor(template(tasks, dependencies), [
			{ date: '2026-01-01' as unknown as Date, isRecurring: true }
		]);

		const started = Date.now();
		const result = await service.instantiate(TEMPLATE, PROJECT, '2026-12-01');
		const elapsed = Date.now() - started;

		expect(taskInputs()).toHaveLength(500);
		expect(linkInputs()).toHaveLength(499);
		expect(result.tasks.every((task) => task.taskId !== null)).toBe(true);
		expect(elapsed).toBeLessThan(3000);
	});
});

describe('TaskTemplateTask validation of its working days', () => {
	async function invalidDayFieldsOf(fields: Partial<ITaskTemplateTask>): Promise<string[]> {
		const errors = await validate(Object.assign(new TaskTemplateTask(), templateTask('design', fields)));
		return errors
			.map((error) => error.property)
			.filter((property) => property === 'offsetDays' || property === 'durationDays');
	}

	it('accepts an offset either way and a duration up to the cap', async () => {
		const max = TASK_TEMPLATE_MAX_WORKING_DAYS;

		expect(await invalidDayFieldsOf({ offsetDays: max, durationDays: max })).toEqual([]);
		expect(await invalidDayFieldsOf({ offsetDays: -max, durationDays: 0 })).toEqual([]);
	});

	it('rejects an offset either way, or a duration, beyond the cap', async () => {
		const max = TASK_TEMPLATE_MAX_WORKING_DAYS;

		expect(await invalidDayFieldsOf({ offsetDays: max + 1, durationDays: max + 1 })).toEqual([
			'offsetDays',
			'durationDays'
		]);
		expect(await invalidDayFieldsOf({ offsetDays: -max - 1 })).toEqual(['offsetDays']);
	});
});

describe('TaskTemplateService on a database, with no plugin loaded', () => {
	let dataSource: DataSource;

	beforeAll(
		async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities: coreEntities,
				synchronize: true,
				logging: false
			});
			await dataSource.initialize();
			await insertRow(dataSource, Tenant, { id: TENANT, name: 'Acme' });
			await insertRow(dataSource, Organization, { id: ORGANIZATION, tenantId: TENANT, name: 'Acme' });
			await insertRow(dataSource, OrganizationProject, { ...SCOPE, id: PROJECT, name: 'Website' });
			await insertRow(dataSource, TaskTemplate, {
				...SCOPE,
				id: TEMPLATE,
				kind: TaskTemplateKindEnum.PROJECT,
				name: 'Website build'
			});
			await insertRow(dataSource, TaskTemplateTask, {
				...SCOPE,
				templateId: TEMPLATE,
				key: 'design',
				title: 'Design',
				durationDays: 2,
				sortOrder: 1
			});
			await insertRow(dataSource, TaskTemplateTask, {
				...SCOPE,
				templateId: TEMPLATE,
				key: 'build',
				title: 'Build',
				offsetDays: 2,
				durationDays: 3,
				sortOrder: 2
			});
			await insertRow(dataSource, TaskTemplateDependency, {
				...SCOPE,
				templateId: TEMPLATE,
				fromKey: 'design',
				toKey: 'build'
			});
			await insertRow(dataSource, OfficialHoliday, {
				...SCOPE,
				name: 'Christmas Day',
				countryCode: 'US',
				date: '2026-12-25',
				isRecurring: true
			});
		},
		10 * 60 * 1000
	);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it('reads the template, its tasks and the official holidays through the core repositories and previews the plan', async () => {
		const officialHolidays = new OfficialHolidayService(
			new TypeOrmOfficialHolidayRepository(dataSource.getRepository(OfficialHoliday)),
			new MikroOrmOfficialHolidayRepository()
		);
		const projects = { countBy: jest.fn(async () => 1) } as unknown as OrganizationProjectService;
		const service = new TaskTemplateService(
			new TypeOrmTaskTemplateRepository(dataSource.getRepository(TaskTemplate)),
			new MikroOrmTaskTemplateRepository(),
			officialHolidays,
			projects,
			{ execute: jest.fn() } as unknown as CommandBus
		);

		const plan = await service.instantiate(TEMPLATE, PROJECT, '2026-12-23', { preview: true });

		expect(plan.tasks.map((task) => [task.key, task.startDay, task.dueDay])).toEqual([
			['design', '2026-12-23', '2026-12-24'],
			['build', '2026-12-28', '2026-12-30']
		]);
		expect(plan.links).toEqual([expect.objectContaining({ fromKey: 'design', toKey: 'build', createsLink: true })]);
	});
});
