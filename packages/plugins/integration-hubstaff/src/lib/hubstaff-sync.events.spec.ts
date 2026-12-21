import { BaseEntityEnum, HubstaffRunOutcome, PermissionsEnum } from '@gauzy/contracts';
import { EventOutbox, MultiORMEnum, registeredNotificationCategories } from '@gauzy/core';
import {
	failureNoticeKeyOf,
	HUBSTAFF_CONNECTION_AGGREGATE_TYPE,
	HUBSTAFF_SYNC_FAILED_CATEGORY,
	HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE,
	HubstaffSyncEvent,
	HubstaffSyncEvents,
	runEndFacts,
	runEventOf
} from './hubstaff-sync.events';

const INPUT = {
	integrationId: 'connection-1',
	tenantId: 'tenant-1',
	organizationId: 'org-1',
	hubstaffOrganizationId: '123',
	start: '2026-12-01',
	end: '2026-12-15',
	full: false
};
const VARIABLES = {
	counts: { project: 2, task: 3 },
	issues: [{ entity: 'task', sourceId: '9', reason: 'gone' }],
	issuesNotListed: 4,
	// What a run passes between its steps stays out of its facts
	projects: [{ sourceId: '11', id: 'project-1' }]
};

describe('Hubstaff sync run facts', () => {
	it('appends one fact per outcome a person or a rule acts on, and none for a cancelled run', () => {
		expect(runEventOf(HubstaffRunOutcome.SUCCEEDED)).toBe(HubstaffSyncEvent.RUN_SUCCEEDED);
		expect(runEventOf(HubstaffRunOutcome.RATE_LIMITED)).toBe(HubstaffSyncEvent.RUN_RATE_LIMITED);
		expect(runEventOf(HubstaffRunOutcome.FAILED)).toBe(HubstaffSyncEvent.RUN_FAILED);
		expect(runEventOf(HubstaffRunOutcome.AUTHORIZATION_EXPIRED)).toBe(HubstaffSyncEvent.RUN_FAILED);
		expect(runEventOf(HubstaffRunOutcome.CANCELLED)).toBeUndefined();
	});

	it("tells a run's end by ids, days and counts, in the run's tenant and organization", () => {
		expect(
			runEndFacts(INPUT as never, 'run-1', VARIABLES as never, { outcome: HubstaffRunOutcome.SUCCEEDED })
		).toEqual([
			{
				name: 'hubstaff_sync_run.succeeded',
				aggregateType: HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE,
				aggregateId: 'run-1',
				data: {
					runId: 'run-1',
					integrationId: 'connection-1',
					hubstaffOrganizationId: '123',
					outcome: HubstaffRunOutcome.SUCCEEDED,
					full: false,
					start: '2026-12-01',
					end: '2026-12-15',
					counts: { project: 2, task: 3 },
					issues: 5
				},
				headers: { causationId: 'run-1' },
				tenantId: 'tenant-1',
				organizationId: 'org-1'
			}
		]);
	});

	it("adds the error's code to a failed run's fact, and the connection's own fact when its authorization expired", () => {
		const failed = runEndFacts(INPUT as never, 'run-1', {} as never, {
			outcome: HubstaffRunOutcome.FAILED,
			errorCode: 'HUBSTAFF_SYNC_STEP_FAILED'
		});
		expect(failed).toEqual([
			expect.objectContaining({
				name: 'hubstaff_sync_run.failed',
				data: expect.objectContaining({ errorCode: 'HUBSTAFF_SYNC_STEP_FAILED', counts: {}, issues: 0 })
			})
		]);

		const expired = runEndFacts(INPUT as never, 'run-1', {} as never, {
			outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED,
			authorizationExpired: true
		});
		expect(expired.map(({ name }) => name)).toEqual([
			'hubstaff_sync_run.failed',
			'hubstaff_connection.authorization_expired'
		]);
		// A refused run's fact carries the code an API answer gives it, as every failed run's fact carries one
		expect(expired[0].data).toEqual(
			expect.objectContaining({
				outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED,
				errorCode: 'HUBSTAFF_AUTHORIZATION_EXPIRED'
			})
		);
		expect(expired[1]).toEqual(
			expect.objectContaining({
				aggregateType: HUBSTAFF_CONNECTION_AGGREGATE_TYPE,
				aggregateId: 'connection-1',
				data: { integrationId: 'connection-1', runId: 'run-1' },
				organizationId: 'org-1'
			})
		);
	});

	it('keys the failure notice by connection and day', () => {
		expect(failureNoticeKeyOf('connection-1', new Date('2026-12-20T23:59:00Z'))).toBe(
			'hubstaff:sync-failed:connection-1:2026-12-20'
		);
		expect(failureNoticeKeyOf('connection-1', new Date('2026-12-21T00:00:00Z'))).not.toBe(
			failureNoticeKeyOf('connection-1', new Date('2026-12-20T23:59:00Z'))
		);
	});

	it('declares the notice category', () => {
		expect(registeredNotificationCategories()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					key: HUBSTAFF_SYNC_FAILED_CATEGORY,
					owner: '@gauzy/plugin-integration-hubstaff'
				})
			])
		);
	});
});

