import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DataSource } from 'typeorm';

/**
 * The record-change events of one set of changes, written once through TypeORM and once through MikroORM, on one
 * SQLite database with the tables TypeORM builds from the platform's entities: the employee is created, changed and
 * deleted, a team and a project membership are added and removed, and a time-off request, an expense and a candidate
 * are created. Both ORMs must append the same rows, payloads included. MikroORM removes these records by setting
 * `deletedAt`, TypeORM's `remove` deletes the row: both are a `.deleted` event.
 *
 * The entities are imported under `DB_ORM=mikro-orm` in a registry kept open while both ORMs build their metadata and
 * write (see `time-log.service.reports.dual-orm.spec.ts`); everything is measured in `beforeAll` and asserted below.
 * Foreign keys are off on both connections: the rows a record points at are not what is under test.
 */

const TIMEOUT = 15 * 60 * 1000;

const TENANT = '7b000000-0000-4000-8000-0000000000a1';
const ORGANIZATION = '7b000000-0000-4000-8000-0000000000b1';
const MARIE_USER = '7b000000-0000-4000-8000-0000000000c1';
const PAUL_USER = '7b000000-0000-4000-8000-0000000000c2';
const MARIE = '7b000000-0000-4000-8000-0000000000d1';
const PAUL = '7b000000-0000-4000-8000-0000000000d2';
const TEAM = '7b000000-0000-4000-8000-0000000000e1';
const PROJECT = '7b000000-0000-4000-8000-0000000000e2';
const OTHER_PROJECT = '7b000000-0000-4000-8000-0000000000e3';
const TEAM_MEMBERSHIP = '7b000000-0000-4000-8000-0000000000f1';
const PROJECT_MEMBERSHIP = '7b000000-0000-4000-8000-0000000000f2';
const TIME_OFF = '7b000000-0000-4000-8000-000000000101';
const POLICY = '7b000000-0000-4000-8000-000000000102';
const EXPENSE = '7b000000-0000-4000-8000-000000000103';
const VENDOR = '7b000000-0000-4000-8000-000000000104';
const CATEGORY = '7b000000-0000-4000-8000-000000000105';
const CANDIDATE = '7b000000-0000-4000-8000-000000000106';
const CANDIDATE_USER = '7b000000-0000-4000-8000-000000000107';
const TIME_LOG = '7b000000-0000-4000-8000-000000000108';

const ACME = { tenantId: TENANT, organizationId: ORGANIZATION };

/** The tables the changes write, emptied between the two ORMs. */
const TABLES = [
	'event_outbox',
	'employee',
	'organization_team_employee',
	'organization_project_employee',
	'time_off_request',
	'expense',
	'candidate',
	'time_log'
];

/** An outbox row as the database holds it. */
interface IStoredEvent {
	eventName: string;
	aggregateType: string;
	aggregateId: string;
	tenantId: string;
	organizationId: string;
	sequence: number;
	payload: Record<string, unknown>;
}

interface IMeasurement {
	typeOrm: IStoredEvent[];
	mikroOrm: IStoredEvent[];
	/** The expense's stored project after it was given another one, then none, through each ORM. */
	typeOrmStoredProjects: Array<string | null>;
	mikroOrmStoredProjects: Array<string | null>;
	/** What MikroORM appended for an employee created, changed and deleted with nothing registered or bound. */
	mikroOrmUnwanted: IStoredEvent[];
	/** The statements MikroORM sent for those writes. */
	mikroOrmUnwantedStatements: string[];
	/** Marie and Paul created in one MikroORM transaction, the append of Marie's event failing at the database. */
	mikroOrmFailedAppend: { employees: string[]; events: string[]; warned: boolean };
}

/** The relations a change points at, by relation name: TypeORM writes the id columns, MikroORM the relations. */
type References = Record<string, string>;

