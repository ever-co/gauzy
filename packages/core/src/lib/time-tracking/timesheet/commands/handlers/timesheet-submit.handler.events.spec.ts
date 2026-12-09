// Must stay first: loads the entity graph before any handler pulls an entity (see activity.controller.spec.ts).
import '../../../../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { TimesheetStatus } from '@gauzy/contracts';
import { Timesheet } from '../../timesheet.entity';
import { ITimesheetStatusChange, TimesheetStatusTransition } from '../../../time-tracking-events';
import { TimesheetSubmitCommand } from '../timesheet-submit.command';
import { TimesheetSubmitHandler } from './timesheet-submit.handler';

// A database that takes row locks, as PostgreSQL and MySQL do.
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	isBetterSqlite3: jest.fn(() => false),
	isSqlite: jest.fn(() => false)
}));

/**
 * A submit and a withdrawal tell of each timesheet they changed (`time_tracking.timesheet.status_changed`) only while
 * an outbox consumer listens for it, from the timesheet as the change left it: read in the change's transaction where
 * the outbox can share it, right after the change otherwise. Without a consumer they write exactly as before.
 */
const ORGANIZATION_ID = 'org-acme';
const SUBMITTED_AT = new Date('2026-11-23T17:00:00.000Z');

const pendingTimesheet = (id: string) => ({
	id,
	tenantId: 'tenant-acme',
	organizationId: ORGANIZATION_ID,
	employeeId: `employee-${id}`,
	status: TimesheetStatus.PENDING,
	employee: { user: { email: `${id}@example.com` } }
});

/** A manager whose reads of timesheets answer the rows as stored now, keyed by id. */
function managerOver(stored: Map<string, Record<string, unknown>>, name: string) {
	const repository = { name: `${name} repository` };
	const manager = {
		name,
		getRepository: jest.fn(() => repository),
		find: jest.fn(async (_entity: unknown, options: { where: { id: { value: string[] } } }) =>
			options.where.id.value.map((id) => stored.get(id)).filter(Boolean)
		)
	};
	return { manager, repository };
}

function setup({ consumed = true, within = true } = {}) {
	const stored = new Map<string, Record<string, unknown>>();
	const { manager, repository } = managerOver(stored, 'transaction');
	const { manager: ownManager } = managerOver(stored, 'own');
	const dataSource = {
		manager: ownManager,
		transaction: jest.fn(async (work: (m: unknown) => unknown) => work(manager))
	};
	const timeSheetService = {
		find: jest.fn(),
		update: jest.fn().mockResolvedValue({ affected: 1 }),
		findOneByWhereOptions: jest.fn().mockResolvedValue({ id: 'ts-1' })
	};
	const statusEvents = {
		isConsumed: jest.fn(() => consumed),
		appendsWithinWrites: jest.fn(() => within),
		readChanges: jest.fn(async (usedManager: unknown, read: (m: unknown) => Promise<unknown>) => read(usedManager)),
		recordWithin: jest.fn<Promise<void>, [unknown, ITimesheetStatusChange[]]>(async () => undefined),
		record: jest.fn<Promise<void>, [ITimesheetStatusChange[]]>(async () => undefined)
	};
	const emailService = { timesheetSubmit: jest.fn() };
	const handler = new TimesheetSubmitHandler(
		timeSheetService as never,
		emailService as never,
		dataSource as never,
		statusEvents as never
	);
	const run = (status: 'submit' | 'unsubmit', ids = ['ts-1', 'ts-2']) =>
		handler.execute(new TimesheetSubmitCommand({ ids, status, organizationId: ORGANIZATION_ID } as never));
	return { stored, repository, manager, ownManager, dataSource, timeSheetService, statusEvents, run };
}

/** The changes a call to `recordWithin` (with its manager) or `record` was handed. */
const changesOf = (call: unknown[]) => call[call.length - 1] as ITimesheetStatusChange[];

