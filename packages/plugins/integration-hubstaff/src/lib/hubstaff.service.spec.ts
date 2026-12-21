import { ForbiddenException, HttpStatus, Logger, NotFoundException } from '@nestjs/common';
import { LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { AsyncLocalStorage } from 'async_hooks';
import { ClsService } from 'nestjs-cls';
import {
	IntegrationMapSyncEntityCommand,
	IntegrationMapSyncTimeLogCommand,
	IntegrationMapSyncTimeSlotCommand,
	IntegrationTenantSyncService,
	OrganizationCreateCommand,
	RequestContext
} from '@gauzy/core';
import { HubstaffApiClient } from './hubstaff-api.client';
import { HubstaffService, hubstaffSyncCounts } from './hubstaff.service';

/**
 * `syncTimeSlots` used `timeSlots.filter(async (slot) => …)`: the callback returns a promise, which is always
 * truthy, so the mappings were still running (unawaited, their rejections unhandled) when the time log was saved
 * with the slots.
 */
describe('HubstaffService.syncTimeSlots', () => {
	const slot = (id: number) => ({
		id,
		keyboard: id,
		mouse: id * 2,
		overall: id * 3,
		tracked: 600,
		time_slot: `2026-10-12T10:${id}0:00Z`
	});
	const synced = (id: number) => ({
		keyboard: id,
		mouse: id * 2,
		overall: id * 3,
		duration: 600,
		startedAt: `2026-10-12T10:${id}0:00Z`
	});

	const setup = (execute: jest.Mock) => {
		// Only the command bus is used by this method; the other collaborators are not reached
		const service = new HubstaffService(
			{} as never,
			{ execute } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never
		);
		return (slots: ReturnType<typeof slot>[]) =>
			service.syncTimeSlots('integration-1', 'org-1', { gauzyId: 'employee-1' } as never, slots as never);
	};

	let unhandled: unknown[];
	const onUnhandled = (reason: unknown) => unhandled.push(reason);

	beforeEach(() => {
		unhandled = [];
		process.on('unhandledRejection', onUnhandled);
	});

	afterEach(() => {
		process.off('unhandledRejection', onUnhandled);
	});

	it('maps every slot for the employee and returns them once every mapping is done', async () => {
		let finished = 0;
		const execute = jest.fn(
			() => new Promise((resolve) => setTimeout(() => resolve({ id: `map-${++finished}` }), 5))
		);

		const result = await setup(execute)([slot(1), slot(2)]);

		expect(finished).toBe(2);
		expect(execute).toHaveBeenCalledTimes(2);
		const [[command]] = execute.mock.calls as unknown as [[IntegrationMapSyncTimeSlotCommand]];
		expect(command).toBeInstanceOf(IntegrationMapSyncTimeSlotCommand);
		expect(command.input).toMatchObject({
			entity: { id: 1, employeeId: 'employee-1' },
			sourceId: '1',
			integrationId: 'integration-1',
			organizationId: 'org-1'
		});
		expect(result).toEqual([synced(1), synced(2)]);
	});

	it("logs a failed mapping, still submits every slot's activity, and leaves no unhandled rejection", async () => {
		const execute = jest
			.fn()
			.mockResolvedValueOnce({ id: 'map-1' })
			.mockRejectedValueOnce(new Error('mapping failed'))
			.mockResolvedValueOnce({ id: 'map-3' });
		const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

		const result = await setup(execute)([slot(1), slot(2), slot(3)]);
		// Give a stray rejection the chance to surface
		await new Promise((resolve) => setImmediate(resolve));

		// The mapping only records the Hubstaff slot id; the activity travels in the time log. Dropping slot 2
		// would leave a blank slot in its place, and the imported time log would never be completed later.
		expect(result).toEqual([synced(1), synced(2), synced(3)]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0][0]).toContain('2');
		expect(unhandled).toEqual([]);
		error.mockRestore();
	});
});

/**
 * `autoSync` is Hubstaff's one synchronisation entry point, and it ended without recording anything: the connection's
 * `lastSyncedAt` was never stamped and no `integration_tenant.synced` fact was appended, so
 * `Subscription.integrationSyncCompleted` had nothing to follow. A finished run now ends through
 * `IntegrationTenantSyncService.recordSyncCompleted`, with the counts of what it handled; a run that fails does not.
 */
