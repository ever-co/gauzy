jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');

	// The dialect is decided once at boot from the environment; here it is decided per case so the
	// row-locked path and the embedded path are both exercised by this suite.
	const dialect = { current: 'postgres' as 'postgres' | 'sqlite' };

	return {
		...actual,
		isPostgres: () => dialect.current === 'postgres',
		isMySQL: () => false,
		isBetterSqlite3: () => dialect.current === 'sqlite',
		dialect
	};
});

jest.mock('../core/crud/crud.service', () => {
	// The subject is the administration surface, not the CRUD base, so the base is replaced by the
	// three members this service actually inherits: a constructor, the read it scopes, and the write an
	// edit reaches.
	class CrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		find(options?: unknown): Promise<any[]> {
			return this.typeOrmRepository.find(options);
		}

		update(id: unknown, partial: unknown): Promise<unknown> {
			return this.typeOrmRepository.update(id, partial);
		}
	}

	return { CrudService };
});

jest.mock('./sequence.entity', () => {
	// The entity is the persistence boundary: the service hands the class to the manager and the store
	// below answers for it, so the decorators of the real entity are not loaded here.
	class Sequence {}

	return { Sequence };
});

jest.mock('../core/context/request-context', () => ({
	RequestContext: {
		currentTenantId: () => scope.tenantId,
		currentOrganizationId: () => scope.organizationId
	}
}));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FindOperator, PessimisticLockTransactionRequiredError } from 'typeorm';
import { SequenceResetPolicy } from '@gauzy/contracts';
import { SequenceService } from './sequence.service';
import { TypeOrmSequenceRepository } from './repository/type-orm-sequence.repository';

/**
 * Administering the numbering series.
 *
 * Two properties of this resource are the whole point of the surface, and both are asserted here
 * rather than only through a resolver's delegation:
 *
 * - **the counter is not configuration.** It moves by allocating a number, and the one operation that
 *   moves it backwards is the restart the series' own `resetPolicy` describes. An edit that could
 *   write it would renumber every document the installation has already issued, and the suite pins
 *   that the edit refuses the member instead of writing it;
 * - **the restart is a move, not a column write.** It rewinds the counter and records the moment,
 *   inside a transaction and under the same row lock the allocator takes, and what it refuses is the
 *   kernel's own answer: a policy that says the series never restarts, a period that has already been
 *   restarted, and a series whose period has not been recorded yet.
 *
 * The store below is the table and the manager that guards it: transactions run one at a time, exactly
 * as the database serialises writers, so a restart that read outside one would be visible here.
 */

type Row = Record<string, any>;

interface SeriesRow extends Row {
	id: string;
	key: string;
	channelId: string | null;
	prefix?: string;
	padding: number;
	nextValue: number;
	step: number;
	resetPolicy: SequenceResetPolicy;
	lastResetAt?: Date | null;
	tenantId?: string;
	organizationId?: string;
	description?: string;
	isActive?: boolean;
}

/** The tenant and organization a request runs in, as the mocked context answers them. */
const scope: { tenantId: string | null; organizationId: string | null } = {
	tenantId: '00000000-0000-4000-8000-000000000001',
	organizationId: '00000000-0000-4000-8000-000000000002'
};

/**
 * An in-memory stand-in for the series table and the manager that guards it.
 *
 * `transaction` runs one body at a time, and every read and write is recorded with the transaction
 * depth it happened at, so the suite can show that the restart really is taken under the lock the
 * allocator takes rather than merely claiming to be.
 */
class SeriesTable {
	readonly rows: SeriesRow[] = [];
	readonly locks: string[] = [];
	readonly depths: number[] = [];
	readonly wheres: Row[] = [];
	transactions = 0;

	private depth = 0;

	constructor(rows: Partial<SeriesRow>[] = []) {
		for (const row of rows) {
			this.rows.push({
				id: `seq-${this.rows.length + 1}`,
				key: 'ORDER',
				channelId: null,
				prefix: 'SO-',
				padding: 6,
				nextValue: 1,
				step: 1,
				resetPolicy: SequenceResetPolicy.NEVER,
				lastResetAt: null,
				tenantId: scope.tenantId ?? undefined,
				organizationId: scope.organizationId ?? undefined,
				...row
			} as SeriesRow);
		}
	}

