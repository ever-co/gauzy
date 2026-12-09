import { Injectable, Optional } from '@nestjs/common';
import { IOutboxWriteInput } from '@gauzy/contracts';
import {
	DataSource,
	EntityManager,
	EntitySubscriberInterface,
	InsertEvent,
	ObjectLiteral,
	QueryRunner,
	RecoverEvent,
	RemoveEvent,
	SoftRemoveEvent,
	TransactionCommitEvent,
	TransactionRollbackEvent,
	TransactionStartEvent,
	UpdateEvent
} from 'typeorm';
import { endsTransaction } from './ends-transaction';
import { EventOutboxService } from './event-outbox.service';
import { RecordChangeEventsGate } from './record-change-events.policy';
import {
	IRecordChange,
	RecordChangeAction,
	recordChangedFields,
	recordRestoration,
	recordUpdate
} from './record-change-types';

/** A record as an ORM event hands it over. */
type RecordRow = Record<string, unknown>;

/** A change queued on its write's transaction, with the manager the write ran through. */
interface IQueuedChange {
	manager: EntityManager;
	change: IRecordChange;
}

/**
 * Appends `<record_type>.created`, `.updated` and `.deleted` for the TypeORM writes of the record types of
 * `record-change-types.ts`, in the transaction of the write.
 *
 * It sees the writes that name their record: `save`, `insert`, `remove`, `softRemove` and `recover`. `insert` and
 * `upsert` through a repository or the query builder run the insert listeners too, so an upsert that updates a stored
 * row is told of as its creation. A statement that names its rows by a criteria (`update`, `delete`, `softDelete` of a
 * repository or a query builder) hands it no record, and appends nothing.
 *
 * TypeORM starts the listeners of a write together, every subscriber's, and awaits them together. An append made there
 * would open its savepoint on the write's query runner while other listeners still send statements on it, and undoing
 * a failed append would undo theirs too. So in a transaction a listener only queues the change on the runner, and the
 * queued changes are appended when the transaction commits, before its `COMMIT`, once every listener of its writes has
 * ended: one at a time, in the order of the writes, each through a savepoint of its own. A rollback drops the changes
 * of the writes it undoes, whether it undoes the transaction or a savepoint of it. A write in no transaction is told
 * of at once.
 *
 * A write of any other table costs a lookup by table name, and a write of one of these types with no consumer
 * registered for the event and no policy bound costs that check more: nothing is read or written. A transaction costs
 * the count, in memory, of the changes queued when each of its levels opened.
 */
@Injectable()
export class RecordChangeSubscriber implements EntitySubscriberInterface<ObjectLiteral> {
	/** The changes queued on each query runner's transaction, appended when it commits. */
	private readonly queued = new WeakMap<QueryRunner, IQueuedChange[]>();

	/**
	 * For each level open on a query runner, the transaction then each savepoint of it, how many changes were queued
	 * when it opened.
	 */
	private readonly levels = new WeakMap<QueryRunner, number[]>();

	/** The append last queued on each query runner outside a transaction (see {@link inTurn}). */
	private readonly turns = new WeakMap<QueryRunner, Promise<void>>();

	constructor(
		private readonly outbox: EventOutboxService,
		private readonly gate: RecordChangeEventsGate,
		@Optional() dataSource?: DataSource
	) {
		this.subscribeTo(dataSource);
	}

	/**
	 * Listens to the writes of a data source. TypeORM writes under both `DB_ORM` settings, so it always listens.
	 *
	 * @param dataSource The data source.
	 */
	subscribeTo(dataSource: DataSource | undefined): void {
		const subscribers = dataSource?.subscribers;
		if (!Array.isArray(subscribers) || subscribers.includes(this)) {
			return;
		}
		subscribers.push(this);
	}

	async afterInsert(event: InsertEvent<ObjectLiteral>): Promise<void> {
		const type = this.gate.watchedTypeOf(event.metadata?.tableName);
		if (!type || !event.entity) {
			return;
		}
		const record = recordAsWritten(event.entity, idRow(event.entityId));
		await this.record(event.manager, { type, action: RecordChangeAction.CREATED, record, changedFields: [] });
	}