describe('HubstaffSyncEvents', () => {
	let outbox: { append: jest.Mock };
	let notifications: { notify: jest.Mock };
	let find: jest.Mock;
	let events: HubstaffSyncEvents;
	let transaction: jest.Mock;
	let context: Record<string, unknown>;

	beforeEach(() => {
		outbox = { append: jest.fn(async () => ({})) };
		notifications = { notify: jest.fn(async () => ({ recipients: [] })) };
		find = jest.fn(async () => [{ id: 'employee-1' }, { id: 'employee-2' }]);
		events = new HubstaffSyncEvents(outbox as never, notifications as never, { manager: { find } } as never);
		transaction = jest.fn(
			async (work: (manager: unknown) => Promise<unknown>) => await work('transaction-manager')
		);
		context = { operationId: 'run-1', orm: MultiORMEnum.TypeORM, manager: { transaction } };
	});

	it("appends a run's facts in one transaction of the step's manager, and tells nobody of a success", async () => {
		await events.runEnded(INPUT as never, context as never, VARIABLES as never, {
			outcome: HubstaffRunOutcome.SUCCEEDED
		});

		expect(transaction).toHaveBeenCalledTimes(1);
		expect(outbox.append).toHaveBeenCalledWith(
			'transaction-manager',
			expect.objectContaining({ name: 'hubstaff_sync_run.succeeded' })
		);
		expect(notifications.notify).not.toHaveBeenCalled();
	});

	it("appends through MikroORM's own transaction there", async () => {
		const transactional = jest.fn(async (work: (em: unknown) => Promise<unknown>) => await work('fork'));
		context = { operationId: 'run-1', orm: MultiORMEnum.MikroORM, manager: { transactional } };

		await events.runEnded(INPUT as never, context as never, {} as never, {
			outcome: HubstaffRunOutcome.RATE_LIMITED
		});

		expect(transactional).toHaveBeenCalledTimes(1);
		expect(outbox.append).toHaveBeenCalledWith(
			'fork',
			expect.objectContaining({ name: 'hubstaff_sync_run.rate_limited' })
		);
	});

	it('tells the people who may change integrations of a failure, once a day per connection', async () => {
		await events.runEnded(INPUT as never, context as never, {} as never, {
			outcome: HubstaffRunOutcome.FAILED,
			errorCode: 'HUBSTAFF_SYNC_STEP_FAILED'
		});
		await events.runEnded(INPUT as never, { ...context, operationId: 'run-2' } as never, {} as never, {
			outcome: HubstaffRunOutcome.FAILED
		});

		expect(find).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				where: expect.objectContaining({
					organizationId: 'org-1',
					tenantId: 'tenant-1',
					isActive: true,
					isArchived: false,
					user: {
						isActive: true,
						role: { rolePermissions: { permission: PermissionsEnum.INTEGRATION_EDIT, enabled: true } }
					}
				})
			})
		);
		expect(notifications.notify).toHaveBeenCalledTimes(2);
		const [first, second] = notifications.notify.mock.calls.map(([dispatch]) => dispatch);
		expect(first).toEqual(
			expect.objectContaining({
				category: HUBSTAFF_SYNC_FAILED_CATEGORY,
				recipients: [{ employeeId: 'employee-1' }, { employeeId: 'employee-2' }],
				record: { recordType: BaseEntityEnum.Organization, recordId: 'org-1' },
				dedupeKey: failureNoticeKeyOf('connection-1', new Date()),
				tenantId: 'tenant-1',
				organizationId: 'org-1'
			})
		);
		// The second failure of the day carries the same key: the dispatcher sends nobody the notice twice
		expect(second.dedupeKey).toBe(first.dedupeKey);
	});

	it('tells of an expired authorization what to do', async () => {
		await events.runEnded(INPUT as never, context as never, {} as never, {
			outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED,
			authorizationExpired: true
		});

		expect(outbox.append.mock.calls.map(([, fact]) => fact.name)).toEqual([
			'hubstaff_sync_run.failed',
			'hubstaff_connection.authorization_expired'
		]);
		expect(notifications.notify.mock.calls[0][0].title).toMatch(/authorize it again/);
	});

	it('tells to authorize again a connection whose authorization had expired before the run too', async () => {
		await events.runEnded(INPUT as never, context as never, {} as never, {
			outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED,
			authorizationExpired: false
		});

		// The connection's own fact was told by the run that saw it expire
		expect(outbox.append.mock.calls.map(([, fact]) => fact.name)).toEqual(['hubstaff_sync_run.failed']);
		const [notice] = notifications.notify.mock.calls[0];
		expect(notice.title).toMatch(/authorize it again/);
		expect(notice.body).not.toMatch(/start a run again/);
	});

	it('sends no notice nobody may read, and logs a notice that cannot be sent', async () => {
		find.mockResolvedValueOnce([]);
		await events.runEnded(INPUT as never, context as never, {} as never, { outcome: HubstaffRunOutcome.FAILED });
		expect(notifications.notify).not.toHaveBeenCalled();

		notifications.notify.mockRejectedValueOnce(new Error('inbox down'));
		await expect(
			events.runEnded(INPUT as never, context as never, {} as never, { outcome: HubstaffRunOutcome.FAILED })
		).resolves.toBeUndefined();
	});

	describe("a run's told end, appended once", () => {
		const RUN_FACT = {
			tenantId: 'tenant-1',
			aggregateType: HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE,
			aggregateId: 'run-1',
			eventName: HubstaffSyncEvent.RUN_FAILED
		};
		const EXPIRED = { outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED, authorizationExpired: true };
		let count: jest.Mock;

		beforeEach(() => {
			count = jest.fn(async () => 0);
			transaction = jest.fn(async (work: (manager: unknown) => Promise<unknown>) => await work({ count }));
			context = { operationId: 'run-1', orm: MultiORMEnum.TypeORM, manager: { transaction } };
		});

		it("appends every fact of the end while the run's own fact is not on the outbox", async () => {
			await events.runEnded(INPUT as never, context as never, {} as never, EXPIRED, { once: true });

			expect(count).toHaveBeenCalledWith(EventOutbox, { where: RUN_FACT });
			expect(outbox.append.mock.calls.map(([manager, fact]) => [manager, fact.name])).toEqual([
				[{ count }, HubstaffSyncEvent.RUN_FAILED],
				[{ count }, HubstaffSyncEvent.AUTHORIZATION_EXPIRED]
			]);
		});

		it('appends none once an attempt stopped before keeping it wrote the end, and still tells', async () => {
			count.mockResolvedValueOnce(1);

			await events.runEnded(INPUT as never, context as never, {} as never, EXPIRED, { once: true });

			expect(outbox.append).not.toHaveBeenCalled();
			// The notice's key sends it once a day: an attempt stopped before it was sent sends it now
			expect(notifications.notify).toHaveBeenCalledTimes(1);
		});

		it("reads the outbox through MikroORM's own transaction there", async () => {
			count.mockResolvedValueOnce(1);
			const transactional = jest.fn(async (work: (em: unknown) => Promise<unknown>) => await work({ count }));
			context = { operationId: 'run-1', orm: MultiORMEnum.MikroORM, manager: { transactional } };

			await events.runEnded(INPUT as never, context as never, {} as never, EXPIRED, { once: true });

			expect(count).toHaveBeenCalledWith(EventOutbox, RUN_FACT);
			expect(outbox.append).not.toHaveBeenCalled();
		});

		it('reads nothing without once: a failure told after an operator retry is a fact of its own', async () => {
			count.mockResolvedValue(1);

			await events.runEnded(INPUT as never, context as never, {} as never, {
				outcome: HubstaffRunOutcome.FAILED
			});

			expect(count).not.toHaveBeenCalled();
			expect(outbox.append).toHaveBeenCalledTimes(1);
		});
	});

	it('fails when a fact cannot be written, so the step is tried again', async () => {
		outbox.append.mockRejectedValueOnce(new Error('connection lost'));

		await expect(
			events.runEnded(INPUT as never, context as never, {} as never, { outcome: HubstaffRunOutcome.SUCCEEDED })
		).rejects.toThrow('connection lost');
	});
});