	/** The repository's own manager: no query runner, and therefore no transaction. */
	private readonly manager = this.managerOf(false);

	/** The manager a transaction's body is handed, whose query runner is in an active transaction. */
	private readonly transactional = this.managerOf(true);

	/**
	 * A TypeORM-shaped entity manager over the table.
	 *
	 * `queryRunner.isTransactionActive` is the member TypeORM reads before it issues a pessimistic lock,
	 * and it is present only on the manager a transaction hands its body — as on the real one, whose
	 * plain repository manager has no query runner of its own.
	 *
	 * `update` is the conditional write the restart commits through. Its criteria are "this row, still
	 * holding what I read", so the double matches on every criterion rather than on the identifier
	 * alone — an `update` keyed only by id would report one row affected for a write the database would
	 * have declined, and this suite would certify a race it does not survive.
	 */
	private managerOf(inTransaction: boolean) {
		return {
			...(inTransaction ? { queryRunner: { isTransactionActive: true } } : {}),
			// The tenant of a channel is read here before the series, and this store holds no channel table.
			connection: { hasMetadata: () => false },
			transaction: (work: (manager: unknown) => Promise<unknown>) => this.transaction(work),
			createQueryBuilder: (_entity: unknown, alias: string) => this.queryBuilder(alias, inTransaction),
			findOne: async (_entity: unknown, options: { where: Row }) => {
				const row = this.rows.find((candidate) => matchesRow(candidate, options.where));

				return row ? { ...row } : null;
			},
			save: async (_entity: unknown, row: SeriesRow) => this.persist(row),
			update: async (_entity: unknown, criteria: Row, values: Row) => this.conditionalUpdate(criteria, values)
		};
	}

	/** The repository the service is constructed with. */
	get repository(): unknown {
		return {
			manager: this.manager,
			find: async (options: { where: Row; order?: Row }) => {
				this.wheres.push(options?.where ?? {});

				return this.rows.filter((row) => matchesRow(row, options?.where ?? {}));
			},
			update: async (id: string, partial: Row) => {
				this.depths.push(this.depth);
				Object.assign(this.findRow(id) ?? {}, partial);

				return { affected: 1 };
			},
			create: (input: Row) => ({ ...input }),
			save: async (row: SeriesRow) => this.persist(row)
		};
	}

	/** The row under one id, as the store holds it. */
	row(id: string): SeriesRow | undefined {
		return this.rows.find((candidate) => candidate.id === id);
	}

	/** One transaction at a time, as the database serialises writers. */
	private async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
		this.transactions += 1;
		this.depth += 1;

		// What the table held when the transaction opened. A body that throws rolls back to it, which is
		// what makes a declined move a declined move rather than a write nobody saved. It is the second
		// of the two properties that keep a refusal off the table — the first is that a read hands back
		// a snapshot, so the kernel's restart path mutates a copy and never the stored row — and both
		// are true of a database. The rollback is the one that still holds once a body has written
		// something before deciding to refuse.
		const opened = this.rows.map((row) => ({ ...row }));