async function measure(): Promise<IMeasurement> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	process.env.DB_ORM = 'mikro-orm';
	// Whatever database the machine's environment names: both ORMs write the one SQLite file below
	process.env.DB_TYPE = 'better-sqlite3';
	const file = path.join(os.tmpdir(), `gauzy-record-change-parity-${process.pid}-${Date.now()}.sqlite3`);
	const measurement = {} as IMeasurement;
	let dataSource: DataSource | undefined;

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../core/entities');
			const entities = require('../core/entities/internal');
			const { dbMikroOrmConnectionConfig } = require('@gauzy/config');
			const { DataSource: TypeOrmDataSource } = require('typeorm');
			const { MikroORM } = require('@mikro-orm/core');
			const { Logger } = require('@nestjs/common');
			const { rowWithPlaceholders } = require('../database/testing/insert-row');
			const { EventOutbox } = require('./event-outbox.entity');
			const { EventDelivery } = require('./event-delivery.entity');
			const { EventOutboxService } = require('./event-outbox.service');
			const { EventConsumerRegistry } = require('./event-consumer.registry');
			const { RecordChangeEventsGate } = require('./record-change-events.policy');
			const { RecordChangeSubscriber } = require('./record-change.subscriber');
			const { RecordChangeMikroOrmSubscriber } = require('./record-change.mikro-orm.subscriber');
			const { RECORD_CHANGE_TYPES, RecordChangeAction, recordChangeEventName } = require('./record-change-types');
			const { TypeOrmEventOutboxRepository } = require('./repository/type-orm-event-outbox.repository');
			const { TypeOrmEventDeliveryRepository } = require('./repository/type-orm-event-delivery.repository');

			// The tables TypeORM creates, as the migrations create them for the running platform.
			const database: DataSource = new TypeOrmDataSource({
				type: 'better-sqlite3',
				database: file,
				entities: coreEntities,
				synchronize: true
			});
			dataSource = database;
			await database.initialize();
			await database.query('PRAGMA foreign_keys = OFF');

			// The custom-fields placeholder column the migrations add (`AlterCustomFieldsDefaultColumn`), which
			// synchronize leaves out because the bootstrap registers custom fields with TypeORM, not the decorators.
			for (const table of TABLES) {
				const columns: Array<{ name: string }> = await database.query(`PRAGMA table_info("${table}")`);
				if (!columns.some((column) => column.name === 'fix_relational_custom_fields')) {
					await database.query(`ALTER TABLE "${table}" ADD COLUMN "fix_relational_custom_fields" boolean`);
				}
			}

			const everyRecordChange: string[] = RECORD_CHANGE_TYPES.flatMap((type: { recordType: string }) =>
				Object.values(RecordChangeAction).map((action) => recordChangeEventName(type.recordType, action))
			);
			const consumer = { key: 'membership-sync', events: everyRecordChange, handle: async () => undefined };

			const storedEvents = async (): Promise<IStoredEvent[]> => {
				const rows: Array<Record<string, unknown>> = await database.query(
					`SELECT * FROM "event_outbox" ORDER BY "rowid" ASC`
				);
				return rows.map((row) => ({
					eventName: String(row.eventName),
					aggregateType: String(row.aggregateType),
					aggregateId: String(row.aggregateId),
					tenantId: String(row.tenantId),
					organizationId: String(row.organizationId),
					sequence: Number(row.sequence),
					payload: JSON.parse(String(row.payload))
				}));
			};
			const emptyTables = async (): Promise<void> => {
				for (const table of TABLES) {
					await database.query(`DELETE FROM "${table}"`);
				}
			};
			const row = (entity: unknown, values: Record<string, unknown>) =>
				rowWithPlaceholders(database, entity, { ...ACME, ...values });
			const storedProject = async (): Promise<string | null> => {
				const [expense] = await database.query(`SELECT "projectId" FROM "expense" WHERE "id" = ?`, [EXPENSE]);
				return expense.projectId;
			};

			// TypeORM: the changes of the TypeORM suite, through the data source's manager.
			const typeOrmOutbox = new EventOutboxService(
				new TypeOrmEventOutboxRepository(database.getRepository(EventOutbox)),
				{} as never,
				new TypeOrmEventDeliveryRepository(database.getRepository(EventDelivery)),
				{} as never
			);
			const typeOrmRegistry = new EventConsumerRegistry(typeOrmOutbox);
			typeOrmRegistry.register(consumer);
			const typeOrmSubscriber = new RecordChangeSubscriber(
				typeOrmOutbox,
				new RecordChangeEventsGate(typeOrmRegistry),
				database
			);
			const manager = database.manager;
			const typeOrmSave = async (
				entity: unknown,
				values: Record<string, unknown>,
				references: References = {}
			) => {
				const ids = Object.fromEntries(Object.entries(references).map(([name, id]) => [`${name}Id`, id]));
				return manager.save(
					entity as never,
					manager.create(entity as never, row(entity, { ...values, ...ids }))
				);
			};

			await typeOrmSave(entities.Employee, { id: MARIE, isActive: true }, { user: MARIE_USER });
			const marie = await manager.findOneByOrFail(entities.Employee, { id: MARIE });
			await manager.save(entities.Employee, Object.assign(marie, { isActive: false }));
			const teamMembership = await typeOrmSave(
				entities.OrganizationTeamEmployee,
				{ id: TEAM_MEMBERSHIP },
				{ organizationTeam: TEAM, employee: MARIE }
			);
			await manager.remove(entities.OrganizationTeamEmployee, teamMembership);
			const projectMembership = await typeOrmSave(
				entities.OrganizationProjectEmployee,
				{ id: PROJECT_MEMBERSHIP },
				{ organizationProject: PROJECT, employee: MARIE }
			);
			await manager.remove(entities.OrganizationProjectEmployee, projectMembership);
			await typeOrmSave(entities.TimeOffRequest, { id: TIME_OFF }, { policy: POLICY });
			const expense = await typeOrmSave(
				entities.Expense,
				{ id: EXPENSE },
				{ employee: MARIE, vendor: VENDOR, category: CATEGORY, project: PROJECT }
			);
			// The retained expense keeps the project id it was saved with while it gets another project, then none.
			await manager.save(entities.Expense, Object.assign(expense, { project: { id: OTHER_PROJECT } }));
			measurement.typeOrmStoredProjects = [await storedProject()];
			await manager.save(entities.Expense, Object.assign(expense, { project: null }));
			measurement.typeOrmStoredProjects.push(await storedProject());
			await typeOrmSave(entities.Candidate, { id: CANDIDATE }, { user: CANDIDATE_USER });
			await typeOrmSave(
				entities.TimeLog,
				{
					id: TIME_LOG,
					startedAt: new Date('2026-11-02T09:00:00Z'),
					stoppedAt: new Date('2026-11-02T11:00:00Z'),
					editedAt: new Date('2026-11-02T11:00:00Z')
				},
				{ employee: MARIE }
			);
			await manager.softRemove(entities.Employee, marie);
			await manager.recover(entities.Employee, marie);
			// A write by criteria names no record, and tells of nothing.
			await manager.update(entities.Employee, { id: MARIE }, { isActive: true });
			measurement.typeOrm = await storedEvents();

			database.subscribers.splice(database.subscribers.indexOf(typeOrmSubscriber), 1);
			await emptyTables();

			// MikroORM: the same changes, through one context's flushes.
			const statements: string[] = [];
			const mikroOrm = await MikroORM.init({
				...dbMikroOrmConnectionConfig,
				dbName: file,
				entities: coreEntities,
				allowGlobalContext: true,
				colors: false,
				debug: ['query'],
				logger: (message: string) => statements.push(message),
				discovery: { warnWhenNoEntities: false }
			});
			try {
				await mikroOrm.em.getConnection().execute('PRAGMA foreign_keys = OFF');
				const mikroOrmOutbox = new EventOutboxService(
					{} as never,
					mikroOrm.em.getRepository(EventOutbox),
					{} as never,
					mikroOrm.em.getRepository(EventDelivery)
				);
				const mikroOrmRegistry = new EventConsumerRegistry(mikroOrmOutbox);
				mikroOrmRegistry.register(consumer);
				// Under `DB_ORM=mikro-orm`, as here, the subscriber listens to the ORM it is handed.
				new RecordChangeMikroOrmSubscriber(
					mikroOrmOutbox,
					new RecordChangeEventsGate(mikroOrmRegistry),
					mikroOrm
				);

				const em = mikroOrm.em.fork();
				const mikroOrmCreate = async (
					entity: unknown,
					values: Record<string, unknown>,
					references: References = {},
					context = em
				) => {
					// The tenant and organization are relations under MikroORM, their ids mirrors it does not write.
					const scope = { tenant: TENANT, organization: ORGANIZATION };
					const data: Record<string, unknown> = { ...row(entity, values), ...scope, ...references };
					// The custom fields are an embedded value under MikroORM, which a creation must state.
					const metadata = mikroOrm.getMetadata().find((entity as { name: string }).name);
					if (metadata?.properties?.customFields) {
						data.customFields = {};
					}
					const created = context.create(entity as never, data as never);
					await context.flush();
					return created as Record<string, unknown>;
				};

				const mikroMarie = await mikroOrmCreate(
					entities.Employee,
					{ id: MARIE, isActive: true },
					{ user: MARIE_USER }
				);
				mikroMarie.isActive = false;
				await em.flush();
				const mikroTeamMembership = await mikroOrmCreate(
					entities.OrganizationTeamEmployee,
					{ id: TEAM_MEMBERSHIP },
					{ organizationTeam: TEAM, employee: MARIE }
				);
				em.remove(mikroTeamMembership);
				await em.flush();
				const mikroProjectMembership = await mikroOrmCreate(
					entities.OrganizationProjectEmployee,
					{ id: PROJECT_MEMBERSHIP },
					{ organizationProject: PROJECT, employee: MARIE }
				);
				em.remove(mikroProjectMembership);
				await em.flush();
				await mikroOrmCreate(entities.TimeOffRequest, { id: TIME_OFF }, { policy: POLICY });
				// Created with the project id beside the project, as a caller states both.
				const mikroExpense = await mikroOrmCreate(
					entities.Expense,
					{ id: EXPENSE, projectId: PROJECT },
					{ employee: MARIE, vendor: VENDOR, category: CATEGORY, project: PROJECT }
				);
				mikroExpense.project = em.getReference(entities.OrganizationProject, OTHER_PROJECT);
				await em.flush();
				measurement.mikroOrmStoredProjects = [await storedProject()];
				mikroExpense.project = null;
				await em.flush();
				measurement.mikroOrmStoredProjects.push(await storedProject());
				await mikroOrmCreate(entities.Candidate, { id: CANDIDATE }, { user: CANDIDATE_USER });
				await mikroOrmCreate(
					entities.TimeLog,
					{
						id: TIME_LOG,
						startedAt: new Date('2026-11-02T09:00:00Z'),
						stoppedAt: new Date('2026-11-02T11:00:00Z'),
						editedAt: new Date('2026-11-02T11:00:00Z')
					},
					{ employee: MARIE }
				);
				// Read back as a service reads it: removed from a context that holds her time entry, MikroORM would
				// also clear the entry's employee.
				em.clear();
				const removedMarie = await em.findOneOrFail(entities.Employee, { id: mikroMarie.id });
				em.remove(removedMarie);
				await em.flush();
				// Restored as the platform's soft recovery restores a record: `deletedAt` cleared, and flushed.
				em.assign(removedMarie, { deletedAt: null });
				em.persist(removedMarie);
				await em.flush();
				// A write by criteria runs no hook, and tells of nothing.
				await em.nativeUpdate(entities.Employee, { id: MARIE }, { isActive: true });
				measurement.mikroOrm = await storedEvents();

				// The append of Marie's creation writes its row, then a statement fails at the database; Paul is created
				// after it in the same transaction.
				await emptyTables();
				const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
				const append = mikroOrmOutbox.append.bind(mikroOrmOutbox);
				jest.spyOn(mikroOrmOutbox, 'append').mockImplementationOnce(
					async (
						manager: { execute: (sql: string, params: unknown[]) => Promise<unknown> },
						input: unknown
					) => {
						const appended = await append(manager, input);
						await manager.execute(`INSERT INTO "missing_table" ("id") VALUES (?)`, [appended.id]);
						return appended;
					}
				);
				await mikroOrm.em.fork().transactional(async (transaction: typeof em) => {
					await mikroOrmCreate(entities.Employee, { id: MARIE }, { user: MARIE_USER }, transaction);
					await mikroOrmCreate(entities.Employee, { id: PAUL }, { user: PAUL_USER }, transaction);
				});
				const employees: Array<{ id: string }> = await database.query(
					`SELECT "id" FROM "employee" ORDER BY "id"`
				);
				measurement.mikroOrmFailedAppend = {
					employees: employees.map((employee) => employee.id),
					events: (await storedEvents()).map((event) => `${event.eventName} ${event.aggregateId}`),
					warned: warn.mock.calls.some(([message]) => String(message).includes(`employee ${MARIE}`))
				};
				warn.mockRestore();

				// Nothing registered and nothing bound: Paul is created, changed and deleted.
				await emptyTables();
				mikroOrmRegistry.unregister(consumer.key);
				statements.length = 0;
				const paul = await mikroOrmCreate(entities.Employee, { id: PAUL, isActive: true }, { user: PAUL_USER });
				paul.isActive = false;
				await em.flush();
				em.remove(paul);
				await em.flush();
				measurement.mikroOrmUnwantedStatements = [...statements];
				measurement.mikroOrmUnwanted = await storedEvents();
			} finally {
				await mikroOrm.close(true);
			}
		});
	} finally {
		if (dataSource?.isInitialized) await dataSource.destroy();
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		fs.rmSync(file, { force: true });
	}

	return measurement;
}