describe('HubstaffService.autoSync — the end of a run is recorded (integrationSyncCompleted)', () => {
	const setup = (entitySettings: Array<Record<string, unknown>>) => {
		const recordSyncCompleted = jest.fn(async () => undefined);
		const service = new HubstaffService(
			{} as never,
			{} as never,
			{ findOneByIdString: jest.fn(async () => ({ entitySettings })) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ recordSyncCompleted } as never,
			{} as never,
			{} as never,
			{} as never
		);
		return { service, recordSyncCompleted };
	};
	const run = { integrationId: 'integration-1', gauzyId: 'org-1', sourceId: 'hs-org', token: 'token', dateRange: {} as never };

	it('records a finished run once, for the organization it synchronised into, with what it handled', async () => {
		const { service, recordSyncCompleted } = setup([{ entity: 'Client', tiedEntities: [] }]);
		jest.spyOn(service as any, '_handleClients').mockResolvedValue([{ id: 'map-1' }, { id: 'map-2' }]);

		await service.autoSync(run);

		expect(recordSyncCompleted).toHaveBeenCalledTimes(1);
		expect(recordSyncCompleted).toHaveBeenCalledWith('integration-1', { organizationId: 'org-1', counts: { client: 2 } });
	});

	it('records nothing for a run that failed', async () => {
		const { service, recordSyncCompleted } = setup([{ entity: 'Client', tiedEntities: [] }]);
		jest.spyOn(service as any, '_handleClients').mockRejectedValue(new Error('Hubstaff is unavailable'));

		await expect(service.autoSync(run)).rejects.toThrow(/Hubstaff is unavailable/);

		expect(recordSyncCompleted).not.toHaveBeenCalled();
	});

	it('counts each kind flat, nested per project or not, and only counts', () => {
		expect(
			hubstaffSyncCounts([
				{ projectsMap: [{ id: 'p1' }, { id: 'p2' }], tasks: [[{ id: 't1' }], [{ id: 't2' }, { id: 't3' }]], activities: undefined },
				{ clients: [{ id: 'c1' }] },
				undefined
			])
		).toEqual({ project: 2, task: 3, client: 1 });
	});
});

/**
 * Recording the run is its epilogue, never part of the import.
 *
 * Hubstaff stamped nothing before `integrationSyncCompleted`, so a recording that cannot be made must not turn an
 * import that ran into a failed one. The cases run the kernel's real `IntegrationTenantSyncService` over a connection
 * table double, with a request context of a real CLS store:
 *
 * - Hubstaff maps each of its organizations to ANY Gauzy organization (`gauzyId`), which need not be the connection's
 *   own; the recording finds the connection by its id within the tenant and announces it in the connection's own
 *   organization, so a run into another organization is recorded — and was refused with `NotFoundException` after
 *   the import had already run, while the recording narrowed its lookup by the run's organization;
 * - a run with no tenant in its context cannot be recorded (the recording stays fail-closed), and still answers;
 * - a recording that fails outright is logged and the run still answers.
 */
