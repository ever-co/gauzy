// Must stay first: see time-log.service.spec.ts.
import '../../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Test, TestingModule } from '@nestjs/testing';
import { FeatureEnum, IManualTimeInput, TimeLogSourceEnum, TimeLogType } from '@gauzy/contracts';
import { OrganizationProject, Task } from '../../core/entities/internal';
import { MultiORMEnum } from '../../core/utils';
import { ManagedEmployeeService } from '../../employee/managed-employee.service';
import { TypeOrmEmployeeRepository } from '../../employee/repository/type-orm-employee.repository';
import { FeatureService } from '../../feature/feature.service';
import { mockRequestContext } from '../testing/recording-query-builder';
import { at, SPAN_EMPLOYEE_ID, SPAN_ORGANIZATION_ID, SPAN_TENANT_ID, TimeSpanStore } from '../testing/time-span-store';
import { TimeLogCreateCommand, TimeLogUpdateCommand } from './commands';
import { TASK_PROJECT_MISMATCH } from './organization-tracking-requirements';
import { TypeOrmTimeLogRepository } from './repository/type-orm-time-log.repository';
import { TimeLogService } from './time-log.service';

/** The task the entries name, and the project it belongs to. */
const TASK_ID = 'task-1';
const TASK_PROJECT_ID = 'project-web';
const OTHER_PROJECT_ID = 'project-app';
const PROJECT_NAMES: Record<string, string> = { [TASK_PROJECT_ID]: 'Website', [OTHER_PROJECT_ID]: 'Mobile app' };

/** Reads the task's project and the projects' names, as the rule asks for them. */
function readsOf() {
	return jest.fn(async (entity: unknown, { where }: { where: { id: string } }) => {
		if (entity === Task) {
			return where.id === TASK_ID ? { id: TASK_ID, projectId: TASK_PROJECT_ID } : null;
		}
		if (entity === OrganizationProject) {
			return { id: where.id, name: PROJECT_NAMES[where.id] ?? null, billable: false };
		}
		return null;
	});
}

/** The refusal a write rejected with, or undefined when it went through. */
async function refusalOf(write: Promise<unknown>): Promise<Record<string, unknown> | undefined> {
	try {
		await write;
		return undefined;
	} catch (error) {
		expect(error).toBeInstanceOf(BadRequestException);
		return (error as BadRequestException).getResponse() as Record<string, unknown>;
	}
}

/**
 * Where the organization files time under the task's project (and the time tracking controls are on), time added by
 * hand with a task of another project is refused, and a tracker's upload is filed under its task's project, its history
 * keeping the project it was sent with.
 */
