// Must stay first: loads the entity graph before any service pulls an entity (see time-log.service.spec.ts).
import '../core/entities/internal';

import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { CommandBus } from '@nestjs/cqrs';
import {
	IManualTimeInput,
	IUser,
	PermissionsEnum,
	TaskRelatedIssuesRelationEnum,
	TaskStatusEnum,
	TimeLogSourceEnum,
	TimeLogType,
	TimesheetStatus
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { MultiORMEnum } from '../core/utils';
import { TaskService } from '../tasks/task.service';
import { TaskUpdateCommand } from '../tasks/commands';
import { TaskUpdateHandler } from '../tasks/commands/handlers/task-update.handler';
import { TaskLinkedIssueService } from '../tasks/linked-issue/task-linked-issue.service';
import { stubTaskUpdateManager } from '../tasks/testing/task-update-manager.stub';
import { asTenantUser, createTenantFixture } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { TypeOrmEmployeeRepository } from '../employee/repository/type-orm-employee.repository';
import { mockRequestContext } from './testing/recording-query-builder';
import { at, SPAN_EMPLOYEE_ID, SPAN_ORGANIZATION_ID, SPAN_TENANT_ID, TimeSpanStore } from './testing/time-span-store';
import { IGetConflictTimeLogCommand, TimeLogCreateCommand } from './time-log/commands';
import { TypeOrmTimeLogRepository } from './time-log/repository/type-orm-time-log.repository';
import { TimeLogService } from './time-log/time-log.service';
import * as references from './time-log/time-log-references';
import { Timesheet } from './timesheet/timesheet.entity';
import { TimerService } from './timer/timer.service';
import { TimesheetUpdateStatusCommand } from './timesheet/commands';
import { TimesheetUpdateStatusHandler } from './timesheet/commands/handlers/timesheet-update-status.handler';
import { TimeLogController } from './time-log/time-log.controller';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';
import { applyAsSingleCreate } from '../api/bulk-create';
import { BulkExecutor } from '../api/bulk-executor.service';
import { bulkOptionsOf } from '../api/bulk.decorator';
import {
	assertWriteAllowed,
	ITimeLogWriteGuard,
	IWriteGuardRefusal,
	TIME_LOG_WRITE_GUARD,
	TimeLogUpdateKind,
	WriteGuardRefusedException
} from './time-tracking.ports';

/**
 * The optional ports `TIME_LOG_WRITE_GUARD`, `TASK_WRITE_GUARD` and `TIMESHEET_APPROVAL_ROUTER`: a bound fake guard
 * can refuse each write it is asked about, before anything of it is written, and a write it lets go on is written as
 * before. Unbound, nothing is asked: the existing suites of each write cover that path unchanged.
 */

const LOCKED = { code: ApiErrorCode.TIMESHEET_LOCKED, message: 'The timesheet of 2 November is approved and locked.' };

/** What a refused call threw, or null when it went through. */
async function refusalOf(call: Promise<unknown>): Promise<WriteGuardRefusedException | null> {
	return call.then(
		() => null,
		(error) => error
	);
}

/** Asserts a refusal carries the guard's code and message, in the platform's error envelope. */
function expectRefusal(error: WriteGuardRefusedException | null, refusal: IWriteGuardRefusal): void {
	expect(error).toBeInstanceOf(ApiException);
	expect(error.code).toBe(refusal.code);
	expect(error.message).toBe(refusal.message);
	expect(error.getResponse()).toEqual({
		statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
		error: 'Unprocessable Entity',
		message: refusal.message
	});
}

/** Asserts a 422 refusal with the guard's code and message. */
function expectLockedRefusal(error: WriteGuardRefusedException | null): void {
	expect(error).toBeInstanceOf(WriteGuardRefusedException);
	expect(error.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
	expectRefusal(error, LOCKED);
}

describe('time-tracking write guards', () => {
	afterEach(() => jest.restoreAllMocks());

	describe('assertWriteAllowed', () => {
		it('lets the write go on when the guard answers nothing', () => {
			expect(() => assertWriteAllowed(null)).not.toThrow();
			expect(() => assertWriteAllowed(undefined)).not.toThrow();
		});

		it("answers a refusal with 422, the guard's code and its message", () => {
			let thrown: unknown;
			try {
				assertWriteAllowed(LOCKED);
			} catch (error) {
				thrown = error;
			}

			expectLockedRefusal(thrown as WriteGuardRefusedException);
			expect((thrown as WriteGuardRefusedException).refusal).toBe(LOCKED);
		});
	});

	describe('TIME_LOG_WRITE_GUARD on manual time (TimeLogService)', () => {
		const USER_ID = '2e4f6a8c-0b1d-4e3f-9a5b-7c9d1e3f5a72';
		let store: TimeSpanStore;
		let service: TimeLogService;
		let guard: { [K in keyof ITimeLogWriteGuard]-?: jest.Mock };
		let tagLinksTransaction: jest.Mock;

		beforeEach(async () => {
			store = new TimeSpanStore();
			guard = {
				beforeStart: jest.fn(),
				beforeCreate: jest.fn(),
				beforeUpdate: jest.fn(),
				beforeDelete: jest.fn()
			};
			tagLinksTransaction = jest.fn().mockResolvedValue(undefined);
			const employee = {
				id: SPAN_EMPLOYEE_ID,
				organizationId: SPAN_ORGANIZATION_ID,
				organization: { id: SPAN_ORGANIZATION_ID, futureDateAllowed: true, allowManualTime: true }
			};
			const deleteQuery: Record<string, unknown> = { alias: 'time_log' };
			for (const step of ['setFindOptions', 'where', 'andWhere']) {
				deleteQuery[step] = () => deleteQuery;
			}
			deleteQuery.getMany = async () => [store.read('edited')];

			const module: TestingModule = await Test.createTestingModule({
				providers: [TimeLogService, { provide: TIME_LOG_WRITE_GUARD, useValue: guard }]
			})
				.useMocker((token) => {
					if (token === TypeOrmEmployeeRepository) {
						return { findOne: jest.fn().mockResolvedValue(employee) };
					}
					if (token === CommandBus) {
						return { execute: store.execute };
					}
					if (token === ManagedEmployeeService) {
						return { canManageEmployee: jest.fn().mockResolvedValue(true) };
					}
					if (token === TypeOrmTimeLogRepository) {
						return {
							metadata: { tableName: 'time_log' },
							find: jest.fn().mockResolvedValue([]),
							createQueryBuilder: () => deleteQuery,
							manager: {
								getRepository: () => ({ find: jest.fn().mockResolvedValue([]) }),
								transaction: tagLinksTransaction,
								// The project of an entry billable as its project is set: Acme's, which is billable
								findOne: jest.fn().mockResolvedValue({ id: 'project-acme', billable: true })
							}
						};
					}
					return {};
				})
				.compile();

			service = module.get<TimeLogService>(TimeLogService);
			Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });
			mockRequestContext({
				tenantId: SPAN_TENANT_ID,
				user: { id: USER_ID, employeeId: SPAN_EMPLOYEE_ID },
				canChangeSelectedEmployee: true
			});
			jest.spyOn(service, 'findOneByIdString').mockImplementation(async (id) => store.read(id));
			jest.spyOn(console, 'log').mockImplementation(() => undefined);
		});

		const manualTime = (from: string, to: string) =>
			({
				employeeId: SPAN_EMPLOYEE_ID,
				organizationId: SPAN_ORGANIZATION_ID,
				startedAt: at(from),
				stoppedAt: at(to)
			}) as IManualTimeInput;

		/** The commands run so far but the conflict lookup, which only reads. */
		const writesRun = () =>
			store.execute.mock.calls
				.map(([command]) => command)
				.filter((command) => !(command instanceof IGetConflictTimeLogCommand));

		it("answers the platform's own overlap refusal of time added by hand before the guard is asked", async () => {
			store.addTimeLog('lunch', '10:30', '10:45', { logType: TimeLogType.BREAK });
			guard.beforeCreate.mockResolvedValue(LOCKED);

			const error = await refusalOf(service.addManualTime(manualTime('10:00', '11:00')));

			expect(error?.getStatus()).toBe(HttpStatus.CONFLICT);
			expect(error?.getResponse()).toMatchObject({ code: 'BREAK_OVERLAP' });
			expect(guard.beforeCreate).not.toHaveBeenCalled();
		});

		it("answers the platform's own overlap refusal of an edit before the guard is asked", async () => {
			store.addTimeLog('edited', '09:00', '10:00');
			store.addTimeLog('lunch', '10:30', '10:45', { logType: TimeLogType.BREAK });
			guard.beforeUpdate.mockResolvedValue(LOCKED);

			const error = await refusalOf(service.updateManualTime('edited', manualTime('10:00', '11:00')));

			expect(error?.getStatus()).toBe(HttpStatus.CONFLICT);
			expect(error?.getResponse()).toMatchObject({ code: 'BREAK_OVERLAP' });
			expect(guard.beforeUpdate).not.toHaveBeenCalled();
		});

		it('refuses time added by hand before any overlapped entry is cut or anything is written', async () => {
			store.addTimeLog('tracked', '10:30', '12:00');
			const before = store.shapes();
			guard.beforeCreate.mockResolvedValue(LOCKED);

			const error = await refusalOf(service.addManualTime(manualTime('10:00', '11:00')));

			expectLockedRefusal(error);
			expect(store.shapes()).toEqual(before);
			expect(writesRun()).toEqual([]);
			const [check] = guard.beforeCreate.mock.calls[0];
			expect(check.uploadedByTracker).toBe(false);
			expect(check.entry).toMatchObject({
				employeeId: SPAN_EMPLOYEE_ID,
				organizationId: SPAN_ORGANIZATION_ID,
				tenantId: SPAN_TENANT_ID,
				startedAt: at('10:00'),
				stoppedAt: at('11:00')
			});
		});

		it('writes time the guard lets go on as before', async () => {
			guard.beforeCreate.mockResolvedValue(null);

			await service.addManualTime(manualTime('10:00', '11:00'));

			const commands = store.execute.mock.calls.map(([command]) => command);
			expect(commands.some((command) => command instanceof TimeLogCreateCommand)).toBe(true);
		});

		/** Lets the employee's organization record breaks. */
		const allowBreaks = () =>
			(service.typeOrmEmployeeRepository.findOne as jest.Mock).mockResolvedValue({
				id: SPAN_EMPLOYEE_ID,
				organizationId: SPAN_ORGANIZATION_ID,
				organization: {
					id: SPAN_ORGANIZATION_ID,
					futureDateAllowed: true,
					allowManualTime: true,
					allowBreaks: true
				}
			});

		it('asks about time billable as its project is set with the billable state it is written with', async () => {
			guard.beforeCreate.mockResolvedValue(LOCKED);
			const entry = { ...manualTime('10:00', '11:00'), projectId: 'project-acme', isBillable: false };

			expectLockedRefusal(await refusalOf(service.addManualTime({ ...entry, billableFromProject: true })));

			expect(guard.beforeCreate.mock.calls[0][0].entry.isBillable).toBe(true);
		});

		it('asks about a break added by hand as the break it is written as, never billable', async () => {
			allowBreaks();
			guard.beforeCreate.mockResolvedValue(LOCKED);
			const entry = { ...manualTime('10:00', '11:00'), logType: TimeLogType.BREAK, isBillable: true };

			expectLockedRefusal(await refusalOf(service.addManualTime(entry)));

			expect(guard.beforeCreate.mock.calls[0][0].entry.isBillable).toBe(false);
		});

		it('asks about an edit of a break as the break it is written as, never billable', async () => {
			allowBreaks();
			store.addTimeLog('edited', '09:00', '10:00', { logType: TimeLogType.BREAK });
			guard.beforeUpdate.mockResolvedValue(LOCKED);
			const edit = { ...manualTime('10:00', '11:00'), logType: TimeLogType.BREAK, isBillable: true };

			expectLockedRefusal(await refusalOf(service.updateManualTime('edited', edit)));

			expect(guard.beforeUpdate.mock.calls[0][0].changes.isBillable).toBe(false);
		});

		it('refuses an edit before anything is cut or written', async () => {
			store.addTimeLog('edited', '09:00', '10:00');
			store.addTimeLog('tracked', '10:30', '12:00');
			const before = store.shapes();
			guard.beforeUpdate.mockResolvedValue(LOCKED);

			const error = await refusalOf(service.updateManualTime('edited', manualTime('10:00', '11:00')));

			expectLockedRefusal(error);
			expect(store.shapes()).toEqual(before);
			expect(writesRun()).toEqual([]);
			const [check] = guard.beforeUpdate.mock.calls[0];
			expect(check.kind).toBe(TimeLogUpdateKind.EDIT);
			expect(check.timeLog.id).toBe('edited');
			expect(check.changes).toMatchObject({ startedAt: at('10:00'), stoppedAt: at('11:00') });
		});

		it('refuses filing an entry under other tags before the tags are written', async () => {
			store.addTimeLog('edited', '09:00', '10:00');
			guard.beforeUpdate.mockResolvedValue(LOCKED);

			const error = await refusalOf(service.updateTimeLogTags('edited', { tags: [] }));

			expectLockedRefusal(error);
			expect(tagLinksTransaction).not.toHaveBeenCalled();
			expect(guard.beforeUpdate.mock.calls[0][0]).toMatchObject({
				kind: TimeLogUpdateKind.TAGS,
				changes: { tags: [] }
			});
		});

		it('refuses a deletion before anything is deleted', async () => {
			store.addTimeLog('edited', '09:00', '10:00');
			const before = store.shapes();
			guard.beforeDelete.mockResolvedValue(LOCKED);

			const error = await refusalOf(
				service.deleteTimeLogs({ logIds: ['edited'], organizationId: SPAN_ORGANIZATION_ID } as never)
			);

			expectLockedRefusal(error);
			expect(store.shapes()).toEqual(before);
			expect(store.execute).not.toHaveBeenCalled();
			expect(guard.beforeDelete.mock.calls[0][0].timeLogs.map((log: { id: string }) => log.id)).toEqual([
				'edited'
			]);
		});

		it("keeps the guard's code on a refused item of a batch, and writes the other items", async () => {
			guard.beforeCreate.mockResolvedValueOnce(LOCKED).mockResolvedValueOnce(null);
			const executor = new BulkExecutor({ assertCanSee: jest.fn(), canSee: () => true } as never);

			const result = await executor.execute<IManualTimeInput>(
				{ items: [manualTime('10:00', '11:00'), manualTime('12:00', '13:00')], atomic: false },
				(item, context) => applyAsSingleCreate(item, context, (body) => service.addManualTime(body)),
				bulkOptionsOf(TimeLogController, 'bulk')
			);

			expect(result.failed).toEqual([
				expect.objectContaining({ index: 0, code: LOCKED.code, message: LOCKED.message })
			]);
			expect(result.succeededCount).toBe(1);
		});
	});

	describe('TIME_LOG_WRITE_GUARD on a split (TimeLogService)', () => {
		const LOG = {
			id: 'log-marie',
			tenantId: 'tenant-acme',
			organizationId: 'org-acme',
			employeeId: 'employee-marie',
			timesheetId: 'ts-1',
			startedAt: new Date('2026-11-16T09:00:00.000Z'),
			stoppedAt: new Date('2026-11-16T13:00:00.000Z'),
			isRunning: false,
			logType: TimeLogType.MANUAL
		};

		it('refuses a split once its own rules pass, before anything is cut', async () => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-acme');
			jest.spyOn(references, 'assertTimeLogReferencesOfTenant').mockResolvedValue(undefined);
			const query: Record<string, unknown> = { alias: 'time_log' };
			for (const step of ['innerJoin', 'where', 'andWhere']) {
				query[step] = () => query;
			}
			// A log without time slots, on no live invoice
			query.getCount = async () => 0;
			const manager = {
				findOne: jest.fn(async (entity: unknown) => {
					if (entity === Timesheet) {
						return { id: 'ts-1', status: TimesheetStatus.DRAFT, isBilled: false };
					}
					return { id: 'org-acme', requireReason: false, allowBreaks: false };
				})
			};
			const repository = { manager, createQueryBuilder: () => query, findOne: jest.fn(async () => null) };
			const execute = jest.fn();
			const beforeUpdate = jest.fn(async () => LOCKED);
			const service = new TimeLogService(
				repository as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{ execute } as never,
				{ canManageEmployee: jest.fn(async () => true) } as never,
				{ beforeUpdate }
			);
			const unfiltered = service as unknown as { withoutEmployeeFilter: (work: () => unknown) => unknown };
			jest.spyOn(unfiltered, 'withoutEmployeeFilter').mockImplementation((work) => work());
			jest.spyOn(service, 'findOneByIdString').mockResolvedValue({ ...LOG } as never);
			const splitAt = new Date('2026-11-16T11:00:00.000Z');

			const error = await refusalOf(
				service.splitTimeLog('log-marie', { splitAt: splitAt.toISOString() } as never)
			);

			expectLockedRefusal(error);
			expect(execute).not.toHaveBeenCalled();
			expect(beforeUpdate).toHaveBeenCalledWith({
				timeLog: LOG,
				changes: {},
				kind: TimeLogUpdateKind.SPLIT,
				splitAt
			});
		});
	});

	describe('TIME_LOG_WRITE_GUARD on a timer start (TimerService)', () => {
		const fixture = createTenantFixture({ user: { employeeId: 'employee-marie' } as IUser });
		const employee = {
			id: 'employee-marie',
			organizationId: fixture.organizationId,
			tenantId: fixture.tenantId,
			isTrackingEnabled: true
		};

		let restore: () => void;
		let execute: jest.Mock;
		let stopPreviousRunningTimers: jest.Mock;
		let beforeStart: jest.Mock;
		let service: TimerService;

		const createCommandOf = () =>
			execute.mock.calls.find(([command]) => command instanceof TimeLogCreateCommand)?.[0] as
				TimeLogCreateCommand | undefined;

		beforeEach(() => {
			({ restore } = asTenantUser(fixture));
			execute = jest.fn(async () => ({ id: 'log-new' }));
			beforeStart = jest.fn();
			const employeeService = { findOneByUserId: jest.fn(async () => employee), update: jest.fn() };
			const manager = { findOne: jest.fn(), getRepository: () => ({ find: jest.fn(async () => []) }) };
			service = new TimerService(
				{ manager } as never,
				undefined as never,
				undefined as never,
				undefined as never,
				employeeService as never,
				{ execute } as never,
				undefined as never,
				{ beforeStart }
			);
			stopPreviousRunningTimers = jest.fn(async () => undefined);
			Object.assign(service, { stopPreviousRunningTimers });
		});

		afterEach(() => restore());

		it('refuses a start before the run going is stopped or anything is written', async () => {
			beforeStart.mockResolvedValue(LOCKED);

			const error = await refusalOf(service.startTimer({ source: TimeLogSourceEnum.TEAMS, taskId: 'task-done' }));

			expectLockedRefusal(error);
			expect(stopPreviousRunningTimers).not.toHaveBeenCalled();
			expect(createCommandOf()).toBeUndefined();
			expect(beforeStart.mock.calls[0][0].run).toMatchObject({
				employeeId: 'employee-marie',
				organizationId: fixture.organizationId,
				tenantId: fixture.tenantId,
				taskId: 'task-done',
				source: TimeLogSourceEnum.TEAMS,
				isRunning: true
			});
		});

		it('starts the run the guard was asked about when it lets the start go on', async () => {
			beforeStart.mockResolvedValue(undefined);

			await service.startTimer({ source: TimeLogSourceEnum.TEAMS });

			expect(stopPreviousRunningTimers).toHaveBeenCalledTimes(1);
			expect(createCommandOf()?.input).toEqual(beforeStart.mock.calls[0][0].run);
		});
	});

	describe('TASK_WRITE_GUARD on a task status or parent change (TaskService)', () => {
		const fixture = createTenantFixture({ user: { employeeId: 'employee-marie' } as IUser });
		const STORED = {
			id: 'task-1',
			title: 'Design the Acme landing page',
			organizationId: fixture.organizationId,
			tenantId: fixture.tenantId,
			status: TaskStatusEnum.IN_PROGRESS,
			taskStatusId: null,
			parentId: 'epic-1',
			members: []
		};
		const DEPENDENCY_OPEN = {
			code: ApiErrorCode.TASK_PREDECESSOR_OPEN,
			message: 'Task ACM-3 still blocks this task.'
		};

		let restore: () => void;
		let save: jest.SpyInstance;
		let guard: { beforeStatusChange: jest.Mock; beforeParentChange: jest.Mock };
		let service: TaskService;

		beforeEach(() => {
			({ restore } = asTenantUser(fixture));
			jest.spyOn(TenantAwareCrudService.prototype, 'findOneByIdString').mockResolvedValue(STORED as never);
			save = jest
				.spyOn(TenantAwareCrudService.prototype, 'create')
				.mockImplementation(async (entity) => ({ ...entity }) as never);
			guard = { beforeStatusChange: jest.fn(), beforeParentChange: jest.fn() };
			service = Object.create(TaskService.prototype);
			const { manager } = stubTaskUpdateManager();
			Object.defineProperty(service, 'typeOrmRepository', { value: { manager }, configurable: true });
			Object.assign(service, {
				writeGuard: guard,
				_entitySubscriptionService: { delete: jest.fn() },
				_activityLogService: { logActivity: jest.fn() },
				_eventBus: { publish: jest.fn() },
				_employeeNotificationService: { publishNotificationEvent: jest.fn() }
			});
			// The status records a write names are judged by their own specs (the bulk update ones)
			const judged = service as unknown as { withTaskRecords: (sent: unknown) => Promise<unknown> };
			jest.spyOn(judged, 'withTaskRecords').mockImplementation(async (sent) => sent);
			jest.spyOn(console, 'error').mockImplementation(() => undefined);
		});

		afterEach(() => restore());

		it('refuses moving the task to another status before anything is written, keeping its 422', async () => {
			guard.beforeStatusChange.mockResolvedValue(DEPENDENCY_OPEN);

			const error = await refusalOf(service.update('task-1', { status: TaskStatusEnum.COMPLETED }));

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expect(error.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
			expectRefusal(error, DEPENDENCY_OPEN);
			expect(save).not.toHaveBeenCalled();
			expect(guard.beforeStatusChange).toHaveBeenCalledWith({
				task: STORED,
				status: TaskStatusEnum.COMPLETED,
				taskStatusId: null
			});
		});

		it('asks about a move to another status named by its record relation alone', async () => {
			guard.beforeStatusChange.mockResolvedValue(DEPENDENCY_OPEN);

			const error = await refusalOf(service.update('task-1', { taskStatus: { id: 'status-done' } } as never));

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expect(save).not.toHaveBeenCalled();
			expect(guard.beforeStatusChange).toHaveBeenCalledWith({
				task: STORED,
				status: null,
				taskStatusId: 'status-done'
			});
		});

		it('tells the guard a status record the update clears as cleared', async () => {
			const holdingRecord = { ...STORED, taskStatusId: 'status-open' };
			jest.spyOn(TenantAwareCrudService.prototype, 'findOneByIdString').mockResolvedValue(holdingRecord as never);

			await service.update('task-1', { taskStatusId: null } as never);

			expect(guard.beforeStatusChange).toHaveBeenCalledWith({
				task: holdingRecord,
				status: null,
				taskStatusId: null
			});
		});

		it('asks nothing of an update that keeps the status and the parent, and writes it as before', async () => {
			await service.update('task-1', { estimate: 3, status: TaskStatusEnum.IN_PROGRESS, parentId: 'epic-1' });

			expect(guard.beforeStatusChange).not.toHaveBeenCalled();
			expect(guard.beforeParentChange).not.toHaveBeenCalled();
			expect(save).toHaveBeenCalledTimes(1);
		});

		it('refuses putting the task under another parent before anything is written', async () => {
			guard.beforeParentChange.mockResolvedValue(DEPENDENCY_OPEN);

			const error = await refusalOf(service.update('task-1', { parent: { id: 'epic-2' } as never }));

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expect(save).not.toHaveBeenCalled();
			expect(guard.beforeParentChange).toHaveBeenCalledWith({ task: STORED, parentId: 'epic-2' });
		});

		it('refuses creating a task under a parent before it is written', async () => {
			guard.beforeParentChange.mockResolvedValue(DEPENDENCY_OPEN);
			const created = { title: 'Write the copy', parentId: 'epic-done', organizationId: fixture.organizationId };

			const error = await refusalOf(service.create(created as never));

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expect(save).not.toHaveBeenCalled();
			expect(guard.beforeParentChange).toHaveBeenCalledWith({ task: created, parentId: 'epic-done' });
		});

		it('asks nothing when a task is created without a parent', async () => {
			await service.create({ title: 'Write the copy', organizationId: fixture.organizationId } as never);

			expect(guard.beforeParentChange).not.toHaveBeenCalled();
			expect(save).toHaveBeenCalledTimes(1);
		});

		it('keeps the refusal through the update command, which answers every other failure with 400', async () => {
			const taskService = {
				update: jest.fn().mockRejectedValue(new WriteGuardRefusedException(DEPENDENCY_OPEN))
			};
			const handler = new TaskUpdateHandler({ publish: jest.fn() } as never, taskService as never);
			jest.spyOn((handler as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(
				() => undefined
			);

			const error = await refusalOf(
				handler.execute(new TaskUpdateCommand('task-1', { status: 'done' } as never))
			);

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expect(error.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
		});
	});

	describe('TASK_WRITE_GUARD on a link between two tasks (TaskLinkedIssueService)', () => {
		const fixture = createTenantFixture({ user: { employeeId: 'employee-marie' } as IUser });
		const CYCLE = { code: ApiErrorCode.TASK_DEPENDENCY_CYCLE, message: 'ACM-1 blocks ACM-2, which blocks ACM-1.' };
		const STORED_LINK = {
			id: 'link-1',
			action: TaskRelatedIssuesRelationEnum.RELATES_TO,
			taskFromId: 'task-1',
			taskToId: 'task-2',
			organizationId: fixture.organizationId,
			tenantId: fixture.tenantId
		};

		let restore: () => void;
		let save: jest.SpyInstance;
		let beforeLink: jest.Mock;
		let service: TaskLinkedIssueService;

		beforeEach(() => {
			({ restore } = asTenantUser(fixture));
			jest.spyOn(TenantAwareCrudService.prototype, 'findOneByIdString').mockResolvedValue(STORED_LINK as never);
			save = jest
				.spyOn(TenantAwareCrudService.prototype, 'create')
				.mockImplementation(async (entity) => ({ id: 'link-new', ...entity }) as never);
			beforeLink = jest.fn();
			service = Object.create(TaskLinkedIssueService.prototype);
			Object.assign(service, { writeGuard: { beforeLink }, activityLogService: { logActivity: jest.fn() } });
		});

		afterEach(() => restore());

		it('refuses a new link before it is written, with its 422 rather than the 400 of a failed write', async () => {
			beforeLink.mockResolvedValue(CYCLE);
			const link = {
				action: TaskRelatedIssuesRelationEnum.BLOCKS,
				taskFromId: 'task-2',
				taskToId: 'task-1',
				organizationId: fixture.organizationId
			};

			const error = await refusalOf(service.create(link as never));

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expectRefusal(error, CYCLE);
			expect(save).not.toHaveBeenCalled();
			expect(beforeLink).toHaveBeenCalledWith({ link: { ...link, tenantId: fixture.tenantId }, previous: null });
		});

		it('refuses a changed link before it is written, with the link it changes', async () => {
			beforeLink.mockResolvedValue(CYCLE);

			const error = await refusalOf(
				service.update('link-1', { action: TaskRelatedIssuesRelationEnum.IS_BLOCKED_BY } as never)
			);

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expect(save).not.toHaveBeenCalled();
			const [check] = beforeLink.mock.calls[0];
			expect(check.previous).toEqual(STORED_LINK);
			expect(check.link).toMatchObject({
				id: 'link-1',
				action: TaskRelatedIssuesRelationEnum.IS_BLOCKED_BY,
				taskFromId: 'task-1',
				taskToId: 'task-2'
			});
		});

		it('writes a link the guard lets go on as before', async () => {
			beforeLink.mockResolvedValue(null);

			await service.create({ ...STORED_LINK, id: undefined } as never);

			expect(save).toHaveBeenCalledTimes(1);
		});
	});

	describe('TIMESHEET_APPROVAL_ROUTER on the existing status route (TimesheetUpdateStatusHandler)', () => {
		const SELF_APPROVAL = {
			code: ApiErrorCode.TIMESHEET_SELF_APPROVAL,
			message: 'You cannot approve your own timesheet in Acme Studio.'
		};

		let onStatusChange: jest.Mock;
		let transaction: jest.Mock;
		let handler: TimesheetUpdateStatusHandler;

		beforeEach(() => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-acme');
			jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-marie');
			jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
				(permission: PermissionsEnum) => permission === PermissionsEnum.CAN_APPROVE_TIMESHEET
			);
			onStatusChange = jest.fn();
			const manager = { find: jest.fn(async () => []), update: jest.fn(async () => ({ affected: 1 })) };
			transaction = jest.fn(async (work: (m: unknown) => unknown) => work(manager));
			const timeSheetService = { update: jest.fn(), find: jest.fn().mockResolvedValue([]) };
			handler = new TimesheetUpdateStatusHandler(
				timeSheetService as never,
				{} as never,
				{ transaction } as never,
				undefined,
				{ onStatusChange }
			);
		});

		const approve = () =>
			handler.execute(
				new TimesheetUpdateStatusCommand({
					ids: ['ts-1'],
					status: TimesheetStatus.APPROVED,
					organizationId: 'org-acme'
				} as never)
			);

		it('refuses the change before the status is written', async () => {
			onStatusChange.mockResolvedValue(SELF_APPROVAL);

			const error = await refusalOf(approve());

			expect(error).toBeInstanceOf(WriteGuardRefusedException);
			expectRefusal(error, SELF_APPROVAL);
			expect(transaction).not.toHaveBeenCalled();
			expect(onStatusChange).toHaveBeenCalledWith({
				timesheetIds: ['ts-1'],
				status: TimesheetStatus.APPROVED,
				reason: null,
				organizationId: 'org-acme',
				tenantId: 'tenant-acme',
				changedByUserId: 'user-marie'
			});
		});

		it('writes the status as before when the router lets the change go on', async () => {
			onStatusChange.mockResolvedValue(undefined);

			await approve();

			expect(transaction).toHaveBeenCalledTimes(1);
		});
	});
});