describe('HubstaffService.autoSync — recording the run never fails the import (integrationSyncCompleted)', () => {
	const originalClsService = RequestContext['clsService'];
	const TENANT = 'tenant-1';
	const CONNECTION = 'integration-1';

	beforeAll(() => RequestContext.setClsService(new ClsService(new AsyncLocalStorage())));
	afterAll(() => {
		RequestContext['clsService'] = originalClsService;
	});

	/** The connection table and outbox the real recording service writes, with the connection in its own organization. */
	const store = () => {
		const rows = [{ id: CONNECTION, name: 'HUBSTAFF', tenantId: TENANT, organizationId: 'org-of-the-connection', lastSyncedAt: null }];
		const facts: Array<Record<string, any>> = [];
		const matches = (row: Record<string, any>, where: Record<string, any>) =>
			Object.entries(where).every(([field, value]) => value === undefined || String(row[field]) === String(value));
		const manager = {
			findOne: async (_entity: unknown, { where }: { where: Record<string, any> }) => rows.find((row) => matches(row, where)) ?? null,
			update: async (_entity: unknown, where: Record<string, any>, patch: Record<string, any>) => {
				rows.filter((row) => matches(row, where)).forEach((row) => Object.assign(row, patch));
			}
		};
		const recording = new IntegrationTenantSyncService(
			{ manager: { transaction: async (work: (m: unknown) => Promise<unknown>) => await work(manager) } } as never,
			{} as never,
			{ append: async (_manager: unknown, fact: Record<string, any>) => facts.push(fact) } as never,
			{} as never
		);
		return { rows, facts, recording };
	};

	const serviceWith = (recording: unknown) => {
		const service = new HubstaffService(
			{} as never,
			{} as never,
			{ findOneByIdString: jest.fn(async () => ({ entitySettings: [{ entity: 'Client', tiedEntities: [] }] })) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			recording as never,
			{} as never,
			{} as never,
			{} as never
		);
		jest.spyOn(service as any, '_handleClients').mockResolvedValue([{ id: 'map-1' }]);
		return service;
	};
	const run = { integrationId: CONNECTION, gauzyId: 'org-the-run-synced-into', sourceId: 'hs-org', token: 'token', dateRange: {} as never };
	const asTenant = <T>(work: () => T): T =>
		RequestContext.runWithRequest({ user: { id: 'user-1', tenantId: TENANT } } as never, work);

	it('a Hubstaff run into an organization other than the connection’s still answers its results, and is recorded on the connection', async () => {
		const db = store();

		await expect(asTenant(() => serviceWith(db.recording).autoSync(run))).resolves.toEqual([{ clients: [{ id: 'map-1' }] }]);

		expect(db.rows[0].lastSyncedAt).toBeInstanceOf(Date);
		expect(db.facts).toEqual([
			expect.objectContaining({
				name: 'integration_tenant.synced',
				aggregateId: CONNECTION,
				tenantId: TENANT,
				organizationId: 'org-of-the-connection',
				data: expect.objectContaining({ counts: { client: 1 } })
			})
		]);
	});

	it('a run with no tenant in its context still answers its results, and records nothing', async () => {
		const db = store();

		await expect(serviceWith(db.recording).autoSync(run)).resolves.toEqual([{ clients: [{ id: 'map-1' }] }]);

		expect(db.rows[0].lastSyncedAt).toBeNull();
		expect(db.facts).toEqual([]);
	});

	it('a recording that fails is logged, and the run still answers its results', async () => {
		const recordSyncCompleted = jest.fn(async () => {
			throw new Error('the outbox is unavailable');
		});
		const warn = jest.spyOn(require('@nestjs/common').Logger.prototype, 'warn').mockImplementation(() => undefined);

		await expect(serviceWith({ recordSyncCompleted }).autoSync(run)).resolves.toEqual([{ clients: [{ id: 'map-1' }] }]);

		expect(recordSyncCompleted).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(CONNECTION));
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('the outbox is unavailable'));
		warn.mockRestore();
	});
});

/**
 * Tracked time is read for the whole Hubstaff organization in windows of at most seven days, and each person's slots
 * become that person's own time logs, in the project they were tracked on.
 */
describe('HubstaffService — a Hubstaff list is read whole or not at all', () => {
	const setup = () => {
		const service = new HubstaffService(
			...(Array.from({ length: 13 }, () => ({})) as ConstructorParameters<typeof HubstaffService>)
		);
		(service as any)._api = HubstaffApiClient.withClock({} as never, async () => undefined, () => 0);
		let next = 0;
		// Every page points at another one: the list never ends
		jest.spyOn(service, 'fetchIntegration').mockImplementation(async () => {
			next++;
			return { activities: [{ id: next }], pagination: { next_page_start_id: next } };
		});
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		return service;
	};

	afterEach(() => jest.restoreAllMocks());

	it.each(['readAll', 'eachPage'])('fails a %s of a list longer than its bound', async (reader) => {
		const service = setup() as any;
		const processed: unknown[] = [];

		const read =
			reader === 'readAll'
				? service.readAll('organizations/7/activities?time_slot[start]=2026-11-01', 'activities', 'token')
				: service.eachPage('organizations/7/activities', 'activities', 'token', async (items: unknown[]) =>
						processed.push(...items)
					);

		await expect(read).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY });
	});

	it.each([
		['_handleProjects', (service: any) => service._handleProjects('7', 'integration-1', 'org-1', 'token')],
		['_handleClients', (service: any) => service._handleClients('7', 'integration-1', 'org-1', 'token')]
	])('keeps the 422 of a list too long through %s, which wraps its other failures', async (_, handle) => {
		const service = setup() as any;

		await expect(handle(service)).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY });
	});
});

