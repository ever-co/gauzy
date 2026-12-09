import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The time-tracking events an outbox consumer receives, on a real SQLite database, with each ORM: the timesheet
 * submit and status handlers append one `time_tracking.timesheet.status_changed` per timesheet they change while a
 * consumer is registered for it, and none without one; the time entry facts core appends today (`time_log.*`) reach a
 * registered consumer one per entry, and no second event tells of a time entry.
 *
 * Each handler call runs with its own MikroORM context, as a request does. SQLite runs no write in a transaction the
 * outbox can share, so every event here is appended right after its write (the path MikroORM takes everywhere); the
 * append inside the write's transaction is pinned by the handlers' own specs (`*.handler.events.spec.ts`).
 */

const TIMEOUT = 10 * 60 * 1000;

const TENANT = '12261000-0000-4000-8000-000000000001';
const ORGANIZATION = '12261000-0000-4000-8000-000000000002';
const EMPLOYEE = '12261000-0000-4000-8000-000000000003';
const USER = '12261000-0000-4000-8000-000000000004';
/** Submitted and approved before any consumer is registered. */
const QUIET_TIMESHEET = '12261000-0000-4000-8000-000000000011';
const OTHER_QUIET_TIMESHEET = '12261000-0000-4000-8000-000000000012';
/** Submitted, approved, denied and withdrawn while a consumer listens. */
const TIMESHEET = '12261000-0000-4000-8000-000000000013';
const ENTRY = '12261000-0000-4000-8000-000000000021';
const RUN = '12261000-0000-4000-8000-000000000022';

interface IReceived {
	name: string;
	aggregateId: string;
	transition?: string;
	status?: string;
	previousStatus?: string | null;
}

interface IMeasured {
	/** The names of the outbox rows written before a consumer was registered. */
	rowsWithoutConsumer: string[];
	/** Whether the writes made without a consumer took effect. */
	quietSubmitted: boolean;
	quietStatus: string;
	/** What the registered consumer received, each delivery once. */
	received: IReceived[];
	/** The status_changed rows the outbox holds at the end. */
	statusRows: number;
}