describe("TimeLogService.addManualTime under 'time follows the task's project'", () => {
	const TENANT_ID = 'tenant-1';
	const ORGANIZATION_ID = 'organization-1';
	const MEMBER_ID = 'employee-member';

	let service: TimeLogService;
	let execute: jest.Mock;
	let findOne: jest.Mock;
	let isFeatureEnabled: jest.Mock;

	const request = {
		employeeId: MEMBER_ID,
		startedAt: new Date('2026-01-05T09:00:00.000Z'),
		stoppedAt: new Date('2026-01-05T10:00:00.000Z')
	} as IManualTimeInput;

	/** The create the entry was written with, if any. */
	const created = () =>
		execute.mock.calls.find(([command]) => command instanceof TimeLogCreateCommand)?.[0] as
			TimeLogCreateCommand | undefined;

	beforeEach(async () => {
		execute = jest.fn(async (command: unknown) =>
			command instanceof TimeLogCreateCommand ? { id: 'log-1', projectId: command.input.projectId } : []
		);
		findOne = readsOf();
		isFeatureEnabled = jest.fn(async () => true);

		const module: TestingModule = await Test.createTestingModule({ providers: [TimeLogService] })
			.useMocker((token) => {
				if (token === TypeOrmEmployeeRepository) {
					return {
						findOne: jest.fn(async () => ({
							id: MEMBER_ID,
							organizationId: ORGANIZATION_ID,
							organization: {
								id: ORGANIZATION_ID,
								futureDateAllowed: true,
								allowManualTime: true,
								allowBreaks: true,
								timeFollowsTaskProject: true
							}
						}))
					};
				}
				if (token === CommandBus) {
					return { execute };
				}
				if (token === ManagedEmployeeService) {
					return { canManageEmployee: jest.fn().mockResolvedValue(true) };
				}
				if (token === FeatureService) {
					return { isFeatureEnabledIn: isFeatureEnabled };
				}
				if (token === TypeOrmTimeLogRepository) {
					return {
						metadata: { tableName: 'time_log' },
						manager: { find: jest.fn(async () => []), findOne },
						find: async () => []
					};
				}
				return {};
			})
			.compile();

		service = module.get<TimeLogService>(TimeLogService);
		Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });
		mockRequestContext({
			tenantId: TENANT_ID,
			user: { id: 'user-member', employeeId: MEMBER_ID },
			canChangeSelectedEmployee: false
		});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('refuses an entry typed with a task of another project, naming both, and writes nothing', async () => {
		const refusal = await refusalOf(
			service.addManualTime({ ...request, taskId: TASK_ID, projectId: OTHER_PROJECT_ID })
		);

		expect(refusal).toMatchObject({
			code: TASK_PROJECT_MISMATCH,
			taskProjectId: TASK_PROJECT_ID,
			projectId: OTHER_PROJECT_ID
		});
		expect(created()).toBeUndefined();
		// The controls of the organization the time is for, not the caller's
		expect(isFeatureEnabled).toHaveBeenCalledWith(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, {
			tenantId: TENANT_ID,
			organizationId: ORGANIZATION_ID
		});
	});

	it("refuses an entry typed with a task of another project on one read of the task's project", async () => {
		const refusal = await refusalOf(
			service.addManualTime({ ...request, taskId: TASK_ID, projectId: OTHER_PROJECT_ID })
		);

		expect(refusal).toMatchObject({ code: TASK_PROJECT_MISMATCH, taskProjectId: TASK_PROJECT_ID });
		// The read that refuses it is the one that would have filed it: a task moved in between cannot file it
		expect(findOne.mock.calls.filter(([entity]) => entity === Task)).toHaveLength(1);
	});

	it("files an entry typed without a project under its task's project, with nothing to say it moved", async () => {
		const timeLog = await service.addManualTime({ ...request, taskId: TASK_ID });

		expect(created()?.input.projectId).toBe(TASK_PROJECT_ID);
		expect(created()?.options).toBeUndefined();
		expect(timeLog).not.toHaveProperty('refiledFromProjectId');
	});

	it("files a tracker's upload under its task's project, recording the project it was sent with", async () => {
		const timeLog = await service.addManualTime({
			...request,
			taskId: TASK_ID,
			projectId: OTHER_PROJECT_ID,
			uploadedByTracker: true
		} as IManualTimeInput);

		expect(created()?.input.projectId).toBe(TASK_PROJECT_ID);
		expect(created()?.options).toEqual({ refiledFromProjectId: OTHER_PROJECT_ID });
		// A tracker's upload has no history of a person's change: only the refile is recorded
		expect(created()?.history).toBeUndefined();
		expect(timeLog).toMatchObject({ id: 'log-1', refiledFromProjectId: OTHER_PROJECT_ID });
	});

	it('applies none of it while the time tracking controls are off', async () => {
		isFeatureEnabled.mockResolvedValue(false);

		await service.addManualTime({ ...request, taskId: TASK_ID, projectId: OTHER_PROJECT_ID });

		expect(created()?.input.projectId).toBe(OTHER_PROJECT_ID);
		expect(findOne).not.toHaveBeenCalledWith(Task, expect.anything());
	});

	it('leaves a break as it is sent: it is not work', async () => {
		await service.addManualTime({
			...request,
			logType: TimeLogType.BREAK,
			taskId: TASK_ID,
			projectId: OTHER_PROJECT_ID
		});

		expect(findOne).not.toHaveBeenCalledWith(Task, expect.anything());
		expect(created()?.options).toBeUndefined();
	});

	it('refuses each row of a bulk add on its own: a mismatched row is refused, the others are written', async () => {
		const rows = [
			{ ...request, taskId: TASK_ID, projectId: OTHER_PROJECT_ID },
			{
				...request,
				startedAt: new Date('2026-01-05T11:00:00.000Z'),
				stoppedAt: new Date('2026-01-05T12:00:00.000Z'),
				taskId: TASK_ID,
				projectId: TASK_PROJECT_ID
			}
		];

		const outcomes = await Promise.allSettled(rows.map((row) => service.addManualTime(row)));

		expect(outcomes.map(({ status }) => status)).toEqual(['rejected', 'fulfilled']);
		const creates = execute.mock.calls.filter(([command]) => command instanceof TimeLogCreateCommand);
		expect(creates.map(([command]) => command.input.projectId)).toEqual([TASK_PROJECT_ID]);
	});
});

