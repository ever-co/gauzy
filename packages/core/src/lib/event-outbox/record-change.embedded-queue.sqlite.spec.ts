/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — see
 * `../channel/channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import { DataSource, EntitySubscriberInterface, InsertEvent, TransactionCommitEvent } from 'typeorm';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { coreEntities } from '../core/entities';
import { Employee, Organization } from '../core/entities/internal';
import { serializeEmbeddedTransactions } from '../database/embedded-transaction-queue';
import { rowWithPlaceholders } from '../database/testing/insert-row';
import { EventConsumerRegistry } from './event-consumer.registry';
import { EventDelivery } from './event-delivery.entity';
import { EventOutbox } from './event-outbox.entity';
import { EventOutboxService } from './event-outbox.service';
import { RecordChangeEventsGate } from './record-change-events.policy';
import { RecordChangeSubscriber } from './record-change.subscriber';
import { TypeOrmEventDeliveryRepository } from './repository/type-orm-event-delivery.repository';
import { TypeOrmEventOutboxRepository } from './repository/type-orm-event-outbox.repository';

/**
 * The record-change events of a write on SQLite with the platform's transaction queue installed, as the API and the
 * desktop servers run it.
 *
 * The changes a transaction queues are appended when it commits, from its `beforeTransactionCommit`. On SQLite that
 * runs while the transaction still holds the one connection, after the queue has marked the transaction as ending:
 * an append that opened a transaction of its own there queued behind the commit that was waiting for it, and every
 * write of a watched record (`POST /employee/bulk` once the search index consumes `employee.*`) hung for the whole
 * wait timeout, then committed without its event.
 */

const TIMEOUT = 5 * 60 * 1000;

/** How long a transaction waits for the connection here: a deadlock fails the case in seconds, not in a minute. */
const WAIT_TIMEOUT_MS = 2_000;

/** A write that does not deadlock is done in far less than the wait timeout. */
const PROMPT_MS = WAIT_TIMEOUT_MS / 2;

const TENANT = '7b000000-0000-4000-8000-0000000000a1';
const ORGANIZATION = '7b000000-0000-4000-8000-0000000000b1';
const MARIE_USER = '7b000000-0000-4000-8000-0000000000c1';
const MARIE = '7b000000-0000-4000-8000-0000000000d1';
const PAUL_USER = '7b000000-0000-4000-8000-0000000000c2';
const PAUL = '7b000000-0000-4000-8000-0000000000d2';

const ACME = { tenantId: TENANT, organizationId: ORGANIZATION };

/**
 * Another listener of employee creations, shaped as `EmployeeSubscriber` is: it counts the organization's employees,
 * then writes the count, on the save's own manager.
 */
class EmployeeCountListener implements EntitySubscriberInterface<Employee> {
	listenTo(): typeof Employee {
		return Employee;
	}

	async afterInsert(event: InsertEvent<Employee>): Promise<void> {
		const { organizationId, tenantId } = event.entity;
		const totalEmployees = await event.manager.count(Employee, { where: { organizationId, tenantId } });
		await event.manager.update(Organization, { id: organizationId, tenantId }, { totalEmployees });
	}
}

describe('RecordChangeSubscriber on SQLite with the transaction queue', () => {
	let dataSource: DataSource;
	let outbox: EventOutboxService;
	let subscriber: RecordChangeSubscriber;
	let warnings: string[];

	beforeAll(async () => {
		dataSource = serializeEmbeddedTransactions(
			new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities: coreEntities,
				synchronize: true,
				logging: false,
				invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
			}),
			{ waitTimeoutMs: WAIT_TIMEOUT_MS }
		);
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = OFF');

		outbox = new EventOutboxService(
			new TypeOrmEventOutboxRepository(dataSource.getRepository(EventOutbox)),
			{} as never,
			new TypeOrmEventDeliveryRepository(dataSource.getRepository(EventDelivery)),
			{} as never
		);

		// As the API runs it: the search index consumes `employee.*`, and `EmployeeSubscriber` counts the employees.
		const registry = new EventConsumerRegistry(outbox);
		registry.register({
			key: 'search-index',
			events: ['employee.created', 'employee.updated', 'employee.deleted'],
			handle: async () => undefined
		});
		subscriber = new RecordChangeSubscriber(outbox, new RecordChangeEventsGate(registry), dataSource);
		dataSource.subscribers.push(new EmployeeCountListener());
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(async () => {
		warnings = [];
		jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
			warnings.push(String(message));
		});
		for (const table of ['event_outbox', 'employee', 'organization']) {
			await dataSource.query(`DELETE FROM "${table}"`);
		}
		await dataSource.manager.save(
			Organization,
			dataSource.manager.create(
				Organization,
				rowWithPlaceholders(dataSource, Organization, { id: ORGANIZATION, tenantId: TENANT }) as never
			)
		);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	function employee(id: string, userId: string): Employee {
		return dataSource.manager.create(
			Employee,
			rowWithPlaceholders(dataSource, Employee, { ...ACME, id, userId, isActive: true }) as never
		);
	}

	async function eventNames(): Promise<string[]> {
		const rows: Array<{ eventName: string; aggregateId: string }> = await dataSource.query(
			`SELECT "eventName", "aggregateId" FROM "event_outbox" ORDER BY "rowid" ASC`
		);
		return rows.map((row) => `${row.eventName} ${row.aggregateId}`);
	}

	/** Runs a write and answers how long it took. */
	async function timed(write: () => Promise<unknown>): Promise<number> {
		const startedAt = Date.now();
		await write();
		return Date.now() - startedAt;
	}

	it(
		'commits a save of a watched record at once, with its event',
		async () => {
			const took = await timed(() => dataSource.manager.save(Employee, employee(MARIE, MARIE_USER)));

			expect(warnings).toEqual([]);
			expect(took).toBeLessThan(PROMPT_MS);
			expect(await eventNames()).toEqual([`employee.created ${MARIE}`]);
			expect(await dataSource.query(`SELECT "totalEmployees" FROM "organization"`)).toEqual([
				{ totalEmployees: 1 }
			]);
		},
		TIMEOUT
	);

	it(
		'commits the writes of a transaction at once, with their events in the order of the writes',
		async () => {
			const took = await timed(() =>
				dataSource.manager.transaction(async (manager) => {
					await manager.save(Employee, employee(MARIE, MARIE_USER));
					await manager.save(Employee, employee(PAUL, PAUL_USER));
				})
			);

			expect(warnings).toEqual([]);
			expect(took).toBeLessThan(PROMPT_MS);
			expect(await eventNames()).toEqual([`employee.created ${MARIE}`, `employee.created ${PAUL}`]);
		},
		TIMEOUT
	);

	it(
		'drops the event with the write when the transaction rolls back',
		async () => {
			const refused = dataSource.manager.transaction(async (manager) => {
				await manager.save(Employee, employee(MARIE, MARIE_USER));
				throw new Error('the employee was refused');
			});

			await expect(refused).rejects.toThrow('the employee was refused');
			expect(warnings).toEqual([]);
			expect(await eventNames()).toEqual([]);
			expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([]);
		},
		TIMEOUT
	);

	it(
		'rolls back the event it appended with the write when the commit then fails',
		async () => {
			// The event is written at the commit, inside the write's transaction: another listener of the same commit
			// that fails once the event is written takes both with it.
			let appending: Promise<void> | undefined;
			const appendQueued = subscriber.beforeTransactionCommit.bind(subscriber);
			jest.spyOn(subscriber, 'beforeTransactionCommit').mockImplementation((event: TransactionCommitEvent) => {
				const queued = appendQueued(event);
				appending ??= queued ?? undefined;
				return queued;
			});
			let refused = false;
			let appendedBeforeRefusal: unknown[] = [];
			const refusal: EntitySubscriberInterface = {
				beforeTransactionCommit: async (event: TransactionCommitEvent) => {
					if (refused || !appending) {
						return;
					}
					refused = true;
					await appending;
					appendedBeforeRefusal = await event.manager.query(`SELECT "eventName" FROM "event_outbox"`);
					throw new Error('the commit was refused');
				}
			};
			dataSource.subscribers.push(refusal);

			try {
				await expect(dataSource.manager.save(Employee, employee(MARIE, MARIE_USER))).rejects.toThrow(
					'the commit was refused'
				);
			} finally {
				dataSource.subscribers.splice(dataSource.subscribers.indexOf(refusal), 1);
			}

			expect(warnings).toEqual([]);
			expect(appendedBeforeRefusal).toEqual([{ eventName: 'employee.created' }]);
			expect(await eventNames()).toEqual([]);
			expect(await dataSource.query(`SELECT "id" FROM "employee"`)).toEqual([]);
		},
		TIMEOUT
	);

	it(
		'leaves the connection free for the next request once a write has committed',
		async () => {
			await dataSource.manager.save(Employee, employee(MARIE, MARIE_USER));

			const took = await timed(() =>
				dataSource.manager.transaction((manager) => manager.save(Employee, employee(PAUL, PAUL_USER)))
			);

			expect(warnings).toEqual([]);
			expect(took).toBeLessThan(PROMPT_MS);
			expect(await eventNames()).toEqual([`employee.created ${MARIE}`, `employee.created ${PAUL}`]);
		},
		TIMEOUT
	);
});