describe('Record-change events, the same through both ORMs, on one database', () => {
	let measured: IMeasurement;

	beforeAll(async () => {
		try {
			measured = await measure();
		} catch (error) {
			// A MikroORM error carries the entity, which a test worker cannot hand back to the runner.
			delete (error as { entity?: unknown }).entity;
			throw new Error(`The measurement failed: ${(error as Error)?.message}`, { cause: error });
		}
	}, TIMEOUT);

	it('appends one event for each change through TypeORM', () => {
		expect(measured.typeOrm.map((event) => `${event.eventName} ${event.aggregateId}`)).toEqual([
			`employee.created ${MARIE}`,
			`employee.updated ${MARIE}`,
			`organization_team_employee.created ${TEAM_MEMBERSHIP}`,
			`organization_team_employee.deleted ${TEAM_MEMBERSHIP}`,
			`organization_project_employee.created ${PROJECT_MEMBERSHIP}`,
			`organization_project_employee.deleted ${PROJECT_MEMBERSHIP}`,
			`time_off_request.created ${TIME_OFF}`,
			`expense.created ${EXPENSE}`,
			`expense.updated ${EXPENSE}`,
			`expense.updated ${EXPENSE}`,
			`candidate.created ${CANDIDATE}`,
			`employee.deleted ${MARIE}`,
			`employee.updated ${MARIE}`
		]);
	});

	it('appends the same events through MikroORM, payloads, scope and order included', () => {
		expect(measured.mikroOrm).toEqual(measured.typeOrm);
	});

	it.each(['typeOrm', 'mikroOrm'] as const)(
		'names the project %s stored when the retained expense got another project, then none',
		(orm) => {
			const stored = { typeOrm: measured.typeOrmStoredProjects, mikroOrm: measured.mikroOrmStoredProjects }[orm];
			const updates = measured[orm].filter((event) => event.eventName === 'expense.updated');

			expect(stored).toEqual([OTHER_PROJECT, null]);
			expect(updates.map((event) => event.payload.projectId)).toEqual(stored);
			expect(updates.map((event) => event.payload.changedFields)).toEqual([['projectId'], ['projectId']]);
		}
	);

	it.each(['typeOrm', 'mikroOrm'] as const)(
		'tells of a deleted employee restored through %s as an update of deletedAt, after her deletion',
		(orm) => {
			const employeeEvents = measured[orm].filter((event) => event.aggregateType === 'employee');
			const [deletion, restoration] = employeeEvents.slice(-2);

			expect(deletion.eventName).toBe('employee.deleted');
			expect(deletion.payload.changedFields).toEqual([]);
			expect(restoration.eventName).toBe('employee.updated');
			expect(restoration.payload.changedFields).toEqual(['deletedAt']);
			expect(employeeEvents.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
		}
	);

	it('names the changed fields alike: the update of the employee changed isActive alone', () => {
		const updated = measured.mikroOrm.find((event) => event.eventName === 'employee.updated');
		expect(updated?.payload).toEqual({
			recordType: 'employee',
			recordId: MARIE,
			userId: MARIE_USER,
			contactId: null,
			organizationPositionId: null,
			changedFields: ['isActive']
		});
	});

	it('appends nothing through MikroORM when no policy is bound and no consumer is registered', () => {
		expect(measured.mikroOrmUnwanted).toEqual([]);
		const touchesTheOutbox = measured.mikroOrmUnwantedStatements.some((statement) =>
			statement.includes('event_outbox')
		);
		const opensASavepoint = measured.mikroOrmUnwantedStatements.some((statement) =>
			statement.toLowerCase().includes('savepoint')
		);
		expect(touchesTheOutbox).toBe(false);
		expect(opensASavepoint).toBe(false);
		// Control: the writes themselves were logged, so the two answers above are about real statements.
		expect(measured.mikroOrmUnwantedStatements.some((statement) => statement.includes('employee'))).toBe(true);
	});

	it('undoes a MikroORM append that wrote and then failed at the database, and keeps the write and its transaction', () => {
		expect(measured.mikroOrmFailedAppend).toEqual({
			employees: [MARIE, PAUL],
			events: [`employee.created ${PAUL}`],
			warned: true
		});
	});
});
