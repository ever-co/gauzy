import { Logger } from '@nestjs/common';
import { IOutboxWriteInput, TimesheetStatus } from '@gauzy/contracts';
import * as utils from '../../core/utils';
import * as historyWriter from '../time-log/time-log-history.writer';
import {
	ITimesheetStatusChange,
	TIMESHEET_AGGREGATE_TYPE,
	TIMESHEET_STATUS_CHANGED,
	TimesheetStatusTransition
} from '../time-tracking-events';
import { TimesheetStatusEventsService } from './timesheet-status-events.service';

/**
 * `time_tracking.timesheet.status_changed` is appended only while a consumer is registered for it, in the
 * transaction of its write where the outbox can share it, and right after the write otherwise. It never fails the
 * change of a timesheet.
 */

const APPROVED: ITimesheetStatusChange = {
	timesheet: {
		id: 'ts-1',
		tenantId: 'tenant-acme',
		organizationId: 'org-acme',
		employeeId: 'employee-marie',
		status: TimesheetStatus.APPROVED,
		submittedAt: new Date('2026-11-23T17:00:00.000Z'),
		approvedAt: new Date('2026-11-24T09:00:00.000Z'),
		approvedById: 'user-paul'
	},
	transition: TimesheetStatusTransition.STATUS_CHANGED,
	previousStatus: TimesheetStatus.PENDING
};

function createService({ consumers = [] as string[][], failing = false } = {}) {
	const appended: Array<{ manager: unknown; input: IOutboxWriteInput }> = [];
	const manager = { name: 'own transaction' };
	const outbox = {
		append: jest.fn(async (usedManager: unknown, input: IOutboxWriteInput) => {
			if (failing) {
				throw new Error('The outbox refused the row');
			}
			appended.push({ manager: usedManager, input });
		}),
		mikroOrmEventOutboxRepository: undefined as unknown
	};
	const registry = {
		consumersFor: jest.fn((name: string) => consumers.filter((events) => events.includes(name)))
	};
	const dataSource = { manager: { transaction: jest.fn(async (work: (m: unknown) => unknown) => work(manager)) } };
	const service = new TimesheetStatusEventsService(outbox as never, registry as never, dataSource as never);
	jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	return { service, outbox, registry, dataSource, appended, manager };
}