	async afterUpdate(event: UpdateEvent<ObjectLiteral>): Promise<void> {
		const type = this.gate.watchedTypeOf(event.metadata?.tableName);
		// A statement-level update loads no row, so it names no record.
		if (!type || !event.databaseEntity) {
			return;
		}
		const changed = recordChangedFields(fieldsChangedBy(event));
		if (changed.length === 0) {
			return;
		}
		const record = recordAsWritten(event.databaseEntity, event.entity);
		await this.record(event.manager, recordUpdate(type, record, changed));
	}

	async afterRemove(event: RemoveEvent<ObjectLiteral>): Promise<void> {
		await this.recordDeletion(event);
	}

	async afterSoftRemove(event: SoftRemoveEvent<ObjectLiteral>): Promise<void> {
		await this.recordDeletion(event);
	}

	async afterRecover(event: RecoverEvent<ObjectLiteral>): Promise<void> {
		const type = this.gate.watchedTypeOf(event.metadata?.tableName);
		if (!type || !event.entity) {
			return;
		}
		await this.record(event.manager, recordRestoration(type, removedRecordOf(event)));
	}

	/** Notes how many changes were queued on the runner when a level opened: its transaction, or a savepoint of it. */
	afterTransactionStart(event: TransactionStartEvent): void {
		const runner = event.queryRunner;
		const levels = this.levels.get(runner) ?? [];
		levels.push(this.queued.get(runner)?.length ?? 0);
		this.levels.set(runner, levels);
	}

	/**
	 * Appends the changes queued on the runner when its transaction commits, before the `COMMIT`: every listener of its
	 * writes has ended by then. A savepoint released appends nothing yet, and its changes stay queued, now the
	 * transaction's.
	 */
	beforeTransactionCommit(event: TransactionCommitEvent): Promise<void> | void {
		const runner = event.queryRunner;
		const releasesSavepoint = (this.levels.get(runner)?.length ?? 0) > 1;
		if (releasesSavepoint || !this.queued.has(runner)) {
			return;
		}
		return this.appendQueued(runner);
	}

	/**
	 * Closes the level committed. Once the transaction has committed, it also ends what a runner's appends kept of a
	 * failure that ended a transaction (see {@link inTurn}).
	 */
	afterTransactionCommit(event: TransactionCommitEvent): void {
		const runner = event.queryRunner;
		this.levels.get(runner)?.pop();
		if (!runner.isTransactionActive) {
			this.forget(runner);
		}
	}

	/**
	 * Drops the changes of the writes a rollback undid: those queued since the level it rolled back opened, the whole
	 * transaction or a savepoint of it. Once the transaction is rolled back, it also ends what a runner's appends kept
	 * of a failure that ended its transaction (see {@link inTurn}): the runner's next transaction appends anew.
	 */
	afterTransactionRollback(event: TransactionRollbackEvent): void {
		const runner = event.queryRunner;
		// A level opened before this subscriber listened is not known: its rollback drops every change queued.
		const queuedWhenOpened = this.levels.get(runner)?.pop() ?? 0;
		const queue = this.queued.get(runner);
		if (queue) {
			queue.length = Math.min(queue.length, queuedWhenOpened);
			if (queue.length === 0) {
				this.queued.delete(runner);
			}
		}
		if (!runner.isTransactionActive) {
			this.forget(runner);
		}
	}

	private async recordDeletion(event: RemoveEvent<ObjectLiteral>): Promise<void> {
		const type = this.gate.watchedTypeOf(event.metadata?.tableName);
		// A statement-level delete hands over no entity.
		if (!type || !event.entity) {
			return;
		}
		const record = removedRecordOf(event);
		await this.record(event.manager, { type, action: RecordChangeAction.DELETED, record, changedFields: [] });
	}

	/**
	 * Tells of a change. In a transaction it is only queued on the query runner, with no query, and appended when the
	 * transaction commits (see {@link beforeTransactionCommit}).
	 *
	 * In no transaction, its event is appended at once when something wants it, after the appends already queued on
	 * its query runner. The turn is taken before the gate is asked, while the write's listeners are being started: a
	 * change queued behind a failure that ended the transaction then fails with it, however late the policy answers.
	 */
	private async record(manager: EntityManager, change: IRecordChange): Promise<void> {
		const runner = manager.queryRunner;
		if (runner?.isTransactionActive) {
			this.enqueue(runner, { manager, change });
			return;
		}
		await this.inTurn(runner, () => this.appendIfWanted(manager, change));
	}

	private enqueue(runner: QueryRunner, queued: IQueuedChange): void {
		const queue = this.queued.get(runner);
		if (queue) {
			queue.push(queued);
			return;
		}
		this.queued.set(runner, [queued]);
	}

