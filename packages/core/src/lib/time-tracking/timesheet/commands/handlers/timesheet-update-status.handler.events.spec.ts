// Must stay first: loads the entity graph before any handler pulls an entity (see activity.controller.spec.ts).
import '../../../../core/entities/internal';

import { PermissionsEnum, TimesheetStatus } from '@gauzy/contracts';
import { RequestContext } from '../../../../core/context';
import { recordTimeLogHistory } from '../../../time-log/time-log-history.writer';
import { TimeLog } from '../../../time-log/time-log.entity';
import { ITimesheetStatusChange, TimesheetStatusTransition } from '../../../time-tracking-events';
import { Timesheet } from '../../timesheet.entity';
import { TimesheetUpdateStatusCommand } from '../timesheet-update-status.command';
import { TimesheetUpdateStatusHandler } from './timesheet-update-status.handler';

// A database that takes row locks, as PostgreSQL and MySQL do.
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	isBetterSqlite3: jest.fn(() => false),
	isSqlite: jest.fn(() => false)
}));
// The history rows have their own spec (timesheet-update-status.handler.history.spec.ts).
jest.mock('../../../time-log/time-log-history.writer', () => ({
	...jest.requireActual('../../../time-log/time-log-history.writer'),
	recordTimeLogHistory: jest.fn(async () => undefined)
}));

/**
 * A status change tells of each timesheet whose status it changed (`time_tracking.timesheet.status_changed`) only
 * while an outbox consumer listens for it: in the transaction that writes the status where the outbox can share it,
 * right after it otherwise. Without a consumer it reads and writes exactly as before.
 */
describe('TimesheetUpdateStatusHandler: the timesheet status event', () => {
	const APPROVED_ROW = {
		id: 'ts-1',
		tenantId: 'tenant-acme',
		organizationId: 'org-acme',
		employeeId: 'employee-marie',
		status: TimesheetStatus.APPROVED,
		submittedAt: new Date('2026-11-23T17:00:00.000Z'),
		approvedAt: new Date('2026-11-24T09:00:00.000Z'),
		approvedById: 'user-paul'
	};

	function setup(storedStatus: TimesheetStatus, { consumed = true, within = true } = {}) {
		const manager = {
			find: jest.fn(async (entity: unknown, options: { lock?: unknown }) => {
				if (entity === TimeLog) {
					return [];
				}
				if (options.lock) {
					return [{ id: 'ts-1', status: storedStatus }];
				}
				return [APPROVED_ROW];
			}),
			update: jest.fn(async () => ({ affected: 1 }))
		};
		const steps: string[] = [];
		const dataSource = {
			transaction: jest.fn(async (work: (m: unknown) => unknown) => {
				const result = await work(manager);
				steps.push('commit');
				return result;
			})
		};
		const statusEvents = {
			isConsumed: jest.fn(() => consumed),
			appendsWithinWrites: jest.fn(() => within),
			readChanges: jest.fn(async (manager: unknown, read: (m: unknown) => Promise<unknown>) => read(manager)),
			recordWithin: jest.fn(async () => {
				steps.push('recordWithin');
			}),
			record: jest.fn(async () => {
				steps.push('record');
			})
		};
		const timeSheetService = { update: jest.fn(), find: jest.fn().mockResolvedValue([]) };
		const handler = new TimesheetUpdateStatusHandler(
			timeSheetService as never,
			{} as never,
			dataSource as never,
			statusEvents as never
		);
		const update = (status: TimesheetStatus) =>
			handler.execute(
				new TimesheetUpdateStatusCommand({ ids: ['ts-1'], status, organizationId: 'org-acme' } as never)
			);
		return { manager, dataSource, statusEvents, steps, update };
	}

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-acme');
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-paul');
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
			(permission: PermissionsEnum) => permission === PermissionsEnum.CAN_APPROVE_TIMESHEET
		);
		(recordTimeLogHistory as jest.Mock).mockClear();
	});
	afterEach(() => jest.restoreAllMocks());

	it('reads and writes as before when no consumer listens', async () => {
		const { manager, statusEvents, update } = setup(TimesheetStatus.PENDING, { consumed: false });

		await update(TimesheetStatus.APPROVED);

		// The status read under lock and the entries of the history, nothing more
		expect(manager.find.mock.calls.map(([entity]) => entity)).toEqual([Timesheet, TimeLog]);
		expect(manager.update).toHaveBeenCalledTimes(1);
		expect(statusEvents.recordWithin).not.toHaveBeenCalled();
		expect(statusEvents.record).not.toHaveBeenCalled();
	});

	it('tells of the change in the transaction that writes the status, with the status it replaced', async () => {
		const { manager, statusEvents, steps, update } = setup(TimesheetStatus.PENDING);

		await update(TimesheetStatus.APPROVED);

		expect(steps).toEqual(['recordWithin', 'commit']);
		const [usedManager, changes] = statusEvents.recordWithin.mock.calls[0] as unknown as [
			unknown,
			ITimesheetStatusChange[]
		];
		expect(usedManager).toBe(manager);
		expect(changes).toEqual([
			{ timesheet: APPROVED_ROW, transition: TimesheetStatusTransition.STATUS_CHANGED, previousStatus: 'PENDING' }
		]);
		expect(statusEvents.record).not.toHaveBeenCalled();
	});

	it('tells of the change right after its transaction where the outbox cannot share it', async () => {
		const { statusEvents, steps, update } = setup(TimesheetStatus.DENIED, { within: false });

		await update(TimesheetStatus.APPROVED);

		expect(steps).toEqual(['commit', 'record']);
		const [changes] = statusEvents.record.mock.calls[0] as unknown as [ITimesheetStatusChange[]];
		expect(changes).toHaveLength(1);
		expect(changes[0].previousStatus).toBe(TimesheetStatus.DENIED);
	});

	it('tells of nothing when the status does not change', async () => {
		const { manager, statusEvents, update } = setup(TimesheetStatus.APPROVED);

		await update(TimesheetStatus.APPROVED);

		expect(manager.find.mock.calls.map(([entity]) => entity)).toEqual([Timesheet]);
		expect(statusEvents.recordWithin).toHaveBeenCalledWith(manager, []);
	});
});