describe('HubstaffService — tracked time is imported per person, in windows of seven days', () => {
	const slot = (id: number, user: number, project: number, startsAt: string) => ({
		id,
		user_id: user,
		project_id: project,
		task_id: 500,
		date: startsAt.slice(0, 10),
		starts_at: startsAt,
		tracked: 600,
		client: 'windows'
	});
	const setup = (pages: Record<string, unknown[]>) => {
		const service = new HubstaffService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never
		);
		const reads: string[] = [];
		jest.spyOn(service as any, 'readAll').mockImplementation(async (url: string) => {
			reads.push(url);
			return pages[url.match(/time_slot\[start\]=([\d-]+)/)[1]] ?? [];
		});
		const syncTimeLogs = jest.spyOn(service, 'syncTimeLogs').mockImplementation(async (sessions: any[]) => sessions);
		return { service, reads, syncTimeLogs };
	};
	const projectsMap = [
		{ sourceId: '100', gauzyId: 'project-a' },
		{ sourceId: '200', gauzyId: 'project-b' }
	] as never;

	it('reads the organization’s activities in windows of seven days', async () => {
		const { service, reads } = setup({});

		await (service as any)._handleActivities(projectsMap, 'integration-1', 'token', 'org-1', { start: '2026-11-01', end: '2026-11-16' }, 'hs-org');

		expect(reads).toEqual([
			'organizations/hs-org/activities?time_slot[start]=2026-11-01&time_slot[stop]=2026-11-08',
			'organizations/hs-org/activities?time_slot[start]=2026-11-08&time_slot[stop]=2026-11-15',
			'organizations/hs-org/activities?time_slot[start]=2026-11-15&time_slot[stop]=2026-11-16'
		]);
	});

	it('gives two people who tracked the same hour a time log each, in the project they tracked on, and leaves out projects not synced', async () => {
		const { service, syncTimeLogs } = setup({
			'2026-11-01': [
				slot(1, 7, 100, '2026-11-02T09:00:00Z'),
				slot(2, 8, 100, '2026-11-02T09:00:00Z'),
				slot(3, 7, 200, '2026-11-03T09:00:00Z'),
				slot(4, 9, 999, '2026-11-03T09:00:00Z')
			]
		});

		await (service as any)._handleActivities(projectsMap, 'integration-1', 'token', 'org-1', { start: '2026-11-01', end: '2026-11-08' }, 'hs-org');

		const calls = syncTimeLogs.mock.calls.map(([sessions, , , , projectId]) => [projectId, (sessions as any[]).map(({ user_id, id }) => [user_id, id])]);
		expect(calls).toEqual([
			['project-a', [[7, '1'], [8, '2']]],
			['project-b', [[7, '3']]]
		]);
	});

	it('describes each person’s time on its own', () => {
		const { service } = setup({});

		const logs = service.getLogsActivityFromSlots([
			slot(1, 7, 100, '2026-11-02T09:00:00Z'),
			slot(2, 8, 100, '2026-11-02T09:00:00Z')
		] as never);

		expect(logs.map(({ id, user_id }) => [id, user_id])).toEqual([
			['1', 7],
			['2', 8]
		]);
		expect(service.formatLogsFromSlots([slot(1, 7, 100, '2026-11-02T09:00:00Z'), slot(2, 8, 100, '2026-11-02T09:00:00Z')] as never)).toHaveLength(2);
	});

	it('completes a session that runs past a window’s end with the next window’s slots, once', async () => {
		const { service, syncTimeLogs } = setup({
			'2026-11-01': [slot(1, 7, 100, '2026-11-07T23:50:00Z')],
			'2026-11-08': [slot(1, 7, 100, '2026-11-07T23:50:00Z'), slot(2, 7, 100, '2026-11-08T00:00:00Z')]
		});

		await (service as any)._handleActivities(projectsMap, 'integration-1', 'token', 'org-1', { start: '2026-11-01', end: '2026-11-15' }, 'hs-org');

		expect(syncTimeLogs).toHaveBeenCalledTimes(1);
		const [[sessions]] = syncTimeLogs.mock.calls as any;
		expect(sessions).toHaveLength(1);
		expect(sessions[0].timeSlots.map(({ id }) => id)).toEqual([1, 2]);
	});
});

/**
 * Time imported before sessions were kept per person and task stored a person's touching tasks as one log, under
 * another slot's id. Importing the same hours again must not add a second log over them.
 */