/**
 * An edit of time added by hand is held to the same rule: work left with a task of another project is refused, unless
 * the edit keeps the task and the project the entry holds, which stays editable after its task moved. A field the edit
 * leaves out keeps its stored value.
 */
describe("TimeLogService.updateManualTime under 'time follows the task's project'", () => {
	const MANUAL_ENTRY = { logType: TimeLogType.MANUAL, source: TimeLogSourceEnum.WEB_TIMER };

	let store: TimeSpanStore;
	let service: TimeLogService;
	let findOne: jest.Mock;
	/** The commands the service sent, as it sent them. */
	let sent: unknown[];

	beforeEach(async () => {
		store = new TimeSpanStore();
		findOne = readsOf();
		sent = [];
		// The store's update has no transaction to check an entry in under its lock: the check an update carries is
		// run here on the entry as stored, then the update goes to the store
		const execute = async (command: unknown) => {
			sent.push(command);
			if (command instanceof TimeLogUpdateCommand && command.options?.assertBeforeWrite) {
				const { assertBeforeWrite, ...options } = command.options;
				const id = typeof command.id === 'string' ? command.id : command.id.id;
				await assertBeforeWrite({ findOne } as never, (await store.read(id)) as never);
				const { input, manualTimeSlot, forceDelete, history, stopsRun } = command;
				return store.execute(
					new TimeLogUpdateCommand(input, command.id, manualTimeSlot, forceDelete, history, stopsRun, options)
				);
			}
			return store.execute(command);
		};
		const employee = {
			id: SPAN_EMPLOYEE_ID,
			organizationId: SPAN_ORGANIZATION_ID,
			organization: {
				id: SPAN_ORGANIZATION_ID,
				futureDateAllowed: true,
				allowManualTime: true,
				allowModifyTime: true,
				timeFollowsTaskProject: true
			}
		};

		const module: TestingModule = await Test.createTestingModule({ providers: [TimeLogService] })
			.useMocker((token) => {
				if (token === TypeOrmEmployeeRepository) {
					return { findOne: jest.fn().mockResolvedValue(employee) };
				}
				if (token === CommandBus) {
					return { execute };
				}
				if (token === ManagedEmployeeService) {
					return { canManageEmployee: jest.fn().mockResolvedValue(true) };
				}
				if (token === FeatureService) {
					return { isFeatureEnabledIn: jest.fn(async () => true) };
				}
				if (token === TypeOrmTimeLogRepository) {
					return {
						metadata: { tableName: 'time_log' },
						find: jest.fn().mockResolvedValue([]),
						manager: { findOne, find: jest.fn().mockResolvedValue([]) }
					};
				}
				return {};
			})
			.compile();

		service = module.get<TimeLogService>(TimeLogService);
		Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });
		mockRequestContext({
			tenantId: SPAN_TENANT_ID,
			user: { id: 'user-1', employeeId: SPAN_EMPLOYEE_ID },
			canChangeSelectedEmployee: true
		});
		jest.spyOn(service, 'findOneByIdString').mockImplementation(async (id) => store.read(id));
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	const edit = (changes: Partial<IManualTimeInput>) =>
		service.updateManualTime('edited', {
			employeeId: SPAN_EMPLOYEE_ID,
			organizationId: SPAN_ORGANIZATION_ID,
			startedAt: at('09:00'),
			stoppedAt: at('10:30'),
			...changes
		} as IManualTimeInput);

	const updates = () => sent.filter((command) => command instanceof TimeLogUpdateCommand);

	it('refuses an edit naming a task of another project than the entry keeps, and changes nothing', async () => {
		store.addTimeLog('edited', '09:00', '10:00', { ...MANUAL_ENTRY, projectId: OTHER_PROJECT_ID });
		const before = store.shapes();

		// The project is left out: the entry keeps its own
		const refusal = await refusalOf(edit({ taskId: TASK_ID }));

		expect(refusal).toMatchObject({ code: TASK_PROJECT_MISMATCH, projectId: OTHER_PROJECT_ID });
		expect(updates()).toEqual([]);
		expect(store.shapes()).toEqual(before);
	});

	it("refuses an edit moving an entry to another project than its task's", async () => {
		store.addTimeLog('edited', '09:00', '10:00', { ...MANUAL_ENTRY, taskId: TASK_ID, projectId: TASK_PROJECT_ID });

		const refusal = await refusalOf(edit({ projectId: OTHER_PROJECT_ID }));

		expect(refusal).toMatchObject({ code: TASK_PROJECT_MISMATCH, taskProjectId: TASK_PROJECT_ID });
		expect(updates()).toEqual([]);
	});

	it("files a tracker's edit naming the project its timer started with under the task's project", async () => {
		// Filed under the task's project when its upload or start came in; its stop sends the pair its timer began with
		store.addTimeLog('edited', '09:00', '10:00', { taskId: TASK_ID, projectId: TASK_PROJECT_ID });

		// As the edit route reads it
		await edit({
			source: TimeLogSourceEnum.DESKTOP,
			taskId: TASK_ID,
			projectId: OTHER_PROJECT_ID
		} as Partial<IManualTimeInput>);

		expect(updates()).toHaveLength(1);
		expect((updates()[0] as TimeLogUpdateCommand).input.projectId).toBe(TASK_PROJECT_ID);
	});

	it('checks the pair again on the entry read under its lock, refusing it where another edit broke it', async () => {
		store.addTimeLog('edited', '09:00', '10:00', { ...MANUAL_ENTRY, projectId: TASK_PROJECT_ID });
		// The entry as the edit read it, before it wrote
		const read = { ...(await store.read('edited')) };

		// The task alone: it belongs to the project the entry holds
		await edit({ taskId: TASK_ID });

		const [update] = updates() as TimeLogUpdateCommand[];
		const recheck = update.options.assertBeforeWrite;
		// Another edit saved meanwhile moved the entry to another project
		const refusal = await refusalOf(recheck({ findOne } as never, { ...read, projectId: OTHER_PROJECT_ID }));
		expect(refusal).toMatchObject({ code: TASK_PROJECT_MISMATCH, projectId: OTHER_PROJECT_ID });
		// Unchanged since it was read, it passes
		await expect(recheck({ findOne } as never, read)).resolves.toBeUndefined();
	});

	it('accepts an edit keeping the task and the project the entry holds, though the task moved since', async () => {
		// Saved under the task's former project
		store.addTimeLog('edited', '09:00', '10:00', { ...MANUAL_ENTRY, taskId: TASK_ID, projectId: OTHER_PROJECT_ID });

		await edit({ taskId: TASK_ID, projectId: OTHER_PROJECT_ID });

		expect(updates()).toHaveLength(1);
		expect(findOne).not.toHaveBeenCalledWith(Task, expect.anything());
	});
});