describe('TimesheetStatusEventsService', () => {
	afterEach(() => jest.restoreAllMocks());

	it('is consumed only while a consumer is registered for the event', () => {
		expect(createService().service.isConsumed()).toBe(false);
		expect(createService({ consumers: [['time_log.stopped']] }).service.isConsumed()).toBe(false);
		expect(createService({ consumers: [[TIMESHEET_STATUS_CHANGED]] }).service.isConsumed()).toBe(true);
	});

	it('appends one event under the timesheet, with its ids, statuses and dates', async () => {
		const { service, appended, manager } = createService();

		await service.record([APPROVED]);

		expect(appended).toHaveLength(1);
		expect(appended[0].manager).toBe(manager);
		expect(appended[0].input).toEqual({
			name: TIMESHEET_STATUS_CHANGED,
			aggregateType: TIMESHEET_AGGREGATE_TYPE,
			aggregateId: 'ts-1',
			tenantId: 'tenant-acme',
			organizationId: 'org-acme',
			data: {
				timesheetId: 'ts-1',
				employeeId: 'employee-marie',
				transition: 'STATUS_CHANGED',
				status: 'APPROVED',
				previousStatus: 'PENDING',
				submittedAt: APPROVED.timesheet.submittedAt,
				approvedAt: APPROVED.timesheet.approvedAt,
				approvedById: 'user-paul'
			}
		});
	});

	it('appends in the transaction of the write, through a savepoint', async () => {
		const { service, appended, dataSource } = createService();
		const savepoint = { name: 'savepoint' };
		const write = { transaction: jest.fn(async (work: (m: unknown) => unknown) => work(savepoint)) };

		await service.recordWithin(write as never, [
			APPROVED,
			{ ...APPROVED, timesheet: { ...APPROVED.timesheet, id: 'ts-2' } }
		]);

		expect(write.transaction).toHaveBeenCalledTimes(1);
		expect(appended.map((row) => [row.manager, row.input.aggregateId])).toEqual([
			[savepoint, 'ts-1'],
			[savepoint, 'ts-2']
		]);
		expect(dataSource.manager.transaction).not.toHaveBeenCalled();
	});

	it('appends through MikroORM under MikroORM', async () => {
		const { service, outbox, dataSource } = createService();
		const transactionManager = { name: 'mikro-orm transaction' };
		const fork = { transactional: jest.fn(async (work: (em: unknown) => unknown) => work(transactionManager)) };
		outbox.mikroOrmEventOutboxRepository = { getEntityManager: () => ({ fork: () => fork }) };
		jest.spyOn(utils, 'getORMType').mockReturnValue(utils.MultiORMEnum.MikroORM);

		await service.record([APPROVED]);

		expect(fork.transactional).toHaveBeenCalledTimes(1);
		expect(outbox.append.mock.calls[0][0]).toBe(transactionManager);
		expect(dataSource.manager.transaction).not.toHaveBeenCalled();
	});

	it('never fails the change when the outbox refuses the event, inside or after the write', async () => {
		const { service } = createService({ failing: true });
		const write = { transaction: jest.fn(async (work: (m: unknown) => unknown) => work({})) };

		await expect(service.record([APPROVED])).resolves.toBeUndefined();
		await expect(service.recordWithin(write as never, [APPROVED])).resolves.toBeUndefined();
	});

	it('throws an error that ended the write transaction itself, a MySQL deadlock', async () => {
		const { service } = createService();
		const deadlock = Object.assign(new Error('Deadlock found when trying to get lock'), {
			driverError: { code: 'ER_LOCK_DEADLOCK', errno: 1213 }
		});
		const write = {
			transaction: jest.fn(async () => {
				throw deadlock;
			})
		};

		await expect(service.recordWithin(write as never, [APPROVED])).rejects.toBe(deadlock);
	});

	it('writes nothing for a timesheet that states no tenant or organization, and nothing for no change', async () => {
		const { service, outbox, dataSource } = createService();
		const write = { transaction: jest.fn() };

		await service.record([{ ...APPROVED, timesheet: { ...APPROVED.timesheet, organizationId: undefined } }]);
		await service.recordWithin(write as never, [
			{ ...APPROVED, timesheet: { ...APPROVED.timesheet, tenantId: undefined } }
		]);
		await service.record([]);

		expect(outbox.append).not.toHaveBeenCalled();
		expect(write.transaction).not.toHaveBeenCalled();
		expect(dataSource.manager.transaction).not.toHaveBeenCalled();
	});

	it('appends within writes under TypeORM on a database that locks rows, after them otherwise', () => {
		const { service } = createService();
		const orm = jest.spyOn(utils, 'getORMType').mockReturnValue(utils.MultiORMEnum.TypeORM);
		const locks = jest.spyOn(historyWriter, 'locksRowsForChange').mockReturnValue(true);
		expect(service.appendsWithinWrites()).toBe(true);

		locks.mockReturnValue(false);
		expect(service.appendsWithinWrites()).toBe(false);

		locks.mockReturnValue(true);
		orm.mockReturnValue(utils.MultiORMEnum.MikroORM);
		expect(service.appendsWithinWrites()).toBe(false);
	});

	it('reads the changes back through a savepoint, and a read that fails tells of nothing without failing the write', async () => {
		const { service } = createService();
		const savepoint = { name: 'savepoint' };
		const write = { transaction: jest.fn(async (work: (m: unknown) => unknown) => work(savepoint)) };
		const read = jest.fn(async () => [APPROVED]);

		await expect(service.readChanges(write as never, read)).resolves.toEqual([APPROVED]);
		expect(read).toHaveBeenCalledWith(savepoint);

		const failing = jest.fn(async () => {
			throw new Error('The timesheet could not be read');
		});
		await expect(service.readChanges(write as never, failing)).resolves.toEqual([]);
	});

	it('throws a read error that ended the write transaction itself, a MySQL deadlock', async () => {
		const { service } = createService();
		const deadlock = Object.assign(new Error('Deadlock found when trying to get lock'), {
			driverError: { code: 'ER_LOCK_DEADLOCK', errno: 1213 }
		});
		const write = {
			transaction: jest.fn(async () => {
				throw deadlock;
			})
		};

		await expect(service.readChanges(write as never, jest.fn())).rejects.toBe(deadlock);
	});
});
