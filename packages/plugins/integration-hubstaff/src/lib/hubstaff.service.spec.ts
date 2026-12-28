import { BadRequestException, ForbiddenException, HttpStatus, Logger, NotFoundException } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { ClsService } from 'nestjs-cls';
import { In } from 'typeorm';
import { ActorTypeEnum, ContactType, IHubstaffRunIssue, IntegrationEntity } from '@gauzy/contracts';
import {
	EmployeeCreateCommand,
	IntegrationMap,
	IntegrationMapSyncEntityCommand,
	IntegrationMapSyncTimeLogCommand,
	IntegrationMapSyncTimeSlotCommand,
	IntegrationTenantSyncService,
	OrganizationCreateCommand,
	RequestContext,
	TimeLogDeleteCommand,
	TimeLogUpdateCommand,
	Timesheet,
	TimesheetRecalculateCommand,
	TimeSlot
} from '@gauzy/core';
import { HubstaffApiClient } from './hubstaff-api.client';
import { HubstaffAuthorizationExpiredException, HubstaffListTooLongException } from './hubstaff-error';
import { HubstaffService, hubstaffSyncCounts, settledAll } from './hubstaff.service';
import { HubstaffClientIssue, HubstaffClientLinking } from './hubstaff-client-linking';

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

	it('answers the legacy route as always: an entry per entity setting, with the maps each import made', async () => {
		const { service } = setup([
			{ entity: 'Project', tiedEntities: [{ entity: 'Task', sync: true }] },
			{ entity: 'Client', tiedEntities: [] }
		]);
		jest.spyOn(service as any, '_handleProjects').mockResolvedValue([{ id: 'project-map' }]);
		jest.spyOn(service as any, '_handleTasks').mockResolvedValue([[{ id: 'task-map' }]]);
		jest.spyOn(service as any, '_handleClients').mockResolvedValue([{ id: 'client-map' }]);
		jest.spyOn(console, 'log').mockImplementation(() => undefined);

		const answer = (await service.autoSync(run)) as Array<Record<string, unknown>>;

		expect(answer).toHaveLength(2);
		expect(Object.keys(answer[0]).sort()).toEqual(['activities', 'projectsMap', 'screenshots', 'tasks']);
		expect(answer[0]).toEqual(
			expect.objectContaining({ projectsMap: [{ id: 'project-map' }], tasks: [[{ id: 'task-map' }]] })
		);
		expect(answer[1]).toEqual({ clients: [{ id: 'client-map' }] });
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
			...(Array.from({ length: 14 }, () => ({})) as ConstructorParameters<typeof HubstaffService>)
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
 * A session is stored in the Hubstaff time already stored for its person: the same hours are never stored twice, a
 * grown or bridging session grows the imported log through the platform's update and deletion (recorded as "Hubstaff
 * sync"), and approved or edited time is never changed.
 */
describe('HubstaffService.syncTimeLogs — sessions grow the time imported before them', () => {
	// A time of Monday 2 November 2026, or of another day when given in full
	const at = (time: string) => new Date(time.length > 5 ? `${time}:00Z` : `2026-11-02T${time}:00Z`);
	const IMPORTED = at('12:00');
	const session = (from: string, to: string, id = '501') => ({
		id,
		user_id: 7,
		task_id: 900,
		logType: 'TRACKED',
		startedAt: at(from),
		stoppedAt: at(to),
		timeSlots: [{ id: 9001 }, { id: 9002 }]
	});
	const row = (id: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
		id,
		startedAt: at(from),
		stoppedAt: at(to),
		projectId: 'project-a',
		taskId: 'task-900',
		updatedAt: IMPORTED,
		editedAt: null,
		timesheetId: `timesheet-${id}`,
		timesheet: { status: 'PENDING', isBilled: false },
		timeSlots: [{ id: `${id}-slot` }],
		...extra
	});
	/**
	 * `underLock`: what a log holds when a write reads it under its lock, by log id; `timesheet` there is its timesheet
	 * as read under the timesheet's lock. `afterGrowth`: what they hold once a growth went through. `grownAt`: the log's
	 * `updatedAt` as stored after the growth. `slotsAfter`: the session's slots stored once the import saved them (each
	 * for the session's Hubstaff slots in turn). `mergedSlots`: the slots
	 * the platform merged into another, each kept one starting at 09:20. `heldSlots`: slots another log holds, by
	 * slot. `failAfterGrowth`: the growth goes through, then fails. `weekTimesheets`: the person's timesheets, each
	 * read when its week is read (always, when it gives no dates). `goneSlots`: slots a cleanup deleted before the growth links them. `laterSlots`: slots
	 * another import links to a log once the growth went through, by log. `extraMaps`: more maps of time logs.
	 */
	const setup = ({
		rows = [] as ReturnType<typeof row>[],
		importedIds = [] as string[],
		ownMap = null as { id: string; gauzyId: string } | null,
		underLock = {} as Record<string, Record<string, unknown>>,
		afterGrowth = {} as Record<string, Record<string, unknown>>,
		grownAt = at('12:30'),
		slotsAfter = ['slot-a', 'slot-b'],
		mergedSlots = {} as Record<string, string>,
		heldSlots = {} as Record<string, string>,
		failAfterGrowth = false,
		weekTimesheets = [] as Array<Record<string, unknown>>,
		goneSlots = [] as string[],
		laterSlots = {} as Record<string, string[]>,
		extraMaps = [] as Array<Record<string, unknown>>
	} = {}) => {
		const commands: any[] = [];
		const repointed: Array<{ entity: unknown; where: any; values: unknown }> = [];
		const linked = new Map<string, string[]>();
		const lockedReads: Array<{ entity: unknown; where: unknown }> = [];
		// The timesheets whose start or stop lies in the weeks read
		const ofWeeks = (where: Array<Record<string, any>>) =>
			weekTimesheets.filter(
				(timesheet) =>
					!timesheet.startedAt ||
					where.some(({ startedAt, stoppedAt }) => {
						const [from, to] = (startedAt ?? stoppedAt).value as Date[];
						const time = ((startedAt ? timesheet.startedAt : timesheet.stoppedAt) as Date).getTime();
						return time >= from.getTime() && time <= to.getTime();
					})
			);
		const asLocked = (id: string) => {
			const stored = rows.find((r) => r.id === id) ?? row(id, '00:00', '00:00');
			const { timesheet, ...log } = { ...stored, ...underLock[id] };
			return { log, timesheet };
		};
		const manager = {
			getRepository: (entity: unknown) => ({
				findOne: async ({ where }: any) => {
					lockedReads.push({ entity, where });
					if (entity === Timesheet) {
						const owner = rows.find((r) => r.timesheetId === where.id);
						return owner ? asLocked(owner.id).timesheet : null;
					}
					return rows.some((r) => r.id === where.id) ? asLocked(where.id).log : null;
				},
				// The person's timesheets of a week, and the slots a growth links, read under their lock
				find: async ({ where }: any) => {
					lockedReads.push({ entity, where });
					if (entity === TimeSlot) {
						const live = (where.id.value as string[]).filter((id) => !goneSlots.includes(id));
						return live.map((id) => ({ id }));
					}
					return entity === Timesheet ? ofWeeks(where) : [];
				},
				update: async (where: unknown, values: unknown) => repointed.push({ entity, where, values })
			}),
			createQueryBuilder: () => ({
				relation: () => ({
					of: (logId: string) => ({
						loadMany: async () => (linked.get(logId) ?? []).map((id) => ({ id })),
						add: async (ids: string[]) => linked.set(logId, [...(linked.get(logId) ?? []), ...ids])
					})
				})
			})
		};
		const execute = jest.fn(async (command: any) => {
			commands.push(command);
			if (command instanceof TimeLogUpdateCommand && command.options.assertBeforeWrite) {
				await command.options.assertBeforeWrite(manager as never, asLocked(command.id as string).log as never);
				// The grown log holds its new range
				const grown = command.id as string;
				underLock[grown] = { ...underLock[grown], ...command.input };
				for (const [id, values] of Object.entries(afterGrowth)) {
					underLock[id] = { ...underLock[id], ...values };
				}
				for (const [id, ids] of Object.entries(laterSlots)) {
					linked.set(id, [...(linked.get(id) ?? []), ...ids]);
				}
				if (failAfterGrowth) {
					throw new Error('The timesheet totals could not be recalculated');
				}
			}
			if (command instanceof TimeLogDeleteCommand && command.options.assertBeforeWrite) {
				const locked = (command.ids as Array<{ id: string }>).map(({ id }) => asLocked(id).log);
				await command.options.assertBeforeWrite(manager as never, locked as never);
			}
			return { id: 'map-new', command };
		});
		const integrationMaps = {
			findOneByOptions: jest.fn(async () => {
				if (ownMap) {
					return ownMap;
				}
				throw new NotFoundException();
			}),
			find: jest.fn(async ({ where }: any) =>
				where.entity === 'TimeSlot'
					? slotsAfter.map((gauzyId, index) => ({
							gauzyId,
							sourceId: ['9001', '9002'][index]
					  }))
					: [
							...importedIds.map((gauzyId) => ({ id: `map-${gauzyId}`, gauzyId, createdAt: IMPORTED })),
							...extraMaps
					  ]
			),
			findOneOrFailByOptions: jest.fn(async () => ({ success: true, record: { gauzyId: 'task-900' } })),
			update: jest.fn(async () => undefined)
		};
		const dropped: Array<{ entity: unknown; where: any }> = [];
		// The cleanup's reads of the session's slots, in order
		const slotReads: any[] = [];
		const timeLogRepository = {
			target: 'TimeLog',
			find: jest.fn(async ({ where }: any) => (where.id ? rows.filter((r) => where.id.value.includes(r.id)) : rows)),
			findOne: jest.fn(async () => ({ id: 'grown', updatedAt: grownAt })),
			manager: {
				transaction: async (work: (manager: unknown) => Promise<void>) =>
					work({
						getRepository: (entity: unknown) => ({
							// The slots with the logs that hold them: those a growth linked, and those of other logs
							find: async (options: any) =>
								slotReads.push(options) &&
								(options.where.id.value as string[]).map((id) => ({
									id,
									employeeId: 'employee-7',
									organizationId: 'org-1',
									startedAt: at('09:20'),
									timeLogs: [
										...[...linked]
											.filter(([, ids]) => ids.includes(id))
											.map(([logId]) => ({ id: logId })),
										...(heldSlots[id] ? [{ id: heldSlots[id] }] : [])
									]
								})),
							delete: async (where: unknown) => dropped.push({ entity, where }),
							softDelete: async (where: unknown) => dropped.push({ entity, where })
						})
					}),
				// The person's timesheets a growth recalculates, and the platform's slots: one merged into another is
				// deleted, and the one kept starts at the start of its ten minutes
				getRepository: (entity: unknown) => ({
					find: async ({ where }: any) =>
						entity === Timesheet
							? ofWeeks(where)
							: (where.id.value as string[]).map((id) => ({
									id,
									deletedAt: mergedSlots[id] ? at('11:00') : null,
									employeeId: 'employee-7',
									organizationId: 'org-1',
									startedAt: mergedSlots[id] ? at('09:23') : at('09:20')
							  })),
					findOne: async ({ where }: any) => {
						const kept = [...new Set(Object.values(mergedSlots))];
						const startsWithin = (start: Date) => {
							const condition = where.startedAt;
							if (condition?.type !== 'raw') {
								return start.getTime() === new Date(condition).getTime();
							}
							const { mergedAfter, mergedUpTo } = condition.objectLiteralParameters;
							return start > new Date(mergedAfter) && start <= new Date(mergedUpTo);
						};
						return startsWithin(at('09:20')) && kept.length ? { id: kept[0] } : null;
					}
				})
			}
		};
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
			{ typeOrmTimeLogRepository: timeLogRepository } as never,
			{} as never
		);
		jest.spyOn(service as any, '_getEmployeeByHubstaffUserId').mockResolvedValue({ gauzyId: 'employee-7' });
		const slots = jest.spyOn(service, 'syncTimeSlots').mockResolvedValue([]);
		const errors = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
		jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
		const run = (from: string, to: string) =>
			service.syncTimeLogs([session(from, to)], 'token', 'integration-1', 'org-1', 'project-a');
		return {
			service,
			run,
			commands,
			slots,
			linked,
			lockedReads,
			errors,
			integrationMaps,
			timeLogRepository,
			dropped,
			slotReads,
			repointed
		};
	};
	const ofType = (commands: any[], type: Function) => commands.filter((command) => command instanceof type);
	/** The session's slots as `setup` stores them by default. */
	const SESSION_SLOTS = [{ id: 'slot-a' }, { id: 'slot-b' }];

	afterEach(() => jest.restoreAllMocks());

	it('creates a log of its own when no imported time is over or next to it', async () => {
		const { run, commands } = setup();

		await run('09:00', '10:00');

		expect(ofType(commands, IntegrationMapSyncTimeLogCommand)).toHaveLength(1);
		expect(ofType(commands, TimeLogUpdateCommand)).toHaveLength(0);
	});

	it('grows the imported log of a session that came back longer, as "Hubstaff sync", and maps the session to it', async () => {
		const { run, commands, linked } = setup({ rows: [row('log-1', '09:00', '09:30')], importedIds: ['log-1'] });

		await run('09:00', '10:00');

		const [update] = ofType(commands, TimeLogUpdateCommand);
		expect(update.id).toBe('log-1');
		expect(update.input).toEqual({ startedAt: at('09:00'), stoppedAt: at('10:00') });
		expect(update.history.actor).toEqual({ type: ActorTypeEnum.System, name: 'Hubstaff sync' });
		// No slot of its own: the platform saves nothing more after the checked write
		expect(update.manualTimeSlot).toBe(true);
		expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b']);
		const [map] = ofType(commands, IntegrationMapSyncEntityCommand);
		expect(map.input).toEqual(expect.objectContaining({ gauzyId: 'log-1', sourceId: '501', entity: 'TimeLog' }));
		expect(ofType(commands, IntegrationMapSyncTimeLogCommand)).toHaveLength(0);
	});

	it.each([
		['approved', { status: 'APPROVED', isBilled: false }],
		['billed', { status: 'PENDING', isBilled: true }]
	])('grows nothing back into a week whose timesheet is %s', async (_, timesheet) => {
		const person = { employeeId: 'employee-7', organizationId: 'org-1', tenantId: 'tenant-1' };
		// A log grown back into a week whose timesheet is closed (a week before, or the log's own)
		const { run, commands, linked, lockedReads } = setup({
			rows: [row('log-1', '09:00', '09:30', person)],
			importedIds: ['log-1'],
			weekTimesheets: [{ id: 'timesheet-before', ...timesheet }]
		});

		const result = await run('08:30', '09:30');

		const [update] = ofType(commands, TimeLogUpdateCommand);
		expect(update.input.startedAt).toEqual(at('08:30'));
		const [weekRead] = lockedReads.filter(({ where }) => Array.isArray(where));
		expect(weekRead.where).toEqual([
			expect.objectContaining({ ...person, startedAt: expect.anything() }),
			expect.objectContaining({ ...person, stoppedAt: expect.anything() })
		]);
		expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
		expect(linked.size).toBe(0);
		expect(result).toEqual([]);
	});

	it('grows a log back into a week whose timesheet is open', async () => {
		const person = { employeeId: 'employee-7', organizationId: 'org-1', tenantId: 'tenant-1' };
		const { run, commands } = setup({
			rows: [row('log-1', '09:00', '09:30', person)],
			importedIds: ['log-1'],
			weekTimesheets: [{ id: 'timesheet-before', status: 'PENDING', isBilled: false }]
		});

		await run('08:30', '09:30');

		expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(1);
	});

	describe('a log grown on into the next week', () => {
		const person = { employeeId: 'employee-7', organizationId: 'org-1', tenantId: 'tenant-1' };
		// The log ends on Saturday night, and the session goes on into Sunday, the first day of the next week
		const nextWeek = (status: string) => ({
			id: 'timesheet-next',
			startedAt: at('2026-11-08T00:00'),
			stoppedAt: at('2026-11-14T23:59'),
			status,
			isBilled: false
		});
		const grownOn = (status: string) =>
			setup({
				rows: [row('log-1', '2026-11-07T23:00', '2026-11-08T00:00', person)],
				importedIds: ['log-1'],
				weekTimesheets: [nextWeek(status)]
			});

		it("recalculates that week's timesheet, whose totals count the slots that start in it", async () => {
			const { run, commands } = grownOn('PENDING');

			await run('2026-11-08T00:00', '2026-11-08T00:30');

			expect(ofType(commands, TimeLogUpdateCommand)[0].input).toEqual({
				startedAt: at('2026-11-07T23:00'),
				stoppedAt: at('2026-11-08T00:30')
			});
			expect(ofType(commands, TimesheetRecalculateCommand).map(({ id }) => id)).toEqual(['timesheet-next']);
		});

		it('grows nothing when that week is approved', async () => {
			const { run, commands, linked } = grownOn('APPROVED');

			const result = await run('2026-11-08T00:00', '2026-11-08T00:30');

			expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
			expect(ofType(commands, TimesheetRecalculateCommand)).toHaveLength(0);
			expect(linked.size).toBe(0);
			expect(result).toEqual([]);
		});

		it("grows a log up to that week's first instant, though that week is approved: none of its time is in it", async () => {
			const { run, commands, linked } = setup({
				rows: [row('log-1', '2026-11-07T23:00', '2026-11-07T23:30', person)],
				importedIds: ['log-1'],
				weekTimesheets: [nextWeek('APPROVED')]
			});

			await run('2026-11-07T23:30', '2026-11-08T00:00');

			expect(ofType(commands, TimeLogUpdateCommand)[0].input).toEqual({
				startedAt: at('2026-11-07T23:00'),
				stoppedAt: at('2026-11-08T00:00')
			});
			expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b']);
			expect(ofType(commands, TimesheetRecalculateCommand)).toHaveLength(0);
		});
	});

	it("links the session's slots in the growth's own write, after its checks, so its recalculation counts them", async () => {
		const { run, lockedReads, linked } = setup({ rows: [row('log-1', '09:00', '09:30')], importedIds: ['log-1'] });

		await run('09:00', '10:00');

		// The timesheet, then the slots it links, are read in the write's transaction (under their lock where the
		// database locks rows)
		expect(lockedReads).toEqual([
			{ entity: Timesheet, where: { id: 'timesheet-log-1' } },
			{ entity: TimeSlot, where: { id: In(['slot-a', 'slot-b']) } }
		]);
		expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b']);
	});

	it('writes the map of a grown log as after the log, rounded up to the second, so it never reads as changed by a person', async () => {
		const grownAt = new Date('2099-01-01T10:00:00.250Z');
		const { run, integrationMaps } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			ownMap: { id: 'map-own', gauzyId: 'log-1' },
			grownAt
		});

		await run('09:00', '10:00');

		expect(integrationMaps.update).toHaveBeenCalledWith('map-own', {
			gauzyId: 'log-1',
			updatedAt: new Date('2099-01-01T10:00:01.000Z')
		});
	});

	it('writes a new map of a grown log as after the log as well', async () => {
		const { run, integrationMaps } = setup({ rows: [row('log-1', '09:00', '09:30')], importedIds: ['log-1'] });

		await run('09:00', '10:00');

		const [[id, values]] = integrationMaps.update.mock.calls as any;
		expect(id).toBe('map-new');
		expect(values.updatedAt.getTime()).toBeGreaterThanOrEqual(at('12:30').getTime());
		expect(values.updatedAt.getMilliseconds()).toBe(0);
	});

	it('changes nothing when the same window is imported again', async () => {
		const { run, commands, slots, integrationMaps } = setup({
			rows: [row('log-1', '09:00', '10:00')],
			importedIds: ['log-1'],
			ownMap: { id: 'map-own', gauzyId: 'log-1' }
		});

		await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
		expect(slots).not.toHaveBeenCalled();
		expect(integrationMaps.update).not.toHaveBeenCalled();
	});

	it('joins the logs a session bridges: the first grows over them and takes their slots, then the others are deleted (soft)', async () => {
		const { run, commands, linked, integrationMaps, lockedReads, repointed } = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2']
		});

		await run('09:20', '10:10');

		const [update] = ofType(commands, TimeLogUpdateCommand);
		const [map] = ofType(commands, IntegrationMapSyncEntityCommand);
		const [deletion] = ofType(commands, TimeLogDeleteCommand);
		expect(commands.indexOf(update)).toBeLessThan(commands.indexOf(map));
		expect(commands.indexOf(map)).toBeLessThan(commands.indexOf(deletion));
		expect(update.input).toEqual({ startedAt: at('09:00'), stoppedAt: at('10:30') });
		expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b', 'log-2-slot']);
		// The bridged log was checked under its lock in the growth's own transaction
		expect(lockedReads).toEqual(
			expect.arrayContaining([expect.objectContaining({ entity: 'TimeLog', where: expect.objectContaining({ id: 'log-2' }) })])
		);
		expect(deletion.ids.map(({ id }: { id: string }) => id)).toEqual(['log-2']);
		expect(deletion.forceDelete).toBe(false);
		expect(deletion.history).toEqual({
			actor: { type: ActorTypeEnum.System, name: 'Hubstaff sync' },
			reason: 'Joined into time log log-1'
		});
		expect(deletion.options.keepTimeSlots).toBe(true);
		// The maps of the deleted log point at the kept log in the deletion's own write
		expect(repointed).toEqual([
			{
				entity: IntegrationMap,
				where: expect.objectContaining({
					entity: 'TimeLog',
					integrationId: 'integration-1',
					organizationId: 'org-1'
				}),
				values: { gauzyId: 'log-1' }
			}
		]);
		expect(repointed[0].where.gauzyId.value).toEqual(['log-2']);
		expect(integrationMaps.update).not.toHaveBeenCalledWith('map-log-2', expect.anything());
	});

	it.each([
		['approved', { 'log-2': { timesheet: { status: 'APPROVED' } } }],
		['billed', { 'log-2': { timesheet: { status: 'PENDING', isBilled: true } } }],
		['changed by a person', { 'log-2': { editedAt: at('13:00') } }],
		['kept log changed by a person', { 'log-1': { updatedAt: at('13:00') } }],
		['kept log approved', { 'log-1': { timesheet: { status: 'APPROVED' } } }]
	])('grows nothing and deletes nothing when a joined log is %s by the time it is locked', async (_, underLock) => {
		const { run, commands, linked, integrationMaps, errors, repointed } = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2'],
			underLock
		});

		const result = await run('09:20', '10:10');

		// The growth was refused in its own transaction, so nothing of it was written
		expect(ofType(commands, TimeLogUpdateCommand)).toHaveLength(1);
		expect(ofType(commands, TimeLogDeleteCommand)).toHaveLength(0);
		expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
		expect(integrationMaps.update).not.toHaveBeenCalled();
		expect(repointed).toEqual([]);
		expect(linked.size).toBe(0);
		expect(errors).not.toHaveBeenCalled();
		expect(result).toEqual([]);
	});

	it('keeps the session in the grown log, and says so, when a log it grew over changes before it is deleted', async () => {
		const { run, commands, linked, errors, repointed } = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2'],
			afterGrowth: { 'log-2': { editedAt: at('13:00') } }
		});

		const result = await run('09:20', '10:10');

		expect(ofType(commands, TimeLogUpdateCommand)).toHaveLength(1);
		expect(ofType(commands, TimeLogDeleteCommand)).toHaveLength(1);
		expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b', 'log-2-slot']);
		expect(repointed).toEqual([]);
		expect(errors).toHaveBeenCalledWith(
			expect.stringContaining('time log log-1 grew over time logs log-2, which were not joined into it (edited)')
		);
		expect(result).toEqual([expect.objectContaining({ id: 'map-new' })]);
	});

	it("lists in a run's issues the logs a grown log could not join, and the sessions it left", async () => {
		const joining = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2'],
			afterGrowth: { 'log-2': { editedAt: at('13:00') } }
		});
		const leaving = setup({
			rows: [row('log-3', '09:00', '09:30', { timesheet: { status: 'APPROVED' } })],
			importedIds: ['log-3']
		});
		const issues: unknown[] = [];

		await joining.service.collectIssues((issue) => issues.push(issue), () => joining.run('09:20', '10:10'));
		await leaving.service.collectIssues((issue) => issues.push(issue), () => leaving.run('09:00', '10:00'));

		expect(issues).toEqual([
			expect.objectContaining({ sourceId: '501', reason: 'edited', recordIds: ['log-1', 'log-2'] }),
			expect.objectContaining({ sourceId: '501', reason: 'locked', recordIds: ['log-3'] })
		]);
	});

	it('deletes nothing when a log it grew over was grown past it since, its stamp reading the same', async () => {
		const { run, commands, errors, repointed } = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2'],
			afterGrowth: { 'log-2': { stoppedAt: at('11:00') } }
		});

		await run('09:20', '10:10');

		expect(ofType(commands, TimeLogDeleteCommand)).toHaveLength(1);
		expect(repointed).toEqual([]);
		expect(errors).toHaveBeenCalledWith(expect.stringContaining('which were not joined into it (edited)'));
	});

	it('links to the kept log a slot another import linked to a joined log after the growth', async () => {
		const { run, commands, linked, lockedReads } = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2'],
			laterSlots: { 'log-2': ['late-slot'] }
		});

		await run('09:20', '10:10');

		expect(ofType(commands, TimeLogDeleteCommand)).toHaveLength(1);
		expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b', 'log-2-slot', 'late-slot']);
		// Read under its lock in the deletion's write before it is linked
		expect(lockedReads).toContainEqual({ entity: TimeSlot, where: { id: In(['late-slot']) } });
	});

	it('deletes nothing, moving no map, when a person deleted a log the growth went over before the join', async () => {
		const { run, commands, timeLogRepository, errors, repointed } = setup({
			rows: [row('log-1', '09:00', '09:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2']
		});
		// Once the growth went through, the deleted log is read no more
		const read = timeLogRepository.find.getMockImplementation()!;
		timeLogRepository.find.mockImplementation(async (options: any) =>
			ofType(commands, TimeLogUpdateCommand).length && options.where.id ? [] : read(options)
		);

		await run('09:20', '10:10');

		expect(ofType(commands, TimeLogDeleteCommand)).toHaveLength(1);
		expect(repointed).toEqual([]);
		expect(errors).toHaveBeenCalledWith(expect.stringContaining('which were not joined into it (edited)'));
	});

	it('finishes a merge an earlier import left after the growth: the logs the kept log grew over are deleted', async () => {
		const { run, commands } = setup({
			rows: [row('log-1', '09:00', '10:30'), row('log-2', '10:00', '10:30')],
			importedIds: ['log-1', 'log-2'],
			ownMap: { id: 'map-own', gauzyId: 'log-1' }
		});

		await run('09:20', '10:10');

		const [update] = ofType(commands, TimeLogUpdateCommand);
		const [deletion] = ofType(commands, TimeLogDeleteCommand);
		expect(update.input).toEqual({ startedAt: at('09:00'), stoppedAt: at('10:30') });
		expect(deletion.ids.map(({ id }: { id: string }) => id)).toEqual(['log-2']);
	});

	it('takes back the slots no log holds of a session whose log may not grow, those left before too', async () => {
		const { run, dropped } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			underLock: { 'log-1': { editedAt: at('13:00') } },
			// slot-a was made by an earlier import, which could not take it back; slot-b another log holds
			slotsAfter: ['slot-a', 'slot-b', 'slot-c'],
			heldSlots: { 'slot-b': 'log-9' }
		});

		await run('09:00', '10:00');

		expect(dropped.map(({ entity }) => entity)).toEqual([IntegrationMap, TimeSlot]);
		expect(dropped[0].where).toEqual(expect.objectContaining({ entity: 'TimeSlot', integrationId: 'integration-1' }));
		expect(dropped[0].where.gauzyId.value).toEqual(['slot-a', 'slot-c']);
		expect(dropped[1].where.id.value).toEqual(['slot-a', 'slot-c']);
	});

	it('grows nothing over a log another import grew meanwhile, its stamp reading the same', async () => {
		const { run, commands, linked } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			// Grown to 10:30 in the second the earlier import's stamp was rounded up to
			underLock: { 'log-1': { stoppedAt: at('10:30') } }
		});

		const result = await run('09:00', '10:00');

		expect(ofType(commands, TimeLogUpdateCommand)).toHaveLength(1);
		expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
		expect(linked.size).toBe(0);
		expect(result).toEqual([]);
	});

	it('never takes back a slot the platform gave it from another log, when the growth is refused', async () => {
		const { run, dropped } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			underLock: { 'log-1': { editedAt: at('13:00') } },
			// The slot of the same person and start that the platform reused holds another log's time
			heldSlots: { 'slot-b': 'log-9' }
		});

		await run('09:00', '10:00');

		// Only the slot no log holds is taken back
		expect(dropped.map(({ where }) => where.gauzyId?.value ?? where.id.value)).toEqual([['slot-a'], ['slot-a']]);
	});

	it('keeps the slots a growth holds when the growth fails after it went through', async () => {
		const { run, dropped, linked } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			failAfterGrowth: true
		});

		// The step is tried again, and finds the session held by the grown log
		await expect(run('09:00', '10:00')).rejects.toBeDefined();

		expect(linked.get('log-1')).toEqual(['slot-a', 'slot-b']);
		expect(dropped).toEqual([]);
	});

	it('leaves a session whose slots could not all be saved, taking back those it made, so the next import tries again', async () => {
		const { run, commands, dropped, integrationMaps } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			slotsAfter: ['slot-a']
		});

		const result = await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
		expect(integrationMaps.update).not.toHaveBeenCalled();
		expect(result).toEqual([]);
		expect(dropped.map(({ entity }) => entity)).toEqual([IntegrationMap, TimeSlot]);
		expect(dropped[1].where.id.value).toEqual(['slot-a']);
	});

	it('leaves an approved log over the session as it is, and stores nothing of the session', async () => {
		const { run, commands, slots } = setup({
			rows: [row('log-1', '09:00', '09:30', { timesheet: { status: 'APPROVED' } })],
			importedIds: ['log-1']
		});

		const result = await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
		expect(slots).not.toHaveBeenCalled();
		expect(result).toEqual([]);
	});

	it('takes back the slots no log holds of a session left for a log a person changed', async () => {
		// Slots an earlier import made for the session, left when its cleanup failed
		const { run, commands, dropped } = setup({
			rows: [row('log-1', '09:00', '09:30', { updatedAt: at('13:00') })],
			importedIds: ['log-1']
		});

		await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
		const [slots] = dropped.filter(({ entity }) => entity === TimeSlot);
		expect(slots.where.id.value).toEqual(['slot-a', 'slot-b']);
	});

	it('recalculates the timesheet of the week of the slots it took back, whose totals counted them', async () => {
		const { run, commands } = setup({
			rows: [row('log-1', '09:00', '09:30', { updatedAt: at('13:00') })],
			importedIds: ['log-1'],
			weekTimesheets: [
				{ id: 'timesheet-week', startedAt: at('2026-11-01T00:00'), stoppedAt: at('2026-11-07T23:59') },
				{ id: 'timesheet-next', startedAt: at('2026-11-08T00:00'), stoppedAt: at('2026-11-14T23:59') }
			]
		});

		await run('09:00', '10:00');

		expect(ofType(commands, TimesheetRecalculateCommand).map(({ id }) => id)).toEqual(['timesheet-week']);
	});

	it('reads the slots it takes back under their lock before it reads which logs hold them', async () => {
		const { run, slotReads } = setup({
			rows: [row('log-1', '09:00', '09:30', { updatedAt: at('13:00') })],
			importedIds: ['log-1']
		});

		await run('09:00', '10:00');

		expect(slotReads).toHaveLength(2);
		expect(slotReads[0]).toEqual(expect.objectContaining({ select: { id: true } }));
		expect(slotReads[0]).not.toHaveProperty('relations');
		expect(slotReads[1]).toEqual(expect.objectContaining({ relations: { timeLogs: true } }));
	});

	it('grows nothing over a slot a cleanup deleted meanwhile, and leaves the session to the next import', async () => {
		const { run, commands, linked, dropped } = setup({
			rows: [row('log-1', '09:00', '09:30')],
			importedIds: ['log-1'],
			goneSlots: ['slot-b']
		});

		const result = await run('09:00', '10:00');

		expect(ofType(commands, TimeLogUpdateCommand)).toHaveLength(1);
		expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
		expect(linked.size).toBe(0);
		expect(dropped.filter(({ entity }) => entity === TimeSlot)).toHaveLength(1);
		expect(result).toEqual([]);
	});

	it('leaves a log a person changed after its import as it is', async () => {
		const { run, commands } = setup({
			rows: [row('log-1', '09:00', '09:30', { updatedAt: at('13:00') })],
			importedIds: ['log-1']
		});

		await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
	});

	it('writes nothing more when the log was changed, deleted, approved or billed while the session was stored', async () => {
		for (const underLock of [
			{ 'log-1': { editedAt: at('13:00') } },
			// The platform reads the log under its lock with deleted ones
			{ 'log-1': { deletedAt: at('13:00') } },
			{ 'log-1': { timesheet: { status: 'APPROVED' } } },
			{ 'log-1': { timesheet: { status: 'PENDING', isBilled: true } } }
		]) {
			const { run, commands, linked } = setup({
				rows: [row('log-1', '09:00', '09:30')],
				importedIds: ['log-1'],
				underLock
			});

			const result = await run('09:00', '10:00');

			expect(ofType(commands, TimeLogUpdateCommand)).toHaveLength(1);
			expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
			expect(linked.size).toBe(0);
			expect(result).toEqual([]);
		}
	});

	it('maps a session to the combined log an earlier import stored for touching tasks, and creates nothing', async () => {
		const { run, commands, slots } = setup({
			// It holds the session's own slots, as the earlier import stored them
			rows: [row('combined', '09:00', '10:00', { taskId: 'task-other', timeSlots: SESSION_SLOTS })],
			importedIds: ['combined']
		});

		await run('09:20', '09:40');

		expect(commands).toHaveLength(1);
		expect(commands[0]).toBeInstanceOf(IntegrationMapSyncEntityCommand);
		expect(commands[0].input).toEqual(expect.objectContaining({ gauzyId: 'combined', sourceId: '501' }));
		expect(slots).not.toHaveBeenCalled();
	});

	it("writes the map of a session a log already holds as at the import's last write to that log", async () => {
		const { run, integrationMaps } = setup({
			rows: [row('combined', '09:00', '10:00', { taskId: 'task-other', timeSlots: SESSION_SLOTS })],
			importedIds: ['combined']
		});

		await run('09:20', '09:40');

		// Dated now, the map would hide a change a person made to the log since that write
		expect(integrationMaps.update).toHaveBeenCalledWith('map-new', { updatedAt: IMPORTED });
	});

	it('still reads a log as changed by a person after a map that wrote nothing to it', async () => {
		const { run, commands } = setup({
			// Imported at 12:00, changed by a person at 13:00, then held a session mapped at 14:00
			rows: [row('log-1', '09:00', '09:30', { updatedAt: at('13:00') })],
			importedIds: ['log-1'],
			extraMaps: [{ id: 'map-later', gauzyId: 'log-1', createdAt: at('14:00'), updatedAt: IMPORTED }]
		});

		await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
	});

	it('maps a session to the combined log holding the slot one of its slots was merged into', async () => {
		const { run, commands, slots } = setup({
			// The platform merged slot-b into another slot of the same ten minutes, which the combined log holds
			rows: [
				row('combined', '09:00', '10:00', {
					taskId: 'task-other',
					timeSlots: [{ id: 'slot-a' }, { id: 'slot-kept' }]
				})
			],
			importedIds: ['combined'],
			mergedSlots: { 'slot-b': 'slot-kept' }
		});

		await run('09:20', '09:40');

		expect(commands).toHaveLength(1);
		expect(commands[0]).toBeInstanceOf(IntegrationMapSyncEntityCommand);
		expect(commands[0].input).toEqual(expect.objectContaining({ gauzyId: 'combined', sourceId: '501' }));
		expect(slots).not.toHaveBeenCalled();
	});

	it('stores a session beside another task’s log over part of its time, so none of its time is lost', async () => {
		const { run, commands, slots } = setup({
			rows: [row('other-task', '09:00', '09:10', { taskId: 'task-other', timeSlots: SESSION_SLOTS })],
			importedIds: ['other-task']
		});

		await run('09:05', '09:15');

		const [created] = ofType(commands, IntegrationMapSyncTimeLogCommand);
		expect(created.input.entity).toEqual(
			expect.objectContaining({ taskId: 'task-900', startedAt: at('09:05'), stoppedAt: at('09:15') })
		);
		expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
		expect(slots).toHaveBeenCalledTimes(1);
	});

	it('stores a session beside another task’s log over all of its time that does not hold its slots', async () => {
		for (const slotsAfter of [[], ['slot-a', 'slot-b']]) {
			const { run, commands } = setup({
				rows: [row('other-task', '09:00', '10:00', { taskId: 'task-other' })],
				importedIds: ['other-task'],
				slotsAfter
			});

			await run('09:20', '09:40');

			expect(ofType(commands, IntegrationMapSyncTimeLogCommand)).toHaveLength(1);
			expect(ofType(commands, IntegrationMapSyncEntityCommand)).toHaveLength(0);
		}
	});

	it('leaves a session whose log a person deleted as they left it', async () => {
		const { run, commands } = setup({
			rows: [row('log-next', '10:00', '10:30')],
			importedIds: ['log-next'],
			ownMap: { id: 'map-own', gauzyId: 'log-deleted' }
		});

		const result = await run('09:00', '10:00');

		expect(commands).toHaveLength(0);
		expect(result).toEqual([{ id: 'map-own', gauzyId: 'log-deleted' }]);
	});

	it("reads only this person's Hubstaff time over or next to the session", async () => {
		const { run, timeLogRepository } = setup();

		await run('09:00', '10:00');

		const [[query]] = timeLogRepository.find.mock.calls as any;
		expect(query.where).toEqual(
			expect.objectContaining({ employeeId: 'employee-7', organizationId: 'org-1', source: 'HUBSTAFF' })
		);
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

		// Looked up in this connection only: another one of the organization keeps its own map
		expect(findOneByOptions).toHaveBeenCalledWith({
			where: expect.objectContaining({ sourceId: 'c-1', integrationId: 'integration-1', organizationId: 'org-1' })
		});

		execute.mockClear();
		await expect(
			service.syncClients({ integrationId: 'integration-1', organizationId: 'org-1', clients: [{ ...client, id: 'c-broken' }] })
		).rejects.toBeDefined();
		expect(execute).not.toHaveBeenCalled();
	});

	it('fails a run’s step for good once a project or task could not be stored with its map', async () => {
		const execute = jest.fn(async (_command: any): Promise<{ id: string }> => {
			throw new Error('Connection terminated');
		});
		const { service } = build({ execute });
		jest.spyOn(service, 'fetchIntegration').mockImplementation(async (url: string) => ({
			project: { name: url }
		}));
		const inRun = <T>(work: () => Promise<T>) =>
			service.collectIssues(() => undefined, work).catch((error: unknown) => error);
		const projects = () =>
			service.syncProjects({
				integrationId: 'integration-1',
				organizationId: 'org-1',
				projects: [{ sourceId: '100' }],
				token: 'token'
			});
		const tasks = () =>
			service.syncTasks({
				integrationId: 'integration-1',
				projectId: 'project-a',
				tasks: [{ id: 1, summary: 'Task', status: 'active' }],
				organizationId: 'org-1'
			});

		// The record may be stored with no map: tried again, the step would store it a second time
		expect(await inRun(projects)).toEqual(expect.objectContaining({ retryable: false }));
		expect(await inRun(tasks)).toEqual(expect.objectContaining({ retryable: false }));
		// Outside a run, the import fails as it did
		expect(await projects().catch((error: unknown) => error)).not.toHaveProperty('retryable');
	});

	it('fails a run’s step for good once a Hubstaff list is too long to read whole', async () => {
		const { service, execute } = build();

		const failure = await service
			.collectIssues(
				() => undefined,
				async () => {
					throw new HubstaffListTooLongException('organizations/7/projects', 1000);
				}
			)
			.catch((error: unknown) => error);

		// It is as long the next time: a try would read its 1,000 pages again
		expect(failure).toEqual(expect.objectContaining({ retryable: false, status: HttpStatus.UNPROCESSABLE_ENTITY }));
		expect(execute).not.toHaveBeenCalled();
	});

	it('tries a run’s step again after a read of Hubstaff failed, which stored nothing', async () => {
		const { service, execute } = build();
		jest.spyOn(service, 'fetchIntegration').mockRejectedValue(new Error('socket hang up'));

		const failure = await service
			.collectIssues(
				() => undefined,
				() =>
					service.syncProjects({
						integrationId: 'integration-1',
						organizationId: 'org-1',
						projects: [{ sourceId: '100' }],
						token: 'token'
					})
			)
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(Error);
		expect(failure).not.toHaveProperty('retryable');
		expect(execute).not.toHaveBeenCalled();
	});

	it('waits for the screenshots of every project to be imported before failing with one that failed', async () => {
		const { service } = build();
		let imported = false;
		jest.spyOn(service as any, 'eachPage').mockImplementation(async (path: unknown) => {
			if (String(path).startsWith('projects/1/')) {
				throw new Error('Connection terminated');
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
			imported = true;
			return [];
		});

		const projects = [{ sourceId: '1' }, { sourceId: '2' }];
		const days = { start: new Date('2026-12-01'), end: new Date('2026-12-02') };

		await expect(
			(service as any)._handleScreenshots(projects, 'integration-1', 'token', 'org-1', days)
		).rejects.toBeDefined();
		expect(imported).toBe(true);
	});

	it('takes back a client contact whose map could not be written, so trying again creates it once', async () => {
		const contacts: Array<{ id: string; deleted?: boolean }> = [];
		let failMap = true;
		const execute = jest.fn(async (command: any) => {
			if (command.input?.sourceId) {
				if (failMap) {
					failMap = false;
					throw new Error('Connection terminated');
				}
				return { id: `map-${command.input.sourceId}` };
			}
			const contact = { id: `contact-${contacts.length + 1}`, tenantId: 'tenant-1' };
			contacts.push(contact);
			return contact;
		});
		const findOneByOptions = jest.fn(async () => {
			throw new NotFoundException();
		});
		const softDelete = jest.fn(async ({ id }: { id: string }) => {
			contacts.filter((contact) => contact.id === id).forEach((contact) => (contact.deleted = true));
		});
		const service = new HubstaffService(
			{} as never,
			{ execute } as never,
			{} as never,
			{} as never,
			{ findOneByOptions } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ typeOrmTimeLogRepository: { manager: { getRepository: () => ({ softDelete }) } } } as never,
			{} as never
		);
		const sync = () =>
			service.syncClients({
				integrationId: 'integration-1',
				organizationId: 'org-1',
				clients: [{ id: 'c-1', name: 'North', emails: [], phone: '1' }]
			});

		await expect(sync()).rejects.toThrow('Connection terminated');
		expect(softDelete).toHaveBeenCalledWith({ id: 'contact-1', tenantId: 'tenant-1' });

		await expect(sync()).resolves.toEqual([{ id: 'map-c-1' }]);
		expect(contacts.filter((contact) => !contact.deleted)).toEqual([{ id: 'contact-2', tenantId: 'tenant-1' }]);
	});

	it('fails a run’s step for good once a client contact with no map could not be taken back', async () => {
		const execute = jest.fn(async (command: any) => {
			if (command.input?.sourceId) {
				throw new Error('Connection terminated');
			}
			return { id: 'contact-1', tenantId: 'tenant-1' };
		});
		const softDelete = jest.fn(async () => {
			throw new Error('Connection terminated');
		});
		const service = new HubstaffService(
			{} as never,
			{ execute } as never,
			{} as never,
			{} as never,
			{ findOneByOptions: jest.fn(async () => Promise.reject(new NotFoundException())) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ typeOrmTimeLogRepository: { manager: { getRepository: () => ({ softDelete }) } } } as never,
			{} as never
		);
		jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
		const sync = () =>
			service.syncClients({
				integrationId: 'integration-1',
				organizationId: 'org-1',
				clients: [{ id: 'c-1', name: 'North', emails: [], phone: '1' }]
			});

		// The contact is still there: tried again, the step would create a second one
		const failure = await service.collectIssues(() => undefined, sync).catch((error: unknown) => error);

		expect(softDelete).toHaveBeenCalled();
		expect(failure).toEqual(expect.objectContaining({ retryable: false }));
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

	it('answers a failed project or organization sync with a fixed message, and logs the error on the server', async () => {
		const failure = new Error('duplicate key value violates unique constraint: (name)=(Client Alpha)');
		const { service, execute } = build({
			execute: jest.fn(async (_command: any): Promise<{ id: string }> => {
				throw failure;
			}),
			integrationMaps: { findOneByOptions: jest.fn(async () => null) },
			organizations: { findOneByOptions: jest.fn(async () => null) }
		});
		// Each sync reads its own record, so each reaches the write that fails
		jest.spyOn(service, 'fetchIntegration').mockImplementation(async (url: string) =>
			url.startsWith('projects/')
				? { project: { name: 'Hubstaff Project' } }
				: { organization: { name: 'Hubstaff Org', status: 'active' } }
		);
		const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

		const projects = await service
			.syncProjects({ integrationId: 'integration-1', organizationId: 'org-1', projects: [{ sourceId: '100' }], token: 'token' } as never)
			.catch((error) => error);
		const organizations = await service
			.syncOrganizations({ integrationId: 'integration-1', organizationId: 'org-1', organizations: [{ sourceId: 'hs-org' }], token: 'token' })
			.catch((error) => error);

		for (const [refusal, entity] of [
			[projects, 'Project'],
			[organizations, 'Organization']
		]) {
			expect(refusal).toBeInstanceOf(BadRequestException);
			expect(refusal.getResponse()).toEqual(expect.objectContaining({ message: `Could not sync the Hubstaff ${entity} records` }));
			expect(JSON.stringify(refusal.getResponse())).not.toContain('Client Alpha');
		}
		expect(execute.mock.calls.map(([command]) => command.constructor.name)).toEqual([
			'IntegrationMapSyncProjectCommand',
			'IntegrationMapSyncOrganizationCommand'
		]);
		for (const entity of ['Project', 'Organization']) {
			const line = new RegExp(`^Hubstaff ${entity} sync .*Client Alpha`);
			expect(warn).toHaveBeenCalledWith(expect.stringMatching(line));
		}
	});

	it('passes a refusal of Hubstaff through a project or organization sync unchanged', async () => {
		const refusal = new HubstaffAuthorizationExpiredException();
		const { service } = build({ integrationMaps: { findOneByOptions: jest.fn(async () => null) } });
		jest.spyOn(service, 'fetchIntegration').mockRejectedValue(refusal);

		await expect(
			service.syncOrganizations({ integrationId: 'integration-1', organizationId: 'org-1', organizations: [{ sourceId: 'hs-org' }], token: 'token' })
		).rejects.toBe(refusal);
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

describe('HubstaffService.syncClients — new clients linked to the contacts that have their names', () => {
	type Contact = { id: string; name: string; isArchived?: boolean };
	const client = (id: string, name: string) => ({ id, name, emails: [], phone: '' });

	const build = ({
		contacts = [] as Contact[],
		maps = [] as Array<{ sourceId: string; gauzyId: string }>,
		failMap = false
	} = {}) => {
		const stored = maps.map((map) => ({ id: `map-${map.sourceId}`, ...map }));
		const created: string[] = [];
		const execute = jest.fn(async (command: any) => {
			if (command instanceof IntegrationMapSyncEntityCommand) {
				if (failMap) {
					throw new Error('Connection terminated');
				}
				const { sourceId, gauzyId } = command.input as any;
				const map = { id: `map-${sourceId}`, sourceId, gauzyId };
				stored.push(map);
				return map;
			}
			const { name } = (command as any).input;
			created.push(name);
			return { id: `contact-new-${created.length}`, tenantId: 'tenant-1' };
		});
		const integrationMaps = {
			findOneByOptions: jest.fn(async ({ where }: any) => {
				const map = stored.find(({ sourceId }) => sourceId === where.sourceId);
				if (!map) {
					throw new NotFoundException();
				}
				return map;
			}),
			find: jest.fn(async () => stored.map(({ gauzyId }) => ({ gauzyId })))
		};
		const findContacts = jest.fn(async (_: unknown) => contacts);
		const softDelete = jest.fn(async () => undefined);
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
			{
				typeOrmTimeLogRepository: { manager: { getRepository: () => ({ find: findContacts, softDelete }) } }
			} as never,
			{} as never
		);
		const issues: IHubstaffRunIssue[] = [];
		const sync = (clients: ReturnType<typeof client>[], linking?: HubstaffClientLinking) =>
			service.collectIssues(
				(issue) => issues.push(issue),
				() => service.syncClients({ integrationId: 'integration-1', organizationId: 'org-1', clients, linking })
			);
		const linkOf = (sourceId: string) => stored.find((map) => map.sourceId === sourceId)?.gauzyId;
		return { sync, created, issues, linkOf, findContacts, integrationMaps, softDelete };
	};

	beforeEach(() => jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1'));
	afterEach(() => jest.restoreAllMocks());

	it("links a new client to the organization's one client contact of its name, whatever its case", async () => {
		const { sync, created, linkOf, findContacts, integrationMaps } = build({
			contacts: [
				{ id: 'contact-north', name: '  NORTHWIND   ltd ' },
				{ id: 'contact-south', name: 'South' }
			]
		});

		await expect(sync([client('c-1', 'Northwind Ltd')], HubstaffClientLinking.BY_NAME)).resolves.toEqual([
			{ id: 'map-c-1', sourceId: 'c-1', gauzyId: 'contact-north' }
		]);

		expect(linkOf('c-1')).toBe('contact-north');
		expect(created).toEqual([]);
		// Only the client contacts of the run's tenant and organization, and only this connection's client maps
		expect(findContacts).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { tenantId: 'tenant-1', organizationId: 'org-1', contactType: ContactType.CLIENT }
			})
		);
		expect(integrationMaps.find).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					tenantId: 'tenant-1',
					organizationId: 'org-1',
					integrationId: 'integration-1',
					entity: IntegrationEntity.CLIENT
				}
			})
		);
	});

	it("links nothing when several client contacts have its name, and lists it with the run's issues", async () => {
		const { sync, created, issues, linkOf } = build({
			contacts: [
				{ id: 'contact-a', name: 'North' },
				{ id: 'contact-b', name: 'north ' }
			]
		});

		await expect(sync([client('c-1', 'North')], HubstaffClientLinking.BY_NAME)).resolves.toEqual([]);

		expect(linkOf('c-1')).toBeUndefined();
		expect(created).toEqual([]);
		expect(issues).toEqual([
			{
				entity: IntegrationEntity.CLIENT,
				sourceId: 'c-1',
				reason: HubstaffClientIssue.SEVERAL_CONTACTS,
				recordIds: ['contact-a', 'contact-b']
			}
		]);
	});

	it('creates a contact, as before, when only an archived contact or one linked already has its name', async () => {
		const { sync, created, linkOf } = build({
			contacts: [
				{ id: 'contact-archived', name: 'North', isArchived: true },
				{ id: 'contact-taken', name: 'South' }
			],
			maps: [{ sourceId: 'c-other', gauzyId: 'contact-taken' }]
		});

		const clients = [client('c-1', 'North'), client('c-2', 'South'), client('c-3', 'West')];
		await sync(clients, HubstaffClientLinking.BY_NAME);

		expect(created).toEqual(['North', 'South', 'West']);
		expect(clients.map(({ id }) => linkOf(id))).toEqual(['contact-new-1', 'contact-new-2', 'contact-new-3']);
	});

	it('creates a contact for a client with a blank name, which no contact of a blank name takes', async () => {
		const { sync, created, issues, linkOf } = build({ contacts: [{ id: 'contact-blank', name: ' \t ' }] });

		await sync([client('c-1', '   ')], HubstaffClientLinking.BY_NAME);

		expect(linkOf('c-1')).toBe('contact-new-1');
		expect(created).toEqual(['   ']);
		expect(issues).toEqual([]);
	});

	it('links a contact to one client: a second new client of the same name gets a contact of its own', async () => {
		const { sync, created, linkOf } = build({ contacts: [{ id: 'contact-north', name: 'North' }] });

		await sync([client('c-1', 'North'), client('c-2', 'NORTH')], HubstaffClientLinking.BY_NAME);

		expect(linkOf('c-1')).toBe('contact-north');
		expect(linkOf('c-2')).toBe('contact-new-1');
		expect(created).toEqual(['NORTH']);
	});

	it('never takes back a contact it linked when its map cannot be written', async () => {
		const { sync, created, softDelete } = build({
			contacts: [{ id: 'contact-north', name: 'North' }],
			failMap: true
		});

		await expect(sync([client('c-1', 'North')], HubstaffClientLinking.BY_NAME)).rejects.toBeDefined();

		expect(created).toEqual([]);
		expect(softDelete).not.toHaveBeenCalled();
	});

	it('creates contacts as before when linking is off, even for a name a contact has', async () => {
		const { sync, created, linkOf, findContacts } = build({ contacts: [{ id: 'contact-north', name: 'North' }] });

		await sync([client('c-1', 'North')]);

		expect(created).toEqual(['North']);
		expect(linkOf('c-1')).toBe('contact-new-1');
		expect(findContacts).not.toHaveBeenCalled();
	});

	it('leaves new clients while linking waits for its preview, keeping those it has, and lists them', async () => {
		const { sync, created, issues, findContacts } = build({
			contacts: [{ id: 'contact-north', name: 'North' }],
			maps: [{ sourceId: 'c-1', gauzyId: 'contact-1' }]
		});

		const clients = [client('c-1', 'Known'), client('c-2', 'North')];
		await expect(sync(clients, HubstaffClientLinking.HOLD)).resolves.toEqual([
			{ id: 'map-c-1', sourceId: 'c-1', gauzyId: 'contact-1' }
		]);

		expect(created).toEqual([]);
		expect(findContacts).not.toHaveBeenCalled();
		expect(issues).toEqual([
			{ entity: IntegrationEntity.CLIENT, sourceId: 'c-2', reason: HubstaffClientIssue.LINKING_NOT_CONFIRMED }
		]);
	});
});