async function measure(orm: 'mikro-orm' | 'typeorm'): Promise<IMeasured> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	process.env.DB_ORM = orm;
	process.env.DB_TYPE = 'better-sqlite3';
	const file = path.join(os.tmpdir(), `gauzy-time-tracking-events-${orm}-${process.pid}-${Date.now()}.sqlite3`);
	const measured = {} as IMeasured;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let dataSource: any;

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../core/entities');
			const { dbMikroOrmConnectionConfig } = require('@gauzy/config');
			const { DataSource } = require('typeorm');
			const { MikroORM } = require('@mikro-orm/core');
			const { Logger } = require('@nestjs/common');
			const { RequestContext } = require('../core/context');
			const { TimesheetStatus } = require('@gauzy/contracts');
			const { EventOutbox } = require('../event-outbox/event-outbox.entity');
			const { EventDelivery } = require('../event-outbox/event-delivery.entity');
			const { EventOutboxService } = require('../event-outbox/event-outbox.service');
			const { EventConsumerRegistry } = require('../event-outbox/event-consumer.registry');
			const { EventOutboxDispatchWorker } = require('../event-outbox/event-outbox-dispatch.worker');
			const {
				TypeOrmEventOutboxRepository
			} = require('../event-outbox/repository/type-orm-event-outbox.repository');
			const {
				TypeOrmEventDeliveryRepository
			} = require('../event-outbox/repository/type-orm-event-delivery.repository');
			const { Timesheet } = require('./timesheet/timesheet.entity');
			const { TimeSheetService } = require('./timesheet/timesheet.service');
			const { TypeOrmTimesheetRepository } = require('./timesheet/repository/type-orm-timesheet.repository');
			const { MikroOrmTimesheetRepository } = require('./timesheet/repository/mikro-orm-timesheet.repository');
			const { TimesheetSubmitCommand, TimesheetUpdateStatusCommand } = require('./timesheet/commands');
			const { TimesheetSubmitHandler } = require('./timesheet/commands/handlers/timesheet-submit.handler');
			const {
				TimesheetUpdateStatusHandler
			} = require('./timesheet/commands/handlers/timesheet-update-status.handler');
			const { TimesheetStatusEventsService } = require('./timesheet/timesheet-status-events.service');
			const {
				TIME_LOG_DELETED,
				TIME_LOG_STREAMED_EVENTS,
				TimeLogFactsService,
				factOfCreatedLog,
				factOfUpdatedLog
			} = require('./time-log/time-log-facts.service');
			const { TIMESHEET_STATUS_CHANGED } = require('./time-tracking-events');

			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);
			jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(null);
			jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
			jest.spyOn(console, 'log').mockImplementation(() => undefined);
			for (const method of ['log', 'warn', 'debug'] as const) {
				jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
			}

			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: file,
				entities: coreEntities,
				synchronize: true
			});
			await dataSource.initialize();
			// The placeholders below fill NOT NULL references with rows that do not exist: what is read here is the
			// outbox, not the integrity of the rows around the timesheets.
			await dataSource.query('PRAGMA foreign_keys = OFF');

			// A row with the columns given, and a placeholder in every other NOT NULL column without a default.
			const insert = async (table: string, row: Record<string, unknown>) => {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const columns: any[] = await dataSource.query(`PRAGMA table_info("${table}")`);
				const values: Record<string, unknown> = { ...row };
				for (const column of columns) {
					const isFilled =
						column.name in values || !column.notnull || column.dflt_value !== null || column.pk;
					if (isFilled) continue;
					const type = String(column.type).toLowerCase();
					values[column.name] = 'x';
					if (/date|time/.test(type)) values[column.name] = '2026-01-01 00:00:00';
					if (/int|bool|numeric|decimal|real|float/.test(type)) values[column.name] = 0;
				}
				const keys = Object.keys(values);
				const placeholders = keys.map(() => '?').join(', ');
				const names = keys.map((key) => `"${key}"`).join(', ');
				await dataSource.query(
					`INSERT INTO "${table}" (${names}) VALUES (${placeholders})`,
					keys.map((key) => values[key])
				);
			};
			await insert('tenant', { id: TENANT, name: 'Acme' });
			await insert('organization', { id: ORGANIZATION, tenantId: TENANT, name: 'Acme Studio' });
			await insert('user', { id: USER, tenantId: TENANT, firstName: 'Marie', email: 'marie@example.com' });
			await insert('employee', { id: EMPLOYEE, tenantId: TENANT, organizationId: ORGANIZATION, userId: USER });
			const timesheets = dataSource.getRepository(Timesheet);
			for (const id of [QUIET_TIMESHEET, OTHER_QUIET_TIMESHEET, TIMESHEET]) {
				await timesheets.save(
					timesheets.create({
						id,
						tenantId: TENANT,
						organizationId: ORGANIZATION,
						employeeId: EMPLOYEE,
						status: TimesheetStatus.PENDING,
						startedAt: new Date('2026-11-23T00:00:00.000Z'),
						stoppedAt: new Date('2026-11-29T23:59:59.000Z')
					})
				);
			}

			const mikroOrm =
				orm === 'mikro-orm'
					? await MikroORM.init({
							...dbMikroOrmConnectionConfig,
							dbName: file,
							entities: coreEntities,
							allowGlobalContext: true,
							colors: false,
							discovery: { warnWhenNoEntities: false }
						})
					: undefined;

			try {
				const outbox = new EventOutboxService(
					new TypeOrmEventOutboxRepository(dataSource.getRepository(EventOutbox)),
					mikroOrm ? mikroOrm.em.getRepository(EventOutbox) : {},
					new TypeOrmEventDeliveryRepository(dataSource.getRepository(EventDelivery)),
					mikroOrm ? mikroOrm.em.getRepository(EventDelivery) : {}
				);
				const registry = new EventConsumerRegistry(outbox);
				const worker = new EventOutboxDispatchWorker(outbox, registry);
				const statusEvents = new TimesheetStatusEventsService(outbox, registry, dataSource);
				const facts = new TimeLogFactsService(outbox, { declare: () => undefined }, undefined, dataSource);
				const emails = { timesheetSubmit: () => undefined, setTimesheetAction: () => undefined };

				// One handler call, as one request: its own timesheet service over its own MikroORM context
				const timesheetService = () =>
					new TimeSheetService(
						new TypeOrmTimesheetRepository(timesheets),
						mikroOrm ? new MikroOrmTimesheetRepository(mikroOrm.em.fork(), Timesheet) : {},
						{}
					);
				const submit = (id: string, status: 'submit' | 'unsubmit') =>
					new TimesheetSubmitHandler(timesheetService(), emails, dataSource, statusEvents).execute(
						new TimesheetSubmitCommand({ ids: [id], status, organizationId: ORGANIZATION })
					);
				const setStatus = (id: string, status: string) =>
					new TimesheetUpdateStatusHandler(timesheetService(), emails, dataSource, statusEvents).execute(
						new TimesheetUpdateStatusCommand({ ids: [id], status, organizationId: ORGANIZATION })
					);
				const outboxNames = async (): Promise<string[]> => {
					const rows = await dataSource.query(`SELECT "eventName" FROM "event_outbox" ORDER BY "createdAt"`);
					return rows.map((row: { eventName: string }) => row.eventName);
				};

				// No consumer: the writes go through, and the outbox holds no timesheet event
				await submit(QUIET_TIMESHEET, 'submit');
				await setStatus(OTHER_QUIET_TIMESHEET, TimesheetStatus.APPROVED);
				measured.rowsWithoutConsumer = await outboxNames();
				const quiet = await timesheets.findOneBy({ id: QUIET_TIMESHEET });
				const otherQuiet = await timesheets.findOneBy({ id: OTHER_QUIET_TIMESHEET });
				measured.quietSubmitted = Boolean(quiet.submittedAt);
				measured.quietStatus = otherQuiet.status;

				// A consumer of the timesheet event and of the time entry facts, as project costing registers one
				const received: IReceived[] = [];
				registry.register({
					key: 'acme.project-costing',
					events: [TIMESHEET_STATUS_CHANGED, ...TIME_LOG_STREAMED_EVENTS],
					handle: async (event: {
						name: string;
						aggregate: { id: string };
						data: Record<string, unknown>;
					}) => {
						received.push({
							name: event.name,
							aggregateId: event.aggregate.id,
							transition: event.data.transition as string,
							status: event.data.status as string,
							previousStatus: event.data.previousStatus as string | null
						});
					}
				});

				await submit(TIMESHEET, 'submit');
				// Submitted already: nothing changes, nothing is told
				await submit(TIMESHEET, 'submit');
				await setStatus(TIMESHEET, TimesheetStatus.APPROVED);
				await setStatus(TIMESHEET, TimesheetStatus.DENIED);
				// Denied already: nothing changes, nothing is told
				await setStatus(TIMESHEET, TimesheetStatus.DENIED);
				await submit(TIMESHEET, 'unsubmit');

				// The time entry facts, named as the create, stop, edit and delete handlers name them
				const entry = {
					id: ENTRY,
					tenantId: TENANT,
					organizationId: ORGANIZATION,
					employeeId: EMPLOYEE,
					startedAt: new Date('2026-11-24T09:00:00.000Z'),
					stoppedAt: new Date('2026-11-24T10:00:00.000Z'),
					isRunning: false
				};
				const run = { ...entry, id: RUN, isRunning: true };
				await facts.record(factOfCreatedLog(entry), entry);
				await facts.record(factOfUpdatedLog(true), { ...run, isRunning: false });
				await facts.record(factOfUpdatedLog(false), entry);
				await facts.record(TIME_LOG_DELETED, entry);

				// Each pass hands out the head of each partition: passes run until nothing is pending
				for (let pass = 0; pass < 20; pass++) {
					await worker.handleDispatch({ data: { requestedAt: new Date().toISOString() } });
					const pending = await dataSource.query(
						`SELECT COUNT(*) AS "count" FROM "event_outbox" WHERE "status" != 'PUBLISHED'`
					);
					if (Number(pending[0].count) === 0) break;
				}
				measured.received = received;
				const statusRows = await dataSource.query(
					`SELECT COUNT(*) AS "count" FROM "event_outbox" WHERE "eventName" = ?`,
					[TIMESHEET_STATUS_CHANGED]
				);
				measured.statusRows = Number(statusRows[0].count);
			} finally {
				await mikroOrm?.close(true);
			}
		});
	} finally {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		jest.restoreAllMocks();
		fs.rmSync(file, { force: true });
	}

	return measured;
}