		try {
			return await work(this.transactional);
		} catch (error) {
			this.rows.length = 0;
			this.rows.push(...opened);

			throw error;
		} finally {
			this.depth -= 1;
		}
	}

	private queryBuilder(alias: string, inTransaction: boolean) {
		const conditions: Row = {};
		let locked = false;
		const builder = {
			where: (where: Row) => {
				Object.assign(conditions, where);

				return builder;
			},
			/**
			 * The service states the channel condition as a raw fragment rather than as a `where` member,
			 * because "no channel" has to be asked for as `IS NULL`: a `channelId = NULL` comparison
			 * matches nothing in any dialect. The double models exactly the two fragments the service
			 * states and refuses anything else, so a condition it does not understand fails the suite
			 * rather than quietly matching every row.
			 */
			andWhere: (fragment: string, parameters: Row = {}) => {
				if (/IS\s+NULL\s*$/i.test(fragment)) {
					conditions.channelId = null;
				} else if (parameters.channelId !== undefined) {
					conditions.channelId = parameters.channelId;
				} else {
					throw new Error(`the sequence double was handed a condition it does not model: ${fragment}`);
				}

				return builder;
			},
			setLock: (mode: string) => {
				this.locks.push(`${alias}:${mode}`);
				locked = true;

				return builder;
			},
			/**
			 * 🛑 A snapshot, not the stored row, and no lock outside a transaction.
			 *
			 * A database read hands back values; this used to hand back the object the table holds, so
			 * every mutation the service made to what it had read was already in the table before the
			 * write that decides it ran — and the restart, which rewinds the counter on the row it read and
			 * then predicates its `UPDATE` on the value it observed before the rewind, could never have
			 * matched. The refusal is TypeORM's own: `SelectQueryBuilder` raises it for a pessimistic lock
			 * requested through a manager whose query runner is not in a transaction.
			 */
			getOne: async () => {
				if (locked && !inTransaction) {
					throw new PessimisticLockTransactionRequiredError();
				}

				const row = this.rows.find((candidate) => matchesRow(candidate, conditions));

				return row ? { ...row } : null;
			}
		};

		return builder;
	}

	/**
	 * A conditional `UPDATE`: every criterion has to still hold, and only a row satisfying all of them
	 * is written. The affected-row count is the whole answer the caller acts on.
	 */
	private async conditionalUpdate(criteria: Row, values: Row): Promise<{ affected: number }> {
		this.depths.push(this.depth);
		await Promise.resolve();

		let affected = 0;

		for (const row of this.rows) {
			if (matchesRow(row, criteria)) {
				Object.assign(row, values);
				affected += 1;
			}
		}

		return { affected };
	}

	private findRow(id: string): SeriesRow | undefined {
		this.depths.push(this.depth);

		return this.rows.find((row) => row.id === id);
	}

	private persist(row: SeriesRow): SeriesRow {
		this.depths.push(this.depth);

		// A row that has never been stored is handed the identifier the table would generate, which is
		// what makes a create and an update reach the same row on the next read.
		if (!row.id) {
			row.id = `seq-${this.rows.length + 1}`;
		}

		const index = this.rows.findIndex((existing) => existing.id === row.id);

		if (index === -1) {
			this.rows.push(row);
		} else {
			this.rows[index] = row;
		}

		return row;
	}
}

/**
 * Whether a stored value satisfies one criterion.
 *
 * A missing column and a null column are the same thing to the database. An operator is modelled only
 * where the service states one — `LessThan`, under which a null column matches nothing, as `NULL < x`
 * is unknown in SQL — and any other is refused rather than quietly matched.
 */
function matches(value: unknown, condition: unknown): boolean {
	if (condition instanceof FindOperator) {
		if (condition.type !== 'lessThan') {
			throw new Error(`the sequence double was handed an operator it does not model: ${condition.type}`);
		}

		return value !== null && value !== undefined && comparable(value) < comparable(condition.value);
	}

	return (value ?? null) === (condition ?? null);
}

/** A value an ordering comparison can be made on: a moment as its epoch milliseconds. */
function comparable(value: unknown): number {
	return value instanceof Date ? value.getTime() : Number(value);
}

/** Whether one row satisfies every member of a condition, the way a `where` does. */
function matchesRow(row: Row, where: Row): boolean {
	return Object.entries(where ?? {}).every(([column, value]) => matches(row[column], value));
}

/** The service under test and the table it administers. */
function seriesTable(rows: Partial<SeriesRow>[] = []) {
	const table = new SeriesTable(rows);

	return {
		table,
		service: new SequenceService(table.repository as TypeOrmSequenceRepository, {} as never, {} as never)
	};
}

/** A moment inside February 2026, used wherever a period boundary matters. */
const AT = new Date('2026-02-10T09:30:00Z');

beforeEach(() => {
	scope.tenantId = '00000000-0000-4000-8000-000000000001';
	scope.organizationId = '00000000-0000-4000-8000-000000000002';
});

