/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — see
 * `../channel/channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import {
	DataSource,
	EntityManager,
	EntitySubscriberInterface,
	EntityTarget,
	InsertEvent,
	Logger as TypeOrmLogger,
	ObjectLiteral
} from 'typeorm';
import { IEventConsumer } from '@gauzy/contracts';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { coreEntities } from '../core/entities';
import {
	Candidate,
	Employee,
	Expense,
	Organization,
	OrganizationProjectEmployee,
	OrganizationTeamEmployee,
	TimeLog,
	TimeOffRequest,
	Timesheet
} from '../core/entities/internal';
import { insertRow, rowWithPlaceholders } from '../database/testing/insert-row';
import { EventConsumerRegistry } from './event-consumer.registry';
import { EventDelivery } from './event-delivery.entity';
import { EventOutbox } from './event-outbox.entity';
import { EventOutboxService } from './event-outbox.service';
import { IRecordChangeEventsPolicy, RecordChangeEventsGate } from './record-change-events.policy';
import { RECORD_CHANGE_TYPES, RecordChangeAction, recordChangeEventName } from './record-change-types';
import { RecordChangeSubscriber } from './record-change.subscriber';
import { TypeOrmEventDeliveryRepository } from './repository/type-orm-event-delivery.repository';
import { TypeOrmEventOutboxRepository } from './repository/type-orm-event-outbox.repository';

/**
 * The record-change events of the core record types, from the platform's own entities on real in-memory SQLite: the
 * tables are the ones TypeORM builds from the entities, and every write goes through TypeORM's own `save`, `remove`,
 * `softRemove`, `update` and `delete`, so what is asserted is what the subscriber is handed by TypeORM itself.
 * Foreign keys are off: the rows a record points at are not what is under test.
 */

const TIMEOUT = 5 * 60 * 1000;

const TENANT = '7a000000-0000-4000-8000-0000000000a1';
const OTHER_TENANT = '7a000000-0000-4000-8000-0000000000a2';
const ORGANIZATION = '7a000000-0000-4000-8000-0000000000b1';
const OTHER_ORGANIZATION = '7a000000-0000-4000-8000-0000000000b2';
const MARIE_USER = '7a000000-0000-4000-8000-0000000000c1';
const MARIE = '7a000000-0000-4000-8000-0000000000d1';
const PAUL = '7a000000-0000-4000-8000-0000000000d2';
const TEAM = '7a000000-0000-4000-8000-0000000000e1';
const PROJECT = '7a000000-0000-4000-8000-0000000000e2';
const TEAM_MEMBERSHIP = '7a000000-0000-4000-8000-0000000000f1';
/** The memberships of one batch write. */
const BATCH = [
	'7a000000-0000-4000-8000-0000000000f3',
	'7a000000-0000-4000-8000-0000000000f4',
	'7a000000-0000-4000-8000-0000000000f5',
	'7a000000-0000-4000-8000-0000000000f6'
];
const PROJECT_MEMBERSHIP = '7a000000-0000-4000-8000-0000000000f2';
const TIME_OFF = '7a000000-0000-4000-8000-000000000101';
const POLICY = '7a000000-0000-4000-8000-000000000102';
const EXPENSE = '7a000000-0000-4000-8000-000000000103';
const VENDOR = '7a000000-0000-4000-8000-000000000104';
const CATEGORY = '7a000000-0000-4000-8000-000000000105';
const CANDIDATE = '7a000000-0000-4000-8000-000000000106';
const CANDIDATE_USER = '7a000000-0000-4000-8000-000000000107';
const TIME_LOG = '7a000000-0000-4000-8000-000000000108';
const TIMESHEET = '7a000000-0000-4000-8000-000000000109';

const ACME = { tenantId: TENANT, organizationId: ORGANIZATION };

/** Every record-change event name, so one consumer can want them all. */
const EVERY_RECORD_CHANGE = RECORD_CHANGE_TYPES.flatMap((type) =>
	Object.values(RecordChangeAction).map((action) => recordChangeEventName(type.recordType, action))
);

/** The tables a case writes, emptied before each case. */
const TABLES = [
	'event_outbox',
	'organization',
	'employee',
	'organization_team_employee',
	'organization_project_employee',
	'time_off_request',
	'expense',
	'candidate',
	'time_log',
	'timesheet'
];

/** Collects the statements TypeORM sends. */
class StatementLog implements TypeOrmLogger {
	readonly statements: string[] = [];

	logQuery(query: string): void {
		this.statements.push(query);
	}

	logQueryError(): void {
		return undefined;
	}

	logQuerySlow(): void {
		return undefined;
	}

	logSchemaBuild(): void {
		return undefined;
	}

	logMigration(): void {
		return undefined;
	}

	log(): void {
		return undefined;
	}
}

/**
 * Another listener of employee creations, shaped as `EmployeeSubscriber` is: it counts the organization's employees,
 * then writes the count, on the save's own manager. Given a failure, it throws it once it has written.
 */
class EmployeeCountListener implements EntitySubscriberInterface<Employee> {
	constructor(private readonly failure?: Error) {}

	listenTo(): typeof Employee {
		return Employee;
	}

	async afterInsert(event: InsertEvent<Employee>): Promise<void> {
		const { organizationId, tenantId } = event.entity;
		const totalEmployees = await event.manager.count(Employee, { where: { organizationId, tenantId } });
		await event.manager.update(Organization, { id: organizationId, tenantId }, { totalEmployees });
		if (this.failure) {
			throw this.failure;
		}
	}
}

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

describe('RecordChangeSubscriber (TypeORM, the core entities on real SQLite)', () => {
	const log = new StatementLog();
	let dataSource: DataSource;
	let outbox: EventOutboxService;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: true,
			logging: true,
			logger: log,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = OFF');

		outbox = new EventOutboxService(
			new TypeOrmEventOutboxRepository(dataSource.getRepository(EventOutbox)),
			{} as never,
			new TypeOrmEventDeliveryRepository(dataSource.getRepository(EventDelivery)),
			{} as never
		);
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(async () => {
		stopListening();
		for (const table of TABLES) {
			await dataSource.query(`DELETE FROM "${table}"`);
		}
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	/** Listens with a fresh registry, holding one consumer of the events named, and the policy given. */
	function listen(
		options: { consumerEvents?: string[]; policy?: IRecordChangeEventsPolicy } = {}
	): RecordChangeSubscriber {
		stopListening();
		const registry = new EventConsumerRegistry(outbox);
		if (options.consumerEvents) {
			registry.register(consumerOf(options.consumerEvents));
		}
		return new RecordChangeSubscriber(outbox, new RecordChangeEventsGate(registry, options.policy), dataSource);
	}

	function stopListening(): void {
		const subscribers = dataSource.subscribers;
		for (let index = subscribers.length - 1; index >= 0; index -= 1) {
			if (subscribers[index] instanceof RecordChangeSubscriber) {
				subscribers.splice(index, 1);
			}
		}
	}

	function consumerOf(events: string[]): IEventConsumer {
		return { key: 'membership-sync', events, handle: async () => undefined };
	}

	async function save<T extends ObjectLiteral>(entity: EntityTarget<T>, row: Record<string, unknown>): Promise<T> {
		const values = rowWithPlaceholders(dataSource, entity, row);
		return dataSource.manager.save(entity, dataSource.manager.create(entity, values as never));
	}

	async function saveMarie(scope = ACME, id = MARIE): Promise<Employee> {
		return save(Employee, { ...scope, id, userId: MARIE_USER, isActive: true });
	}

	async function storedEvents(): Promise<IStoredEvent[]> {
		const rows: Array<Record<string, unknown>> = await dataSource.query(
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
	}

	async function eventNames(): Promise<string[]> {
		return (await storedEvents()).map((event) => `${event.eventName} ${event.aggregateId}`);
	}

	/** Runs a write with another listener on the data source, after the record-change subscriber. */
	async function withListener<T>(listener: EntitySubscriberInterface, write: () => Promise<T>): Promise<T> {
		dataSource.subscribers.push(listener);
		try {
			return await write();
		} finally {
			dataSource.subscribers.splice(dataSource.subscribers.indexOf(listener), 1);
		}
	}

	it('maps each record type to the table of its core entity', () => {
		for (const type of RECORD_CHANGE_TYPES) {
			expect(dataSource.getMetadata(type.entityName).tableName).toBe(type.recordType);
		}
	});

	it('watches a record type only when a consumer of one of its events is registered or a policy is bound', () => {
		const consumed = new EventConsumerRegistry(outbox);
		consumed.register(consumerOf(['employee.deleted']));
		const unbound = new RecordChangeEventsGate(new EventConsumerRegistry(outbox));
		const withConsumer = new RecordChangeEventsGate(consumed);
		const withPolicy = new RecordChangeEventsGate(new EventConsumerRegistry(outbox), {
			appendsRecordChanges: () => false
		});

		expect(unbound.watchedTypeOf('employee')).toBeUndefined();
		expect(withConsumer.watchedTypeOf('employee')?.recordType).toBe('employee');
		expect(withConsumer.watchedTypeOf('expense')).toBeUndefined();
		expect(withPolicy.watchedTypeOf('expense')?.recordType).toBe('expense');
		expect(withPolicy.watchedTypeOf('time_log')).toBeUndefined();
	});

	it(
		'appends one event for each change of an employee, a membership, a time-off request, an expense and a candidate',
		async () => {
			listen({ consumerEvents: EVERY_RECORD_CHANGE });

			const marie = await saveMarie();
			marie.isActive = false;
			await dataSource.manager.save(Employee, marie);
			const teamMembership = await save(OrganizationTeamEmployee, {
				...ACME,
				id: TEAM_MEMBERSHIP,
				organizationTeamId: TEAM,
				employeeId: MARIE
			});
			await dataSource.manager.remove(OrganizationTeamEmployee, teamMembership);
			const projectMembership = await save(OrganizationProjectEmployee, {
				...ACME,
				id: PROJECT_MEMBERSHIP,
				organizationProjectId: PROJECT,
				employeeId: MARIE
			});
			await dataSource.manager.remove(OrganizationProjectEmployee, projectMembership);
			await save(TimeOffRequest, { ...ACME, id: TIME_OFF, policyId: POLICY });
			await save(Expense, { ...ACME, id: EXPENSE, employeeId: MARIE, vendorId: VENDOR, categoryId: CATEGORY });
			await save(Candidate, { ...ACME, id: CANDIDATE, userId: CANDIDATE_USER });
			await dataSource.manager.softRemove(Employee, marie);

			expect(await eventNames()).toEqual([
				`employee.created ${MARIE}`,
				`employee.updated ${MARIE}`,
				`organization_team_employee.created ${TEAM_MEMBERSHIP}`,
				`organization_team_employee.deleted ${TEAM_MEMBERSHIP}`,
				`organization_project_employee.created ${PROJECT_MEMBERSHIP}`,
				`organization_project_employee.deleted ${PROJECT_MEMBERSHIP}`,
				`time_off_request.created ${TIME_OFF}`,
				`expense.created ${EXPENSE}`,
				`candidate.created ${CANDIDATE}`,
				`employee.deleted ${MARIE}`
			]);
			const employeeEvents = (await storedEvents()).filter((event) => event.aggregateType === 'employee');
			expect(employeeEvents.map((event) => event.sequence)).toEqual([1, 2, 3]);
			expect(employeeEvents.every((event) => event.tenantId === TENANT)).toBe(true);
			expect(employeeEvents.every((event) => event.organizationId === ORGANIZATION)).toBe(true);
		},
		TIMEOUT
	);

	it('carries the ids and the names of the changed fields, never a value', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });

		await saveMarie();
		// Read back as a service reads it, without the columns no read selects.
		const marie = await dataSource.manager.findOneByOrFail(Employee, { id: MARIE });
		await dataSource.manager.save(Employee, Object.assign(marie, { isActive: false, payRateValue: 4321 }));
		await save(OrganizationTeamEmployee, {
			...ACME,
			id: TEAM_MEMBERSHIP,
			organizationTeamId: TEAM,
			employeeId: MARIE
		});
		await save(Expense, {
			...ACME,
			id: EXPENSE,
			employeeId: MARIE,
			vendorId: VENDOR,
			categoryId: CATEGORY,
			amount: 987.65,
			notes: 'Train to the Acme offsite'
		});

		const [created, updated, membership, expense] = await storedEvents();
		expect(created.payload).toEqual({
			recordType: 'employee',
			recordId: MARIE,
			userId: MARIE_USER,
			contactId: null,
			organizationPositionId: null,
			changedFields: []
		});
		expect(updated.payload).toEqual({
			recordType: 'employee',
			recordId: MARIE,
			userId: MARIE_USER,
			contactId: null,
			organizationPositionId: null,
			changedFields: ['isActive', 'payRateValue']
		});
		expect(membership.payload).toEqual({
			recordType: 'organization_team_employee',
			recordId: TEAM_MEMBERSHIP,
			organizationTeamId: TEAM,
			employeeId: MARIE,
			roleId: null,
			changedFields: []
		});
		expect(expense.payload).toEqual({
			recordType: 'expense',
			recordId: EXPENSE,
			employeeId: MARIE,
			vendorId: VENDOR,
			categoryId: CATEGORY,
			projectId: null,
			organizationContactId: null,
			changedFields: []
		});
		const payloads = JSON.stringify([created, updated, membership, expense].map((event) => event.payload));
		expect(payloads).not.toContain('4321');
		expect(payloads).not.toContain('987');
		expect(payloads).not.toContain('Acme offsite');
	});

	it('appends nothing, and adds no statement to the write, when no policy is bound and no consumer is registered', async () => {
		const statementsOf = async (id: string): Promise<string[]> => {
			log.statements.length = 0;
			const employee = await saveMarie(ACME, id);
			await dataSource.manager.save(Employee, Object.assign(employee, { isActive: false }));
			await dataSource.manager.softRemove(Employee, employee);
			return [...log.statements];
		};
		const unsubscribed = await statementsOf(MARIE);

		listen();
		const subscribed = await statementsOf(PAUL);

		expect(subscribed).toEqual(unsubscribed);
		expect(subscribed.some((statement) => statement.includes('event_outbox'))).toBe(false);
		expect(await storedEvents()).toEqual([]);
	});

	it('appends for the tenant the bound policy names, and nothing for another tenant', async () => {
		const policy = { appendsRecordChanges: jest.fn(({ tenantId }) => tenantId === TENANT) };
		listen({ policy });

		await saveMarie(ACME, MARIE);
		await saveMarie({ tenantId: OTHER_TENANT, organizationId: OTHER_ORGANIZATION }, PAUL);

		expect(await eventNames()).toEqual([`employee.created ${MARIE}`]);
		expect(policy.appendsRecordChanges).toHaveBeenCalledWith({ ...ACME, recordType: 'employee' });
		expect(policy.appendsRecordChanges).toHaveBeenCalledWith({
			tenantId: OTHER_TENANT,
			organizationId: OTHER_ORGANIZATION,
			recordType: 'employee'
		});
	});

	it('asks no policy for an event a consumer is registered for, and appends only the events consumed', async () => {
		const policy = { appendsRecordChanges: jest.fn(() => false) };
		listen({ consumerEvents: ['organization_team_employee.created'], policy });

		const membership = await save(OrganizationTeamEmployee, {
			...ACME,
			id: TEAM_MEMBERSHIP,
			organizationTeamId: TEAM,
			employeeId: MARIE
		});
		await dataSource.manager.remove(OrganizationTeamEmployee, membership);

		expect(await eventNames()).toEqual([`organization_team_employee.created ${TEAM_MEMBERSHIP}`]);
		expect(policy.appendsRecordChanges).toHaveBeenCalledTimes(1);
		expect(policy.appendsRecordChanges).toHaveBeenCalledWith({ ...ACME, recordType: 'organization_team_employee' });
	});

	it('leaves time logs and timesheets to their own events', async () => {
		const timeTrackingEvents = ['time_log', 'timesheet'].flatMap((recordType) =>
			Object.values(RecordChangeAction).map((action) => recordChangeEventName(recordType, action))
		);
		listen({ consumerEvents: timeTrackingEvents, policy: { appendsRecordChanges: () => true } });

		const timeLog = await save(TimeLog, {
			...ACME,
			id: TIME_LOG,
			employeeId: MARIE,
			startedAt: new Date('2026-11-02T09:00:00Z'),
			stoppedAt: new Date('2026-11-02T11:00:00Z')
		});
		await dataSource.manager.save(TimeLog, Object.assign(timeLog, { stoppedAt: new Date('2026-11-02T12:00:00Z') }));
		await dataSource.manager.remove(TimeLog, timeLog);
		await save(Timesheet, { ...ACME, id: TIMESHEET, employeeId: MARIE });

		expect(await storedEvents()).toEqual([]);
	});

	it('appends the event of every record of a batch written through one query runner, and commits the batch', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const memberships = BATCH.map((id) => {
			const row = rowWithPlaceholders(dataSource, OrganizationTeamEmployee, {
				...ACME,
				id,
				organizationTeamId: TEAM,
				employeeId: MARIE
			});
			return dataSource.manager.create(OrganizationTeamEmployee, row as never);
		});

		// TypeORM runs the listeners of a batch together; the appends run at its commit, each in a savepoint of its runner.
		await dataSource.manager.save(OrganizationTeamEmployee, memberships);

		const appended = (await eventNames()).sort();
		expect(appended).toEqual(BATCH.map((id) => `organization_team_employee.created ${id}`).sort());
		const stored = await dataSource.query(`SELECT "id" FROM "organization_team_employee" ORDER BY "id"`);
		expect(stored.map((row: { id: string }) => row.id)).toEqual([...BATCH].sort());
		// The batch's transaction ended with its commit: a later write opens and commits one of its own.
		const runner = dataSource.createQueryRunner();
		expect(runner.isTransactionActive).toBe(false);
		await saveMarie();
		expect(await eventNames()).toContain(`employee.created ${MARIE}`);
	});

	it('fails the appends queued behind one whose failure ended the transaction, and appends anew afterwards', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		// A MySQL deadlock, on which InnoDB has rolled the whole transaction back.
		const deadlock = Object.assign(new Error('Deadlock found when trying to get lock'), {
			code: 'ER_LOCK_DEADLOCK'
		});
		const append = jest.spyOn(outbox, 'append').mockRejectedValueOnce(deadlock);
		const memberships = BATCH.map((id) => {
			const row = rowWithPlaceholders(dataSource, OrganizationTeamEmployee, {
				...ACME,
				id,
				organizationTeamId: TEAM,
				employeeId: MARIE
			});
			return dataSource.manager.create(OrganizationTeamEmployee, row as never);
		});

		await expect(dataSource.manager.save(OrganizationTeamEmployee, memberships)).rejects.toBe(deadlock);

		// The appends queued behind the failed one did not run outside the transaction.
		expect(append).toHaveBeenCalledTimes(1);
		expect(await storedEvents()).toEqual([]);
		expect(await dataSource.query(`SELECT "id" FROM "organization_team_employee"`)).toEqual([]);
		// The runner's next transaction appends as before.
		await saveMarie();
		expect(await eventNames()).toEqual([`employee.created ${MARIE}`]);
	});

	it('appends nothing for the records of a failed batch whose policy answers after the rollback', async () => {
		let release: (wanted: boolean) => void = () => undefined;
		const lateAnswer = new Promise<boolean>((resolve) => {
			release = resolve;
		});
		// The first record is answered at once, the others only once the batch has failed and rolled back.
		const appendsRecordChanges = jest.fn().mockReturnValueOnce(true).mockReturnValue(lateAnswer);
		listen({ policy: { appendsRecordChanges } });
		const deadlock = Object.assign(new Error('Deadlock found when trying to get lock'), {
			code: 'ER_LOCK_DEADLOCK'
		});
		const append = outbox.append.bind(outbox);
		const appends: Array<Promise<unknown>> = [];
		jest.spyOn(outbox, 'append')
			.mockRejectedValueOnce(deadlock)
			.mockImplementation((manager, input) => {
				const appended = append(manager, input);
				appends.push(appended);
				return appended;
			});
		const memberships = BATCH.map((id) => {
			const row = rowWithPlaceholders(dataSource, OrganizationTeamEmployee, {
				...ACME,
				id,
				organizationTeamId: TEAM,
				employeeId: MARIE
			});
			return dataSource.manager.create(OrganizationTeamEmployee, row as never);
		});

		await expect(dataSource.manager.save(OrganizationTeamEmployee, memberships)).rejects.toBe(deadlock);
		release(true);
		for (let tick = 0; tick < 20; tick += 1) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		await Promise.allSettled(appends);

		expect(appends).toEqual([]);
		expect(await storedEvents()).toEqual([]);
		expect(await dataSource.query(`SELECT "id" FROM "organization_team_employee"`)).toEqual([]);
	});

	it('appends nothing for a statement-level update or delete, which names no record', async () => {
		await saveMarie();
		await save(OrganizationTeamEmployee, {
			...ACME,
			id: TEAM_MEMBERSHIP,
			organizationTeamId: TEAM,
			employeeId: MARIE
		});
		listen({ consumerEvents: EVERY_RECORD_CHANGE });

		await dataSource.manager.update(Employee, { id: MARIE }, { isActive: false });
		await dataSource.manager.delete(OrganizationTeamEmployee, { id: TEAM_MEMBERSHIP });

		expect(await storedEvents()).toEqual([]);
	});

	it('rolls the event back with the write it tells of', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });

		const marie = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: MARIE, userId: MARIE_USER });
		const refused = dataSource.transaction(async (manager) => {
			await manager.save(Employee, manager.create(Employee, marie as never));
			throw new Error('The write was refused');
		});

		await expect(refused).rejects.toThrow('The write was refused');
		expect(await storedEvents()).toEqual([]);
		expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([]);
	});

	it('keeps the write when its event cannot be appended', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		jest.spyOn(outbox, 'append').mockRejectedValueOnce(new Error('The outbox is unavailable'));
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

		await saveMarie();

		expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([{ id: MARIE }]);
		expect(await storedEvents()).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('The employee.created event of employee'));
	});

	it('logs a failure that is not an Error by its text, from the append or from the policy, and keeps the write', async () => {
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		listen({ consumerEvents: ['employee.created'] });
		jest.spyOn(outbox, 'append').mockRejectedValueOnce('The outbox refused the row');

		await saveMarie();

		listen({
			policy: {
				appendsRecordChanges: () => {
					throw 'The policy store is unavailable';
				}
			}
		});
		await saveMarie(ACME, PAUL);

		const employees = await dataSource.query(`SELECT "id" FROM "employee" ORDER BY "id"`);
		expect(employees).toEqual([{ id: MARIE }, { id: PAUL }]);
		expect(await storedEvents()).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('was not written: The outbox refused the row'));
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('failed for employee.created: The policy store is unavailable')
		);
	});

	it('undoes an append that wrote and then failed at the database, and keeps the write and its transaction', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const append = outbox.append.bind(outbox);
		jest.spyOn(outbox, 'append').mockImplementationOnce(async (manager, input) => {
			const appended = await append(manager, input);
			// The event row is written; the statement after it fails at the database.
			await (manager as EntityManager).query(`INSERT INTO "missing_table" ("id") VALUES (?)`, [appended.id]);
			return appended;
		});
		const marie = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: MARIE, userId: MARIE_USER });
		const paul = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: PAUL, userId: MARIE_USER });

		await dataSource.transaction(async (manager) => {
			await manager.save(Employee, manager.create(Employee, marie as never));
			// A later write in the same transaction, whose event is appended as usual.
			await manager.save(Employee, manager.create(Employee, paul as never));
		});

		const employees = await dataSource.query(`SELECT "id" FROM "employee" ORDER BY "id"`);
		expect(employees).toEqual([{ id: MARIE }, { id: PAUL }]);
		expect(await eventNames()).toEqual([`employee.created ${PAUL}`]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(`The employee.created event of employee ${MARIE}`));
	});

	it('keeps what another listener of the save wrote when the append fails, and commits the save', async () => {
		await insertRow(dataSource, Organization, { id: ORGANIZATION, tenantId: TENANT, name: 'Acme' });
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const append = outbox.append.bind(outbox);
		jest.spyOn(outbox, 'append').mockImplementationOnce(async (manager, input) => {
			const appended = await append(manager, input);
			// The event row is written; the statement after it fails at the database.
			await (manager as EntityManager).query(`INSERT INTO "missing_table" ("id") VALUES (?)`, [appended.id]);
			return appended;
		});

		// The other listener runs its statements while the save's listeners run together.
		await withListener(new EmployeeCountListener(), () => saveMarie());

		expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([{ id: MARIE }]);
		expect(await dataSource.query(`SELECT "totalEmployees" FROM "organization"`)).toEqual([{ totalEmployees: 1 }]);
		expect(await storedEvents()).toEqual([]);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(`The employee.created event of employee ${MARIE}`));
	});

	it('rolls the whole save back when another listener of it fails, and leaves no transaction open', async () => {
		await insertRow(dataSource, Organization, { id: ORGANIZATION, tenantId: TENANT, name: 'Acme' });
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const failure = new Error('The organization count failed');

		await expect(withListener(new EmployeeCountListener(failure), () => saveMarie())).rejects.toBe(failure);

		expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([]);
		expect(await dataSource.query(`SELECT "totalEmployees" FROM "organization"`)).toEqual([
			{ totalEmployees: null }
		]);
		expect(await storedEvents()).toEqual([]);
		// A later save opens and commits a transaction of its own.
		await saveMarie(ACME, PAUL);
		expect(await eventNames()).toEqual([`employee.created ${PAUL}`]);
	});

	it('appends the changes of a transaction in order when it commits, after every write of it', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const marie = rowWithPlaceholders(dataSource, Employee, {
			...ACME,
			id: MARIE,
			userId: MARIE_USER,
			isActive: true
		});
		const membership = rowWithPlaceholders(dataSource, OrganizationTeamEmployee, {
			...ACME,
			id: TEAM_MEMBERSHIP,
			organizationTeamId: TEAM,
			employeeId: MARIE
		});
		let statementsOfTheWrites: string[] = [];
		log.statements.length = 0;

		await dataSource.transaction(async (manager) => {
			const employee = await manager.save(Employee, manager.create(Employee, marie as never));
			await manager.save(Employee, Object.assign(employee, { isActive: false }));
			await manager.save(OrganizationTeamEmployee, manager.create(OrganizationTeamEmployee, membership as never));
			statementsOfTheWrites = [...log.statements];
		});
		const atCommit = log.statements.slice(statementsOfTheWrites.length);

		// Nothing was appended, and no savepoint opened, while the writes and their listeners ran.
		expect(statementsOfTheWrites.some((statement) => /event_outbox|SAVEPOINT/.test(statement))).toBe(false);
		expect(await eventNames()).toEqual([
			`employee.created ${MARIE}`,
			`employee.updated ${MARIE}`,
			`organization_team_employee.created ${TEAM_MEMBERSHIP}`
		]);
		// The appends ran at the commit, each in its own savepoint, and the commit followed them.
		expect(atCommit.filter((statement) => statement.startsWith('SAVEPOINT'))).toHaveLength(3);
		expect(atCommit.filter((statement) => !/event_outbox|SAVEPOINT/.test(statement))).toEqual(['COMMIT']);
		expect(atCommit[atCommit.length - 1]).toBe('COMMIT');
	});

	it('asks nothing and appends nothing for a transaction that rolls back, and appends anew on the same runner', async () => {
		const policy = { appendsRecordChanges: jest.fn(() => true) };
		listen({ policy });
		const append = jest.spyOn(outbox, 'append');
		const marie = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: MARIE, userId: MARIE_USER });
		const paul = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: PAUL, userId: MARIE_USER });
		const runner = dataSource.createQueryRunner();

		try {
			await runner.startTransaction();
			await runner.manager.save(Employee, runner.manager.create(Employee, marie as never));
			await runner.rollbackTransaction();
			expect(policy.appendsRecordChanges).not.toHaveBeenCalled();
			expect(append).not.toHaveBeenCalled();

			// The runner's next transaction appends its own change, and nothing of the one rolled back.
			await runner.startTransaction();
			await runner.manager.save(Employee, runner.manager.create(Employee, paul as never));
			await runner.commitTransaction();
		} finally {
			await runner.release();
		}

		expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([{ id: PAUL }]);
		expect(await eventNames()).toEqual([`employee.created ${PAUL}`]);
		expect(policy.appendsRecordChanges).toHaveBeenCalledTimes(1);
		expect(append).toHaveBeenCalledTimes(1);
	});

	it('appends at once, with no savepoint, for a write made outside a transaction', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const marie = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: MARIE, userId: MARIE_USER });
		log.statements.length = 0;

		// `insert` through the query builder opens no transaction, and runs the insert listeners.
		await dataSource.manager.insert(Employee, marie as never);
		// An upsert runs them too, so the update of a stored row is told of as its creation.
		await dataSource.manager.upsert(Employee, { ...marie, isActive: false } as never, ['id']);

		expect(await eventNames()).toEqual([`employee.created ${MARIE}`, `employee.created ${MARIE}`]);
		expect(log.statements.some((statement) => statement.includes('SAVEPOINT'))).toBe(false);
		const firstWrite = log.statements.findIndex((statement) => statement.startsWith('INSERT INTO "employee"'));
		const firstAppend = log.statements.findIndex((statement) => statement.includes('event_outbox'));
		expect(firstWrite).toBeGreaterThanOrEqual(0);
		expect(firstAppend).toBeGreaterThan(firstWrite);
	});

	it('appends the change of a write a savepoint kept, and nothing of one a savepoint rolled back', async () => {
		listen({ consumerEvents: EVERY_RECORD_CHANGE });
		const marie = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: MARIE, userId: MARIE_USER });
		const paul = rowWithPlaceholders(dataSource, Employee, { ...ACME, id: PAUL, userId: MARIE_USER });
		const membership = rowWithPlaceholders(dataSource, OrganizationTeamEmployee, {
			...ACME,
			id: TEAM_MEMBERSHIP,
			organizationTeamId: TEAM,
			employeeId: MARIE
		});

		await dataSource.transaction(async (manager) => {
			await manager.save(Employee, manager.create(Employee, marie as never));
			// A savepoint released: its write joins the transaction, and so does its change.
			await manager.transaction((savepoint) =>
				savepoint.save(Employee, savepoint.create(Employee, paul as never))
			);
			// A savepoint rolled back: its write is undone, and so is its change, while the ones before it stay.
			const refused = manager.transaction(async (savepoint) => {
				await savepoint.save(
					OrganizationTeamEmployee,
					savepoint.create(OrganizationTeamEmployee, membership as never)
				);
				throw new Error('The membership was refused');
			});
			await expect(refused).rejects.toThrow('The membership was refused');
		});

		const employees = await dataSource.query(`SELECT "id" FROM "employee" ORDER BY "id"`);
		expect(employees).toEqual([{ id: MARIE }, { id: PAUL }]);
		expect(await dataSource.query(`SELECT "id" FROM "organization_team_employee"`)).toEqual([]);
		expect(await eventNames()).toEqual([`employee.created ${MARIE}`, `employee.created ${PAUL}`]);
	});
});