describe('HubstaffService.syncTimeLogs — time an earlier import covers is not imported again', () => {
	const session = {
		id: '501',
		user_id: 7,
		task_id: 900,
		logType: 'TRACKED',
		startedAt: new Date('2026-11-02T09:00:00Z'),
		stoppedAt: new Date('2026-11-02T09:10:00Z'),
		timeSlots: [{ id: 501 }]
	};
	const setup = ({
		ownMap = null as object | null,
		overlapping = [] as Array<{ id: string; timeSlots?: Array<{ id: string }> }>,
		importedIds = [] as string[],
		slotsMapped = true
	} = {}) => {
		const execute = jest.fn(async (command: any) => ({ id: 'map-new', command }));
		const integrationMaps = {
			findOneByOptions: jest.fn(async () => {
				if (ownMap) {
					return ownMap;
				}
				throw new NotFoundException();
			}),
			// The session's slots, mapped by an earlier import or not, and the time logs this connection imported
			find: jest.fn(async ({ where }: any) =>
				where.entity === 'TimeSlot'
					? slotsMapped
						? [{ gauzyId: 'slot-1', sourceId: '501' }]
						: []
					: importedIds.map((gauzyId) => ({ gauzyId }))
			),
			findOneOrFailByOptions: jest.fn(async () => ({ success: false }))
		};
		const timeLogs = { typeOrmTimeLogRepository: { find: jest.fn(async () => overlapping) } };
		const service = new HubstaffService(
			{} as never,
			{ execute } as never,
			{} as never,
			{} as never,
			integrationMaps as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			timeLogs as never
		);
		jest.spyOn(service as any, '_getEmployeeByHubstaffUserId').mockResolvedValue({ gauzyId: 'employee-7' });
		const slots = jest.spyOn(service, 'syncTimeSlots').mockResolvedValue([]);
		return { service, execute, slots, timeLogs };
	};
	const run = (service: HubstaffService) => service.syncTimeLogs([session], 'token', 'integration-1', 'org-1', 'project-a');

	it('maps the session to the log this connection imported earlier over its time, and creates nothing', async () => {
		const { service, execute, slots } = setup({
			overlapping: [{ id: 'log-combined', timeSlots: [{ id: 'slot-1' }] }],
			importedIds: ['log-combined']
		});

		await run(service);

		expect(execute).toHaveBeenCalledTimes(1);
		const [[command]] = execute.mock.calls as any;
		expect(command).toBeInstanceOf(IntegrationMapSyncEntityCommand);
		expect(command.input).toEqual(expect.objectContaining({ gauzyId: 'log-combined', sourceId: '501', entity: 'TimeLog' }));
		expect(slots).not.toHaveBeenCalled();
	});

	it('imports a session whose slots were mapped, over an imported log of other work not holding them', async () => {
		// A retry: the session's slots were mapped in an earlier attempt; another task's log was stored over its time
		const { service, execute } = setup({
			overlapping: [{ id: 'log-other-task', timeSlots: [{ id: 'slot-9' }] }],
			importedIds: ['log-other-task']
		});

		await run(service);

		const [[command]] = execute.mock.calls as any;
		expect(command).toBeInstanceOf(IntegrationMapSyncTimeLogCommand);
	});

	it('imports the session when the time over it was not imported by this connection', async () => {
		const { service, execute } = setup({ overlapping: [{ id: 'log-by-hand' }], importedIds: [] });

		await run(service);

		const [[command]] = execute.mock.calls as any;
		expect(command).toBeInstanceOf(IntegrationMapSyncTimeLogCommand);
		expect(command.input.entity).toEqual(expect.objectContaining({ employeeId: 'employee-7', projectId: 'project-a' }));
	});

	it('leaves a session mapped already to its own log, as before', async () => {
		const { service, execute, timeLogs } = setup({ ownMap: { id: 'map-own', gauzyId: 'log-own' } });

		await run(service);

		expect(timeLogs.typeOrmTimeLogRepository.find).not.toHaveBeenCalled();
		const [[command]] = execute.mock.calls as any;
		expect(command).toBeInstanceOf(IntegrationMapSyncTimeLogCommand);
	});

	it('reads only this person’s Hubstaff time over all of the session', async () => {
		const { service, timeLogs } = setup();

		await run(service);

		const [[query]] = timeLogs.typeOrmTimeLogRepository.find.mock.calls as any;
		expect(query.where).toEqual(
			expect.objectContaining({
				employeeId: 'employee-7',
				organizationId: 'org-1',
				source: 'HUBSTAFF',
				// A log over part of the session does not hold it: the time it does not hold would be lost
				startedAt: LessThanOrEqual(session.startedAt),
				stoppedAt: MoreThanOrEqual(session.stoppedAt)
			})
		);
	});

	it('imports a session whose slots no earlier import mapped, over a log of other work', async () => {
		// Another task the person switched to within the slot, imported in this run
		const { service, execute, timeLogs } = setup({
			overlapping: [{ id: 'log-other-task' }],
			importedIds: ['log-other-task'],
			slotsMapped: false
		});

		await run(service);

		expect(timeLogs.typeOrmTimeLogRepository.find).not.toHaveBeenCalled();
		const [[command]] = execute.mock.calls as any;
		expect(command).toBeInstanceOf(IntegrationMapSyncTimeLogCommand);
	});
});