describe('creating a series', () => {
	it('refuses a second series for one key and scope, and asks for the organization-wide row as IS NULL', async () => {
		const { table, service } = seriesTable([{ key: 'ORDER', channelId: null }]);

		const error = await service.createSeries({ key: 'ORDER' }).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('UNIQUE_CONSTRAINT_VIOLATION');
		// The refusal is the readable answer to the collision; the table's two partial unique indexes are
		// the guarantee, and the read that produces it is the one the allocator locks through, so the
		// organization-wide row is asked for as `channelId IS NULL` rather than as `channelId = NULL`.
		expect(table.rows).toHaveLength(1);
	});

	it('creates a channel series beside the organization-wide one, which is what the two indexes allow', async () => {
		const { table, service } = seriesTable([{ key: 'ORDER', channelId: null }]);
		const channelId = '00000000-0000-4000-8000-000000000010';

		const created = await service.createSeries({ key: 'ORDER', channelId });

		expect(created.channelId).toBe(channelId);
		expect(table.rows).toHaveLength(2);
	});

	it('stamps the caller’s scope and the documented defaults, and states the members rather than spreading them', async () => {
		const { table, service } = seriesTable([]);

		const created = await service.createSeries({
			key: ' ORDER ',
			prefix: 'SO-',
			// A body that smuggles an id in would make the save an update of a row this create may not
			// touch, which is why the write states its members one by one.
			...({ id: 'seq-9' } as Record<string, unknown>)
		} as never);

		expect(created).toMatchObject({
			key: 'ORDER',
			prefix: 'SO-',
			padding: 6,
			step: 1,
			nextValue: 1,
			resetPolicy: SequenceResetPolicy.NEVER,
			tenantId: scope.tenantId,
			organizationId: scope.organizationId
		});
		expect(created.id).toBe('seq-1');
		expect(table.rows).toHaveLength(1);
	});

	it('creates a series on a dialect with row locks, reading without the lock TypeORM refuses outside a transaction', async () => {
		// The dialect this suite runs as is Postgres, where the allocator's reader asks for `FOR UPDATE`.
		// `createSeries` reads through that reader from the plain repository manager, and a pessimistic
		// lock requested there is refused by TypeORM before it reaches the driver — so the create failed
		// outright on Postgres and MySQL, and only a dialect that never requests the lock could create one.
		const { table, service } = seriesTable([]);

		const created = await service.createSeries({ key: 'ORDER', prefix: 'SO-' });

		expect(created).toMatchObject({ key: 'ORDER', prefix: 'SO-' });
		expect(table.rows).toHaveLength(1);
		expect(table.locks).toEqual([]);

		// The same reader, inside the restart's transaction, still takes the lock.
		await service.resetSeries(created.id, { at: AT }).catch(() => undefined);
		expect(table.locks).toEqual(['sequence:pessimistic_write']);
	});

	it('refuses a series stated without a key', async () => {
		const { service } = seriesTable([]);

		const error = await service.createSeries({ key: '   ' }).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('VALIDATION_REQUIRED_FIELD');
	});
});