describe('TimesheetSubmitHandler: the timesheet status event', () => {
	afterEach(() => jest.restoreAllMocks());

	it('writes and answers as before when no consumer listens', async () => {
		const { dataSource, timeSheetService, statusEvents, run } = setup({ consumed: false });
		timeSheetService.find
			.mockResolvedValueOnce([pendingTimesheet('ts-1')])
			.mockResolvedValueOnce([pendingTimesheet('ts-1')]);

		const answered = await run('submit');
		await run('unsubmit');

		expect(answered).toEqual([pendingTimesheet('ts-1')]);
		expect(dataSource.transaction).not.toHaveBeenCalled();
		expect(timeSheetService.update).toHaveBeenCalledTimes(2);
		expect(timeSheetService.update.mock.contexts.every((context) => context === timeSheetService)).toBe(true);
		expect(timeSheetService.findOneByWhereOptions).not.toHaveBeenCalled();
		expect(statusEvents.recordWithin).not.toHaveBeenCalled();
		expect(statusEvents.record).not.toHaveBeenCalled();
	});

	it('tells of each submission in the transaction of its claim, written through that transaction', async () => {
		const { stored, repository, manager, dataSource, timeSheetService, statusEvents, run } = setup();
		timeSheetService.find
			.mockResolvedValueOnce([pendingTimesheet('ts-1'), pendingTimesheet('ts-2')])
			.mockResolvedValueOnce([pendingTimesheet('ts-1'), pendingTimesheet('ts-2')]);
		// Another submit won the race for ts-2: its claim changes no row
		timeSheetService.update.mockResolvedValueOnce({ affected: 1 }).mockResolvedValueOnce({ affected: 0 });
		stored.set('ts-1', { ...pendingTimesheet('ts-1'), submittedAt: SUBMITTED_AT });

		await run('submit');

		expect(dataSource.transaction).toHaveBeenCalledTimes(2);
		expect(manager.getRepository).toHaveBeenCalledWith(Timesheet);
		const writtenThrough = timeSheetService.update.mock.contexts.map(
			(context: { typeOrmRepository?: unknown }) => context.typeOrmRepository
		);
		expect(writtenThrough).toEqual([repository, repository]);
		expect(statusEvents.recordWithin).toHaveBeenCalledTimes(1);
		expect(statusEvents.recordWithin.mock.calls[0][0]).toBe(manager);
		const changes = changesOf(statusEvents.recordWithin.mock.calls[0]);
		expect(changes).toHaveLength(1);
		expect(changes[0].transition).toBe(TimesheetStatusTransition.SUBMITTED);
		expect(changes[0].previousStatus).toBe(TimesheetStatus.PENDING);
		expect(changes[0].timesheet).toMatchObject({
			id: 'ts-1',
			tenantId: 'tenant-acme',
			employeeId: 'employee-ts-1',
			submittedAt: SUBMITTED_AT
		});
		expect(statusEvents.record).not.toHaveBeenCalled();
	});

	it('tells of a submission with the status the timesheet holds when it is claimed, not the one read before', async () => {
		const { stored, manager, timeSheetService, statusEvents, run } = setup();
		timeSheetService.find.mockResolvedValueOnce([pendingTimesheet('ts-1')]).mockResolvedValueOnce([]);
		// Paul approved the timesheet between the pending read and the claim: the claim still goes through
		const approvedAt = new Date('2026-11-23T16:59:00.000Z');
		stored.set('ts-1', {
			...pendingTimesheet('ts-1'),
			status: TimesheetStatus.APPROVED,
			approvedAt,
			approvedById: 'user-paul',
			submittedAt: SUBMITTED_AT
		});

		await run('submit', ['ts-1']);

		expect(manager.find).toHaveBeenCalledTimes(1);
		const [change] = changesOf(statusEvents.recordWithin.mock.calls[0]);
		expect(change.previousStatus).toBe(TimesheetStatus.APPROVED);
		expect(change.timesheet).toMatchObject({
			status: TimesheetStatus.APPROVED,
			approvedById: 'user-paul',
			approvedAt
		});
	});

	it('tells of each submission right after its claim where the outbox cannot share the transaction', async () => {
		const { stored, ownManager, dataSource, timeSheetService, statusEvents, run } = setup({ within: false });
		timeSheetService.find
			.mockResolvedValueOnce([pendingTimesheet('ts-1'), pendingTimesheet('ts-2')])
			.mockResolvedValueOnce([pendingTimesheet('ts-1'), pendingTimesheet('ts-2')]);
		timeSheetService.update.mockResolvedValueOnce({ affected: 0 }).mockResolvedValueOnce({ affected: 1 });
		stored.set('ts-2', {
			...pendingTimesheet('ts-2'),
			status: TimesheetStatus.IN_REVIEW,
			submittedAt: SUBMITTED_AT
		});

		await run('submit');

		expect(dataSource.transaction).not.toHaveBeenCalled();
		expect(statusEvents.readChanges.mock.calls[0][0]).toBe(ownManager);
		expect(statusEvents.record).toHaveBeenCalledTimes(1);
		const changes = changesOf(statusEvents.record.mock.calls[0]);
		expect(changes.map((change) => [change.timesheet.id, change.timesheet.status])).toEqual([
			['ts-2', TimesheetStatus.IN_REVIEW]
		]);
		expect(statusEvents.recordWithin).not.toHaveBeenCalled();
	});

	it('withdraws each submitted timesheet only while it is still submitted, and tells of the ones it withdrew', async () => {
		const { stored, repository, manager, timeSheetService, statusEvents, run } = setup();
		timeSheetService.find
			.mockResolvedValueOnce([
				{ ...pendingTimesheet('ts-1'), submittedAt: SUBMITTED_AT },
				{ ...pendingTimesheet('ts-2'), submittedAt: SUBMITTED_AT }
			])
			.mockResolvedValueOnce([]);
		// Another withdrawal of ts-2 went through first: this one changes no row of it
		timeSheetService.update.mockResolvedValueOnce({ affected: 1 }).mockResolvedValueOnce({ affected: 0 });
		stored.set('ts-1', { ...pendingTimesheet('ts-1'), submittedAt: null });

		await run('unsubmit');

		const [submittedRead] = timeSheetService.find.mock.calls[0];
		expect(submittedRead.where.submittedAt.type).toBe('not');
		// One conditional write per submitted timesheet, through its own transaction; no write over all the ids
		expect(timeSheetService.update).toHaveBeenCalledTimes(2);
		for (const [index, [criteria, payload]] of timeSheetService.update.mock.calls.entries()) {
			expect(criteria.id).toBe(['ts-1', 'ts-2'][index]);
			expect(criteria.organizationId).toBe(ORGANIZATION_ID);
			expect(criteria.submittedAt.type).toBe('not');
			expect(payload).toEqual({ submittedAt: null });
			expect(timeSheetService.update.mock.contexts[index].typeOrmRepository).toBe(repository);
		}
		expect(statusEvents.recordWithin).toHaveBeenCalledTimes(1);
		expect(statusEvents.recordWithin.mock.calls[0][0]).toBe(manager);
		expect(changesOf(statusEvents.recordWithin.mock.calls[0])).toEqual([
			{
				timesheet: { ...pendingTimesheet('ts-1'), submittedAt: null },
				transition: TimesheetStatusTransition.WITHDRAWN,
				previousStatus: TimesheetStatus.PENDING
			}
		]);
	});

	it('refuses a withdrawal of timesheets the caller may not change as an unannounced one does', async () => {
		const { timeSheetService, statusEvents, run } = setup();
		const refusal = new NotFoundException('The requested record was not found');
		timeSheetService.findOneByWhereOptions.mockRejectedValueOnce(refusal);

		await expect(run('unsubmit')).rejects.toBe(refusal);

		const [criteria] = timeSheetService.findOneByWhereOptions.mock.calls[0];
		expect(criteria.id.value).toEqual(['ts-1', 'ts-2']);
		expect(criteria.organizationId).toBe(ORGANIZATION_ID);
		expect(timeSheetService.update).not.toHaveBeenCalled();
		expect(statusEvents.recordWithin).not.toHaveBeenCalled();
	});
});