describe('HubstaffService.syncEmployee — the account of an imported person', () => {
	it('gets a password of its own, never the published default', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		const execute = jest.fn().mockResolvedValue({ id: 'employee-1' });
		const missing = { findOneByOptions: jest.fn().mockRejectedValue(new NotFoundException()) };
		const found = { findOneByOptions: jest.fn().mockResolvedValue({ id: 'found' }) };
		const service = new HubstaffService(
			{} as never,
			{ execute } as never,
			{} as never,
			{} as never,
			{} as never,
			found as never,
			found as never,
			missing as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never
		);
		const importPerson = (email: string) =>
			service.syncEmployee({
				integrationId: 'integration-1',
				organizationId: 'org-1',
				user: { id: 1, email, name: 'Ada Example', status: 'active' }
			});

		await importPerson('ada@example.com');
		await importPerson('bob@example.com');

		const passwords = execute.mock.calls
			.map(([command]) => command)
			.filter((command) => command instanceof EmployeeCreateCommand)
			.map((command) => command.input.password);
		expect(passwords).toHaveLength(2);
		expect(passwords).not.toContain('123456');
		expect(passwords[0]).not.toBe(passwords[1]);
		jest.restoreAllMocks();
	});
});

describe('settledAll', () => {
	it('waits for every import started together, then fails with the first failure', async () => {
		let done = false;
		const slow = new Promise((resolve) =>
			setTimeout(() => {
				done = true;
				resolve('slow');
			}, 20)
		);

		await expect(settledAll([Promise.reject(new Error('first')), slow])).rejects.toThrow('first');
		expect(done).toBe(true);
	});

	it('fails with a refusal of Hubstaff before an ordinary failure of an earlier import', async () => {
		const refusal = new HubstaffAuthorizationExpiredException();

		await expect(settledAll([Promise.reject(new Error('first')), Promise.reject(refusal)])).rejects.toBe(refusal);
	});

	it('answers what each import answered, in order', async () => {
		const later = new Promise((resolve) => setTimeout(() => resolve(2), 5));

		await expect(settledAll([Promise.resolve(1), later])).resolves.toEqual([1, 2]);
	});
});