describe.each<['MikroORM' | 'TypeORM', 'mikro-orm' | 'typeorm']>([
	['TypeORM', 'typeorm'],
	['MikroORM', 'mikro-orm']
])('time-tracking events on %s (real SQLite)', (_name, orm) => {
	let measured: IMeasured;

	beforeAll(async () => {
		measured = await measure(orm);
	}, TIMEOUT);

	it('appends no timesheet event while no consumer is registered, and the writes go through', () => {
		expect(measured.rowsWithoutConsumer).not.toContain('time_tracking.timesheet.status_changed');
		expect(measured.quietSubmitted).toBe(true);
		expect(measured.quietStatus).toBe('APPROVED');
	});

	it('appends one status_changed per submit and per status change, none for a write that changes nothing', () => {
		const timesheetEvents = measured.received.filter(
			(event) => event.name === 'time_tracking.timesheet.status_changed'
		);
		expect(timesheetEvents).toEqual([
			{
				name: 'time_tracking.timesheet.status_changed',
				aggregateId: TIMESHEET,
				transition: 'SUBMITTED',
				status: 'PENDING',
				previousStatus: 'PENDING'
			},
			{
				name: 'time_tracking.timesheet.status_changed',
				aggregateId: TIMESHEET,
				transition: 'STATUS_CHANGED',
				status: 'APPROVED',
				previousStatus: 'PENDING'
			},
			{
				name: 'time_tracking.timesheet.status_changed',
				aggregateId: TIMESHEET,
				transition: 'STATUS_CHANGED',
				status: 'DENIED',
				previousStatus: 'APPROVED'
			},
			{
				name: 'time_tracking.timesheet.status_changed',
				aggregateId: TIMESHEET,
				transition: 'WITHDRAWN',
				status: 'DENIED',
				previousStatus: 'DENIED'
			}
		]);
		expect(measured.statusRows).toBe(4);
	});

	it('hands a registered consumer the existing time_log facts of a create, a stop, an edit and a delete, one per entry', () => {
		const facts = measured.received
			.filter((event) => event.name.startsWith('time_log.'))
			.map((event) => `${event.name} ${event.aggregateId}`)
			.sort();
		expect(facts).toEqual([
			`time_log.created ${ENTRY}`,
			`time_log.deleted ${ENTRY}`,
			`time_log.stopped ${RUN}`,
			`time_log.updated ${ENTRY}`
		]);
		// No second event tells of a time entry
		const otherNames = measured.received
			.map((event) => event.name)
			.filter((name) => !name.startsWith('time_log.') && name !== 'time_tracking.timesheet.status_changed');
		expect(otherNames).toEqual([]);
	});
});