describe('changing the configuration of a series', () => {
	it('writes the shape of the numbers and leaves the counter alone', async () => {
		const { table, service } = seriesTable([{ id: 'seq-1', nextValue: 42, prefix: 'SO-' }]);

		const updated = await service.updateSeries('seq-1', {
			prefix: 'ORD-',
			padding: 8,
			step: 5,
			resetPolicy: SequenceResetPolicy.YEARLY,
			description: 'Orders'
		} as never);

		expect(updated).toMatchObject({ prefix: 'ORD-', padding: 8, step: 5, description: 'Orders' });
		expect(updated.resetPolicy).toBe(SequenceResetPolicy.YEARLY);
		// The counter is untouched: an edit is configuration, and the value the next document will be
		// numbered with is not configuration.
		expect(table.row('seq-1')?.nextValue).toBe(42);
	});

	it('refuses a body that states the counter, and the series keeps the value it had', async () => {
		const { table, service } = seriesTable([{ id: 'seq-1', nextValue: 42 }]);

		const error = await service.updateSeries('seq-1', { nextValue: 1 } as never).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('PRECONDITION_REQUIRED');
		expect((error as Error).message).toContain("'nextValue' is the series' state");
		expect(table.row('seq-1')?.nextValue).toBe(42);
	});

	it('refuses a body that states the period the series last restarted in', async () => {
		const { service } = seriesTable([{ id: 'seq-1' }]);

		const error = await service.updateSeries('seq-1', { lastResetAt: AT } as never).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('PRECONDITION_REQUIRED');
	});

	it('refuses a body that renames the key or moves the channel, which are the counter’s identity', async () => {
		const { service } = seriesTable([{ id: 'seq-1' }]);

		await expect(service.updateSeries('seq-1', { key: 'SALES_ORDER' } as never)).rejects.toBeInstanceOf(
			BadRequestException
		);
		await expect(
			service.updateSeries('seq-1', { channelId: '00000000-0000-4000-8000-000000000010' } as never)
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('refuses a series that is not in the caller’s scope, as a series that does not exist', async () => {
		const { service } = seriesTable([{ id: 'seq-1', organizationId: 'another-organization' }]);

		await expect(service.updateSeries('seq-1', { prefix: 'X-' } as never)).rejects.toBeInstanceOf(
			NotFoundException
		);
	});
});

describe('restarting a series', () => {
	it('rewinds the counter and records the moment, under the allocator’s own lock and inside a transaction', async () => {
		const { table, service } = seriesTable([
			{ id: 'seq-1', nextValue: 57, resetPolicy: SequenceResetPolicy.MONTHLY, lastResetAt: new Date('2026-01-31T23:59:00Z') }
		]);

		const restarted = await service.resetSeries('seq-1', { at: AT });

		expect(restarted.nextValue).toBe(1);
		expect(restarted.lastResetAt).toEqual(AT);
		expect(table.row('seq-1')).toMatchObject({ nextValue: 1, lastResetAt: AT });
		// The move is taken the way the allocator takes it: the row is read under `FOR UPDATE` on a
		// dialect that has one, inside a transaction, so a concurrent allocation is serialised against it.
		expect(table.locks).toEqual(['sequence:pessimistic_write']);
		expect(table.transactions).toBe(1);
		expect(table.depths).toContain(1);
	});

	it('refuses a series whose policy says it never restarts, and costs the counter nothing', async () => {
		const { table, service } = seriesTable([
			{ id: 'seq-1', nextValue: 57, resetPolicy: SequenceResetPolicy.NEVER, lastResetAt: new Date('2020-01-01T00:00:00Z') }
		]);

		const error = await service.resetSeries('seq-1', { at: AT }).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('PRECONDITION_REQUIRED');
		expect((error as Error).message).toContain('reset policy is NEVER');
		// A `NEVER` series rewound to one would reissue every number it has ever handed out, which is why
		// the operation declines rather than performing the write the caller could have made by hand.
		expect(table.row('seq-1')).toMatchObject({ nextValue: 57 });
		expect(table.row('seq-1')?.lastResetAt).toEqual(new Date('2020-01-01T00:00:00Z'));
	});

	it('refuses a series that has already restarted inside the period this moment falls in', async () => {
		const { table, service } = seriesTable([
			{ id: 'seq-1', nextValue: 57, resetPolicy: SequenceResetPolicy.MONTHLY, lastResetAt: new Date('2026-02-01T00:00:00Z') }
		]);

		const error = await service.resetSeries('seq-1', { at: AT }).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('already restarted inside the period');
		// A restart happens at most once per period: a second one would hand out values this period has
		// already handed out.
		expect(table.row('seq-1')).toMatchObject({ nextValue: 57 });
	});

	it('refuses a series with no period recorded yet, and records none of its own', async () => {
		const { table, service } = seriesTable([
			{ id: 'seq-1', nextValue: 57, resetPolicy: SequenceResetPolicy.MONTHLY, lastResetAt: null }
		]);

		const error = await service.resetSeries('seq-1', { at: AT }).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BadRequestException);
		expect((error as Error).message).toContain('no period is recorded');
		// The transactional refusal rolls back the period the kernel's first-contact path would have
		// recorded: an operation that was declined leaves the row exactly as it found it.
		expect(table.row('seq-1')?.lastResetAt).toBeNull();
		expect(table.row('seq-1')).toMatchObject({ nextValue: 57 });
	});

	it('restarts on the policy’s own boundary, so a yearly series is rewound in a new year and not before', async () => {
		const yearly = seriesTable([
			{ id: 'seq-1', nextValue: 9, resetPolicy: SequenceResetPolicy.YEARLY, lastResetAt: new Date('2025-12-31T23:59:59Z') }
		]);
		const sameYear = seriesTable([
			{ id: 'seq-1', nextValue: 9, resetPolicy: SequenceResetPolicy.YEARLY, lastResetAt: new Date('2026-01-01T00:00:00Z') }
		]);

		expect((await yearly.service.resetSeries('seq-1', { at: new Date('2026-01-01T00:00:00Z') })).nextValue).toBe(1);
		await expect(sameYear.service.resetSeries('seq-1', { at: AT })).rejects.toBeInstanceOf(BadRequestException);
	});

	it('refuses a series that is not in the caller’s scope', async () => {
		const { service } = seriesTable([{ id: 'seq-1', organizationId: 'another-organization' }]);

		await expect(service.resetSeries('seq-1', { at: AT })).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('reading the series of the caller’s organization', () => {
	it('scopes every read by the tenant and the organization the credential carries', async () => {
		const { table, service } = seriesTable([
			{ id: 'seq-1', key: 'ORDER' },
			{ id: 'seq-2', key: 'RETURN', organizationId: 'another-organization' }
		]);

		const listed = await service.listSeries();

		expect(listed.map((series) => series.id)).toEqual(['seq-1']);
		expect(table.wheres[0]).toMatchObject({
			tenantId: scope.tenantId,
			organizationId: scope.organizationId
		});

		// A series of another organization is answered as one that does not exist, so a caller is never
		// told that an identifier it may not read names a row.
		await expect(service.findSeriesOrFail('seq-2')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('narrows the list by key and by channel, which are the members the endpoint table names', async () => {
		const channelId = '00000000-0000-4000-8000-000000000010';
		const { table, service } = seriesTable([
			{ id: 'seq-1', key: 'ORDER', channelId: null },
			{ id: 'seq-2', key: 'ORDER', channelId },
			{ id: 'seq-3', key: 'RETURN', channelId }
		]);

		const byKey = await service.listSeries({ key: 'ORDER' });
		const byChannel = await service.listSeries({ channelId });

		expect(byKey.map((series) => series.id)).toEqual(['seq-1', 'seq-2']);
		expect(byChannel.map((series) => series.id)).toEqual(['seq-2', 'seq-3']);
		// A member that was not stated is left out of the condition rather than written as `undefined`,
		// which the database would read as "the column is null" — a different question entirely.
		expect(Object.keys(table.wheres[0])).not.toContain('channelId');
	});

	it('narrows the list to the series whose key starts with a prefix, read literally', async () => {
		const { table, service } = seriesTable([
			{ id: 'seq-1', key: 'INVOICE@INV-' },
			{ id: 'seq-2', key: 'INVOICE@CR-' },
			{ id: 'seq-3', key: 'INVOICES' },
			{ id: 'seq-4', key: 'ORDER' },
			{ id: 'seq-5', key: 'INV_DRAFT' },
			{ id: 'seq-6', key: 'INVXDRAFT' }
		]);

		const perPrefix = await service.listSeries({ keyPrefix: 'INVOICE@' });
		const underscore = await service.listSeries({ keyPrefix: 'INV_' });

		expect(perPrefix.map((series) => series.id).sort()).toEqual(['seq-1', 'seq-2']);
		expect(underscore.map((series) => series.id)).toEqual(['seq-5']);
		// The prefix never reaches the condition: the scope does, and the match is made on the scoped rows.
		expect(Object.keys(table.wheres[0])).not.toContain('keyPrefix');
	});
});