/**
 * Records a run creates: one at a time per kind, never two for one Hubstaff record, a failed lookup creating nothing,
 * no invented due date, budgets stored whole, and an organization that keeps its first mapping and its own settings.
 */
describe('HubstaffService — records are created once, one at a time', () => {
	const build = ({
		execute = jest.fn(async (command: any) => ({ id: `map-${command?.input?.sourceId ?? command?.input?.name}` })),
		integrationMaps = {} as Record<string, jest.Mock>,
		organizations = {} as Record<string, jest.Mock>,
		users = {} as Record<string, jest.Mock>
	} = {}) => {
		const service = new HubstaffService(
			{} as never,
			{ execute } as never,
			{} as never,
			{} as never,
			integrationMaps as never,
			{} as never,
			organizations as never,
			users as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never
		);
		return { service, execute };
	};
	/** A command bus that records how many commands run at once. */
	const countingBus = () => {
		let running = 0;
		const bus = {
			most: 0,
			execute: jest.fn(async (command: any) => {
				running++;
				bus.most = Math.max(bus.most, running);
				await new Promise((resolve) => setTimeout(resolve, 1));
				running--;
				return { id: `map-${command?.input?.sourceId}`, ...command?.input };
			})
		};
		return bus;
	};

	it('creates the tasks of a page one at a time, so each takes its own number', async () => {
		const bus = countingBus();
		const { service } = build({ execute: bus.execute });
		const tasks = Array.from({ length: 50 }, (_, index) => ({ id: index + 1, summary: `Task ${index + 1}`, status: 'active' }));

		const maps = await service.syncTasks({ integrationId: 'integration-1', projectId: 'project-a', tasks, organizationId: 'org-1' });

		expect(maps).toHaveLength(50);
		expect(bus.most).toBe(1);
	});

	it('gives a task without a due date none, and keeps the one Hubstaff gives', async () => {
		const bus = countingBus();
		const { service } = build({ execute: bus.execute });

		await service.syncTasks({
			integrationId: 'integration-1',
			projectId: 'project-a',
			tasks: [
				{ id: 1, summary: 'No date', status: 'active' },
				{ id: 2, summary: 'Dated', status: 'active', due_at: '2026-12-31T00:00:00Z' }
			],
			organizationId: 'org-1'
		});

		const [first, second] = bus.execute.mock.calls.map(([command]) => command.input.entity);
		expect(first).not.toHaveProperty('dueDate');
		expect(second.dueDate).toBe('2026-12-31T00:00:00Z');
	});

	it('stores a fractional project budget rounded to the nearest whole unit', async () => {
		const bus = countingBus();
		const { service } = build({ execute: bus.execute });
		jest.spyOn(service, 'fetchIntegration').mockImplementation(async (url: string) => ({
			project: { name: url, budget: { type: 'cost', cost: 1234.56, start_date: '2026-12-01' } }
		}));

		await service.syncProjects({ integrationId: 'integration-1', organizationId: 'org-1', projects: [{ sourceId: '100' }, { sourceId: '200' }], token: 'token' });

		const entities = bus.execute.mock.calls.map(([command]) => command.input.entity);
		expect(entities.map(({ budgetType, budget }) => [budgetType, budget])).toEqual([
			['cost', 1235],
			['cost', 1235]
		]);
		expect(bus.most).toBe(1);
	});

	it('creates a client listed twice in one run once, and a client whose lookup failed not at all', async () => {
		const known = new Set<string>();
		const findOneByOptions = jest.fn(async ({ where }: any) => {
			if (where.sourceId === 'c-broken') {
				throw new Error('Connection terminated');
			}
			if (known.has(where.sourceId)) {
				return { id: `map-${where.sourceId}` };
			}
			throw new NotFoundException();
		});
		const execute = jest.fn(async (command: any) => {
			if (command.input?.sourceId) {
				known.add(command.input.sourceId);
				return { id: `map-${command.input.sourceId}` };
			}
			return { id: 'contact-1' };
		});
		const { service } = build({ execute, integrationMaps: { findOneByOptions } });
		const client = { id: 'c-1', name: 'North', emails: ['north@example.com'], phone: '1' };

		await expect(service.syncClients({ integrationId: 'integration-1', organizationId: 'org-1', clients: [client, client] })).resolves.toEqual([
			{ id: 'map-c-1' },
			{ id: 'map-c-1' }
		]);
		expect(execute).toHaveBeenCalledTimes(2); // one contact, one map

		execute.mockClear();
		await expect(
			service.syncClients({ integrationId: 'integration-1', organizationId: 'org-1', clients: [{ ...client, id: 'c-broken' }] })
		).rejects.toBeDefined();
		expect(execute).not.toHaveBeenCalled();
	});

	it('looks a person up once when parts of a run meet them at once, and creates nothing when the lookup fails', async () => {
		const findOneByOptions = jest.fn(async () => {
			throw new NotFoundException();
		});
		const { service } = build({ integrationMaps: { findOneByOptions } });
		const handle = jest.spyOn(service as any, '_handleEmployee').mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			return { id: 'map-employee', gauzyId: 'employee-1' };
		});

		const lookups = await Promise.all(
			[1, 2, 3].map(() => (service as any)._getEmployeeByHubstaffUserId('77', 'token', 'integration-1', 'org-1'))
		);

		expect(lookups.map(({ gauzyId }) => gauzyId)).toEqual(['employee-1', 'employee-1', 'employee-1']);
		expect(handle).toHaveBeenCalledTimes(1);

		handle.mockClear();
		findOneByOptions.mockRejectedValueOnce(new Error('Connection terminated'));
		await expect((service as any)._getEmployeeByHubstaffUserId('78', 'token', 'integration-1', 'org-1')).rejects.toThrow(
			'Connection terminated'
		);
		expect(handle).not.toHaveBeenCalled();
	});

	it('keeps a Hubstaff organization on the organization it was first mapped to, and changes none of its settings', async () => {
		const findOneByOptions = jest.fn(async () => ({ id: 'map-org', gauzyId: 'org-first', organizationId: 'org-first' }));
		const { service, execute } = build({
			integrationMaps: { findOneByOptions },
			organizations: { findOneByOptions: jest.fn(async () => ({ id: 'org-first', isActive: true })) }
		});
		jest.spyOn(service, 'fetchIntegration').mockResolvedValue({ organization: { name: 'Renamed in Hubstaff', status: 'active' } });

		const maps = await service.syncOrganizations({
			integrationId: 'integration-1',
			organizationId: 'org-selected-now',
			organizations: [{ sourceId: 'hs-org' }],
			token: 'token'
		});

		expect(maps).toEqual([{ id: 'map-org', gauzyId: 'org-first', organizationId: 'org-first' }]);
		const [[lookup]] = findOneByOptions.mock.calls as any;
		expect(lookup.where).toEqual(
			expect.objectContaining({ entity: 'Organization', sourceId: 'hs-org', integrationId: 'integration-1' })
		);
		expect(lookup.where).not.toHaveProperty('organizationId');
		expect(execute).not.toHaveBeenCalled();
	});

	it('refuses, creating nothing, a caller whose boundary hides the organization first mapped to', async () => {
		// Found outside the caller's boundary, hidden inside it
		const findOneByOptions = jest
			.fn()
			.mockResolvedValueOnce({ id: 'map-org' })
			.mockRejectedValueOnce(new NotFoundException());
		const { service, execute } = build({ integrationMaps: { findOneByOptions } });
		jest.spyOn(service, 'fetchIntegration').mockResolvedValue({ organization: { name: 'Acme', status: 'active' } });

		await expect(
			service.syncOrganizations({
				integrationId: 'integration-1',
				organizationId: 'org-b',
				organizations: [{ sourceId: 'hs-org' }],
				token: 'token'
			})
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(findOneByOptions).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				select: { id: true },
				order: { createdAt: 'ASC' },
				where: expect.objectContaining({ sourceId: 'hs-org' })
			})
		);
		expect(findOneByOptions).toHaveBeenLastCalledWith({ where: expect.objectContaining({ id: 'map-org' }) });
		expect(execute).not.toHaveBeenCalled();
	});

	it('refuses a caller whose boundary shows only a later map of the organization, made from theirs', async () => {
		// The first map belongs to another organization; a later duplicate, made from the caller's, is all they see
		const findOneByOptions = jest.fn(async ({ where, select }: any) => {
			if (select) {
				return { id: 'map-first' };
			}
			if (where.id === 'map-first') {
				throw new NotFoundException();
			}
			return { id: 'map-later', gauzyId: 'org-b', organizationId: 'org-b' };
		});
		const { service, execute } = build({
			integrationMaps: { findOneByOptions },
			organizations: { findOneByOptions: jest.fn(async () => ({ id: 'org-b', isActive: true })) }
		});
		jest.spyOn(service, 'fetchIntegration').mockResolvedValue({ organization: { name: 'Acme', status: 'active' } });

		await expect(
			service.syncOrganizations({
				integrationId: 'integration-1',
				organizationId: 'org-b',
				organizations: [{ sourceId: 'hs-org' }],
				token: 'token'
			})
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(execute).not.toHaveBeenCalled();
	});

	it('lets only whether the organization is active follow Hubstaff on a re-sync', async () => {
		const { service, execute } = build({
			integrationMaps: { findOneByOptions: jest.fn(async () => ({ id: 'map-org', gauzyId: 'org-first', organizationId: 'org-first' })) },
			organizations: { findOneByOptions: jest.fn(async () => ({ id: 'org-first', isActive: true })) }
		});
		jest.spyOn(service, 'fetchIntegration').mockResolvedValue({ organization: { name: 'Renamed in Hubstaff', status: 'archived' } });

		await service.syncOrganizations({ integrationId: 'integration-1', organizationId: 'org-selected-now', organizations: [{ sourceId: 'hs-org' }], token: 'token' });

		expect(execute).toHaveBeenCalledTimes(1);
		const [[command]] = execute.mock.calls as any;
		expect(command.id).toBe('org-first');
		expect(command.input).toEqual({ isActive: false });
	});

	it('creates a new organization from Hubstaff’s name and the default currency, as before', async () => {
		const { service, execute } = build({
			integrationMaps: {
				findOneByOptions: jest.fn(async () => {
					throw new NotFoundException();
				})
			}
		});
		jest.spyOn(service, 'fetchIntegration').mockResolvedValue({ organization: { name: 'North', status: 'active' } });

		await service.syncOrganizations({ integrationId: 'integration-1', organizationId: 'org-1', organizations: [{ sourceId: 'hs-org' }], token: 'token' });

		expect(execute).toHaveBeenCalledTimes(1);
		const [[command]] = execute.mock.calls as any;
		expect(command.input).toEqual(
			expect.objectContaining({ sourceId: 'hs-org', organizationId: 'org-1', entity: expect.objectContaining({ name: 'North', isActive: true }) })
		);
	});

	it('maps an organization deleted here again on its first map, by that map', async () => {
		const execute = jest.fn(async (command: any) =>
			command instanceof OrganizationCreateCommand ? { id: 'org-made-again' } : { id: 'map-org' }
		);
		const { service } = build({
			execute,
			integrationMaps: { findOneByOptions: jest.fn(async () => ({ id: 'map-org', gauzyId: 'org-gone', organizationId: 'org-first' })) },
			organizations: {
				findOneByOptions: jest.fn(async () => {
					throw new NotFoundException();
				})
			}
		});
		jest.spyOn(service, 'fetchIntegration').mockResolvedValue({ organization: { name: 'North', status: 'active' } });

		await service.syncOrganizations({ integrationId: 'integration-1', organizationId: 'org-selected-now', organizations: [{ sourceId: 'hs-org' }], token: 'token' });

		// Made again, and the first map (by its id) points at it: a lookup without the id could take a later map
		const [[created], [map]] = execute.mock.calls as any;
		expect(created).toBeInstanceOf(OrganizationCreateCommand);
		expect(created.input).toEqual(expect.objectContaining({ name: 'North', isActive: true }));
		expect(map).toBeInstanceOf(IntegrationMapSyncEntityCommand);
		expect(map.input).toEqual(
			expect.objectContaining({
				id: 'map-org',
				gauzyId: 'org-made-again',
				sourceId: 'hs-org',
				organizationId: 'org-first'
			})
		);
		expect(execute).toHaveBeenCalledTimes(2);
	});
});