	/**
	 * Appends the changes queued on a runner, one at a time, in the order they were queued, each when something wants
	 * it. The queue is taken before the first append, so the savepoints of the appends find none. An append whose
	 * failure ended the transaction fails the commit, and the changes behind it are not appended.
	 */
	private async appendQueued(runner: QueryRunner): Promise<void> {
		const queue = this.queued.get(runner) ?? [];
		this.queued.delete(runner);
		for (const { manager, change } of queue) {
			await this.appendIfWanted(manager, change);
		}
	}

	private forget(runner: QueryRunner): void {
		this.queued.delete(runner);
		this.levels.delete(runner);
		this.turns.delete(runner);
	}

	private async appendIfWanted(manager: EntityManager, change: IRecordChange): Promise<void> {
		const input = await this.gate.outboxInputFor(change);
		if (!input) {
			return;
		}
		await this.append(manager, input);
	}

	/**
	 * Runs an append made in no transaction once the ones queued before it on the same query runner have ended. TypeORM
	 * runs the listeners of a batch write together, while the save of each append opens a transaction of its own on the
	 * runner: two at once would write in one.
	 *
	 * An append that failed alone lets the next one run. One whose failure ended the transaction fails the appends
	 * queued behind it with that failure, so they fail their writes rather than run, and commit, outside it.
	 */
	private inTurn(runner: QueryRunner | undefined, append: () => Promise<void>): Promise<void> {
		if (!runner) {
			return append();
		}
		const previous = this.turns.get(runner) ?? Promise.resolve();
		const turn = previous.then(append);
		this.turns.set(runner, tailAfter(turn));
		return turn;
	}

	/**
	 * Appends through a savepoint when the write runs in a transaction, so the event commits with the write and an
	 * append that fails is undone alone.
	 */
	private async append(manager: EntityManager, input: IOutboxWriteInput): Promise<void> {
		try {
			if (manager.queryRunner?.isTransactionActive) {
				await manager.transaction((savepoint) => this.outbox.append(savepoint, input));
				return;
			}
			await this.outbox.append(manager, input);
		} catch (error) {
			this.gate.appendFailed(input, error);
		}
	}
}

/**
 * What the next append on a runner waits for: the end of this one, which rejects only with a failure that ended the
 * transaction. That rejection is marked handled, so it is no unhandled rejection when nothing is queued behind it.
 */
function tailAfter(turn: Promise<void>): Promise<void> {
	const tail = turn.catch(keepIfTransactionEnded);
	tail.catch(() => undefined);
	return tail;
}

function keepIfTransactionEnded(error: unknown): void {
	if (endsTransaction(error)) {
		throw error;
	}
}

/**
 * The record as a write left it: the stored row with the written values over it, a value left undefined keeping
 * the stored one.
 */
function recordAsWritten(...sources: Array<ObjectLiteral | null | undefined>): RecordRow {
	const record: RecordRow = {};
	for (const source of sources) {
		for (const [field, value] of Object.entries(source ?? {})) {
			if (value !== undefined) {
				record[field] = value;
			}
		}
	}
	return record;
}

/** A removed record: TypeORM clears the entity's id once it is removed, and keeps it on the event. */
function removedRecordOf(event: RemoveEvent<ObjectLiteral>): RecordRow {
	return recordAsWritten(event.databaseEntity, event.entity, idRow(event.entityId));
}

/** The id an event names, which TypeORM gives as the value itself for a single primary column. */
function idRow(entityId: unknown): ObjectLiteral | undefined {
	if (typeof entityId === 'string') {
		return { id: entityId };
	}
	if (entityId && typeof entityId === 'object') {
		return { id: (entityId as ObjectLiteral).id };
	}
	return undefined;
}

/**
 * The fields an update changed: its columns, and the id column of each relation it changed that this table holds.
 * Collections are left out, as MikroORM reports none in an update.
 */
function fieldsChangedBy(event: UpdateEvent<ObjectLiteral>): string[] {
	const columns = event.updatedColumns.map((column) => column.propertyName);
	const ownedRelations = event.updatedRelations.filter(
		(relation) => relation.isManyToOne || relation.isOneToOneOwner
	);
	const joinColumns = ownedRelations.flatMap((relation) => relation.joinColumns.map((column) => column.propertyName));
	return [...columns, ...joinColumns];
}
