// Must stay first: see time-log.service.spec.ts.
import '../../core/entities/internal';

import { BadRequestException, Logger } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Test, TestingModule } from '@nestjs/testing';
import { IManualTimeInput, TimeLogType } from '@gauzy/contracts';
import { MultiORMEnum } from '../../core/utils';
import { ManagedEmployeeService } from '../../employee/managed-employee.service';
import { TypeOrmEmployeeRepository } from '../../employee/repository/type-orm-employee.repository';
import { mockRequestContext } from '../testing/recording-query-builder';
import { TimeLogCreateCommand, TimeLogUpdateCommand } from './commands';
import { IManualTimeEntry, TASK_PROJECT_MISMATCH } from './organization-tracking-requirements';
import { TypeOrmTimeLogRepository } from './repository/type-orm-time-log.repository';
import { TimeLogService } from './time-log.service';

/**
 * GARD: time written by hand that names a project and a task of ANOTHER project is refused with a 400 the person can
 * read, before anything is cut or written. Time a tracker uploads (the desktop timer after working offline) is never
 * refused: it is filed under the task's project, so no time is lost. An entry stored with such a pair before this rule
 * can still have its time edited.
 */
describe('TimeLogService: manual time with a project and a task of another project', () => {
	const TENANT_ID = 'tenant-1';
	const ORGANIZATION_ID = 'organization-1';
	const EMPLOYEE_ID = 'employee-1';

	let service: TimeLogService;
	let execute: jest.Mock;
	let findOne: jest.Mock;
	let warn: jest.SpyInstance;

	const times = {
		employeeId: EMPLOYEE_ID,
		startedAt: new Date('2026-12-11T09:00:00.000Z'),
		stoppedAt: new Date('2026-12-11T10:00:00.000Z')
	};
	const mismatched = { ...times, projectId: 'project-other', taskId: 'task-1' } as IManualTimeInput;

	const commandOf = <T>(type: new (...args: never[]) => T): T | undefined =>
		execute.mock.calls.map(([command]) => command).find((command) => command instanceof type);

	beforeEach(async () => {
		execute = jest.fn().mockResolvedValue([]);
		findOne = jest.fn(async () => ({ id: 'task-1', projectId: 'project-of-task' }));
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

		const module: TestingModule = await Test.createTestingModule({ providers: [TimeLogService] })
			.useMocker((token) => {
				if (token === TypeOrmEmployeeRepository) {
					return {
						findOne: jest.fn(async () => ({
							id: EMPLOYEE_ID,
							organizationId: ORGANIZATION_ID,
							organization: {
								id: ORGANIZATION_ID,
								futureDateAllowed: true,
								allowManualTime: true,
								allowModifyTime: true,
								requireProject: true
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
				if (token === TypeOrmTimeLogRepository) {
					return { metadata: { tableName: 'time_log' }, manager: { findOne }, find: async () => [] };
				}
				return {};
			})
			.compile();

		service = module.get<TimeLogService>(TimeLogService);
		Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });
		mockRequestContext({
			tenantId: TENANT_ID,
			user: { id: 'user-1', employeeId: EMPLOYEE_ID },
			canChangeSelectedEmployee: true
		});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	describe('addManualTime', () => {
		it('refuses the entry with a 400 before anything is read for overlap or written', async () => {
			const error = await service.addManualTime(mismatched).catch((caught) => caught);

			expect(error).toBeInstanceOf(BadRequestException);
			expect(error.getResponse()).toMatchObject({
				code: TASK_PROJECT_MISMATCH,
				fields: ['projectId', 'taskId'],
				taskProjectId: 'project-of-task'
			});
			expect(error.getResponse().message).toContain('Zadanie należy do innego projektu');
			expect(execute).not.toHaveBeenCalled();
		});

		it('records an entry whose project is the one of its task', async () => {
			await service.addManualTime({ ...mismatched, projectId: 'project-of-task' });

			expect(commandOf(TimeLogCreateCommand)?.input).toMatchObject({
				projectId: 'project-of-task',
				taskId: 'task-1'
			});
		});

		it("files what a tracker uploads under the task's project, with a warning, and never refuses it", async () => {
			const upload: IManualTimeEntry = { ...mismatched, uploadedByTracker: true };

			await service.addManualTime(upload);

			expect(commandOf(TimeLogCreateCommand)?.input).toMatchObject({
				projectId: 'project-of-task',
				taskId: 'task-1'
			});
			const warnings = warn.mock.calls.map(([message]) => String(message));
			expect(warnings.some((message) => message.includes('project-other'))).toBe(true);
		});
	});

	describe('updateManualTime', () => {
		const stored = {
			id: 'log-1',
			employeeId: EMPLOYEE_ID,
			organizationId: ORGANIZATION_ID,
			tenantId: TENANT_ID,
			logType: TimeLogType.MANUAL,
			projectId: 'project-of-task',
			taskId: 'task-1',
			startedAt: times.startedAt,
			stoppedAt: times.stoppedAt
		};

		const storeLog = (log: Record<string, unknown>) =>
			jest.spyOn(service, 'findOneByIdString').mockImplementation(async () => ({ ...log }) as never);

		it('refuses an edit that moves the entry to a project its task is not in, before anything is written', async () => {
			storeLog(stored);

			const error = await service
				.updateManualTime('log-1', {
					...times,
					projectId: 'project-other',
					taskId: 'task-1'
				} as IManualTimeInput)
				.catch((caught) => caught);

			expect(error).toBeInstanceOf(BadRequestException);
			expect(error.getResponse()).toMatchObject({ code: TASK_PROJECT_MISMATCH });
			expect(execute).not.toHaveBeenCalled();
		});

		it('refuses an edit that names only a task of another project than the stored one', async () => {
			storeLog({ ...stored, projectId: 'project-other', taskId: null });

			const error = await service
				.updateManualTime('log-1', { ...times, taskId: 'task-1' } as IManualTimeInput)
				.catch((caught) => caught);

			expect(error).toBeInstanceOf(BadRequestException);
			expect(error.getResponse()).toMatchObject({ code: TASK_PROJECT_MISMATCH });
		});

		it('writes an edit of the time of an entry stored with a mismatched pair', async () => {
			storeLog({ ...stored, projectId: 'project-other' });

			await service.updateManualTime('log-1', mismatched);

			expect(commandOf(TimeLogUpdateCommand)).toBeDefined();
			expect(findOne).not.toHaveBeenCalled();
		});

		it('writes an edit that puts a mismatched entry under the project of its task', async () => {
			storeLog({ ...stored, projectId: 'project-other' });

			await service.updateManualTime('log-1', { ...mismatched, projectId: 'project-of-task' });

			expect(commandOf(TimeLogUpdateCommand)?.input).toMatchObject({
				projectId: 'project-of-task',
				taskId: 'task-1'
			});
		});
	});
});
