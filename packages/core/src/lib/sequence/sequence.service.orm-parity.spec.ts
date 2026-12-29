// The dialect the row lock depends on is stated per case; every other case keeps the configured one.
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');

	return {
		...actual,
		isPostgres: jest.fn(actual.isPostgres),
		isMySQL: jest.fn(actual.isMySQL)
	};
});

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource, EntitySchema, SelectQueryBuilder } from 'typeorm';
import {
	EntityCaseNamingStrategy,
	EntityManager as MikroOrmEntityManager,
	EntitySchema as MikroOrmEntitySchema,
	LockMode,
	MikroORM,
	RequestContext as MikroOrmRequestContext,
	Type
} from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import * as gauzyConfig from '@gauzy/config';
import { ID, RolesEnum, SequenceResetPolicy } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { MikroOrmBaseEntityRepository } from '../core/repository/mikro-orm-base-entity.repository';
import { MultiORMEnum } from '../core/utils';
import { Sequence } from './sequence.entity';
import { SequenceService } from './sequence.service';

/**
 * Numbering a document from a series on each ORM, against a real in-memory SQLite database.
 *
 * The series' columns are `@MultiORMColumn`s, which register with the active ORM alone, so under
 * `DB_ORM=mikro-orm` TypeORM knows `Sequence` as a skeleton. `SequenceService` was written on the TypeORM
 * repository — the lookup, the locked read, the compare-and-swap that moves the counter, the restart, the
 * insert that creates a series and the read-back — so on that ORM no document could be numbered at all.
 *
 * Every case runs once per ORM, and each run is handed the other ORM's repository as an object that fails
 * the case the moment it is touched. The MikroORM run is the one that failed: its first lookup reached
 * TypeORM. The TypeORM run is the control, and pins that the TypeORM arm answers what it always did.
 *
 * What is proved on both is the allocation's own guarantee: the counter moves only from the value the
 * allocator read (`02fc2c75cf`), so an allocation whose series moved underneath it writes nothing and reads
 * again rather than handing out a number twice; and a restart is stamped at the whole second
 * (`ca5fa012c6`), so MySQL cannot round it into the next period.
 *
 * The MikroORM store is mapped the way production maps the entity: `tenantId` and `organizationId` are
 * `relationId` mirrors MikroORM does not persist, beside the relations that own their columns, and the
 * manager refuses work outside a request context (`allowGlobalContext: false`), which is where a seed run
 * or a job allocates.
 */

type Row = Record<string, any>;

const isPostgresMock = gauzyConfig.isPostgres as unknown as jest.Mock;
const isMySQLMock = gauzyConfig.isMySQL as unknown as jest.Mock;
const actualConfig = jest.requireActual('@gauzy/config') as typeof gauzyConfig;

const CHANNEL = '6b1e0f2a-0000-4000-8000-00000000000b';
const OTHER_CHANNEL = '6b1e0f2a-0000-4000-8000-00000000000c';
const ZERO = '00000000-0000-0000-0000-000000000000';

/** The table, as the SQLite migration shapes it, with its two partial unique indexes. */
const SEQUENCE_TABLE_DDL: readonly string[] = [
	`CREATE TABLE "sequence" (
		"id" varchar PRIMARY KEY NOT NULL,
		"createdAt" datetime NOT NULL DEFAULT (datetime('now')),
		"updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
		"deletedAt" datetime,
		"isActive" boolean DEFAULT (1),
		"isArchived" boolean DEFAULT (0),
		"tenantId" varchar,
		"organizationId" varchar,
		"key" varchar NOT NULL,
		"prefix" varchar,
		"padding" integer NOT NULL DEFAULT (1),
		"nextValue" integer NOT NULL DEFAULT (1),
		"step" integer NOT NULL DEFAULT (1),
		"resetPolicy" varchar NOT NULL DEFAULT ('NEVER'),
		"lastResetAt" datetime,
		"description" varchar,
		"channelId" varchar
	)`,
	`CREATE UNIQUE INDEX "UQ_sequence_org_key_no_channel" ON "sequence" (COALESCE("organizationId", '${ZERO}'), "key") WHERE "channelId" IS NULL AND "deletedAt" IS NULL`,
	`CREATE UNIQUE INDEX "UQ_sequence_org_channel_key" ON "sequence" (COALESCE("organizationId", '${ZERO}'), "channelId", "key") WHERE "channelId" IS NOT NULL AND "deletedAt" IS NULL`
];

/** `target` binds the schema to the real class, so the service's `createQueryBuilder(Sequence, …)` resolves. */
const TypeOrmSequence = new EntitySchema<any>({
	name: 'Sequence',
	target: Sequence,
	tableName: 'sequence',
	columns: {
		id: { type: 'varchar', primary: true, generated: 'uuid' },
		createdAt: { type: 'datetime', createDate: true },
		updatedAt: { type: 'datetime', updateDate: true },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true },
		isActive: { type: 'boolean', nullable: true, default: true },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		key: { type: 'varchar' },
		prefix: { type: 'varchar', nullable: true },
		padding: { type: 'int', default: 1 },
		nextValue: { type: 'int', default: 1 },
		step: { type: 'int', default: 1 },
		resetPolicy: { type: 'varchar', default: SequenceResetPolicy.NEVER },
		lastResetAt: { type: 'datetime', nullable: true },
		description: { type: 'varchar', nullable: true },
		channelId: { type: 'varchar', nullable: true }
	}
});

/** A date as TypeORM's better-sqlite3 driver stores one — `YYYY-MM-DD HH:MM:SS.SSS`, in UTC — on both stores. */
class SqliteUtcDateType extends Type<Date | null, string | null> {
	convertToDatabaseValue(value: Date | string | number | null | undefined): string | null {
		return value === null || value === undefined ? null : new Date(value).toISOString().replace('T', ' ').replace('Z', '');
	}

	convertToJSValue(value: Date | string | number | null | undefined): Date | null {
		if (value === null || value === undefined) {
			return null;
		}

		if (value instanceof Date || typeof value === 'number') {
			return new Date(value);
		}

		return new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
	}

	getColumnType(): string {
		return 'datetime';
	}
}

const date = (nullable = true) => ({ type: new SqliteUtcDateType(), nullable });

/** A `relationId` mirror beside the many-to-one that owns its column, as the production mapping pairs them. */
const mirrored = (relation: string, entity: string) => ({
	[relation]: { kind: 'm:1', entity, joinColumn: `${relation}Id`, referenceColumnName: 'id', nullable: true },
	[`${relation}Id`]: { type: 'string', nullable: true, persist: false }
});

const MikroOrmTenant = new MikroOrmEntitySchema<any>({
	name: 'Tenant',
	tableName: 'tenant',
	properties: { id: { type: 'string', primary: true } } as any
});

const MikroOrmOrganization = new MikroOrmEntitySchema<any>({
	name: 'Organization',
	tableName: 'organization',
	properties: { id: { type: 'string', primary: true } } as any
});

const MikroOrmSequence = new MikroOrmEntitySchema<any>({
	name: 'Sequence',
	tableName: 'sequence',
	properties: {
		id: { type: 'string', primary: true },
		createdAt: date(false),
		updatedAt: date(false),
		deletedAt: date(),
		isActive: { type: 'boolean', nullable: true },
		isArchived: { type: 'boolean', nullable: true },
		...mirrored('tenant', 'Tenant'),
		...mirrored('organization', 'Organization'),
		key: { type: 'string' },
		prefix: { type: 'string', nullable: true },
		padding: { type: 'number' },
		nextValue: { type: 'number' },
		step: { type: 'number' },
		resetPolicy: { type: 'string' },
		lastResetAt: date(),
		description: { type: 'string', nullable: true },
		channelId: { type: 'string', nullable: true }
	} as any
});

/**
 * A collaborator the service must never reach here: any member it is asked for fails the case, except the members
 * `answered` states.
 */
function unreachable(name: string, answered: Record<string, unknown> = {}): any {
	return new Proxy(
		{},
		{
			get: (_target, property) => {
				if (Object.hasOwn(answered, property)) {
					return answered[property as string];
				}

				throw new Error(`The ${name} was reached (${String(property)}).`);
			}
		}
	);
}

interface ISeriesStore {
	service: SequenceService;
	/** The series rows as the table holds them, by key and channel. */
	rows(): Promise<Row[]>;
	/**
	 * Makes the next read of the series answer one number behind the table — the read of an allocator
	 * another allocation overtook between its read and its write — and counts every read after it.
	 */
	overtakeNextRead(): { reads(): number };
	/** The lock mode of every series read the configured ORM was asked for, in order. */
	locks(): Array<string | undefined>;
	/** Runs work in a transaction of the store's ORM, handing it that transaction's manager. */
	transaction<R>(work: (manager: any) => Promise<R>): Promise<R>;
	/**
	 * Runs work as one API request: under MikroORM, inside the request context its middleware opens, which a read
	 * through the CRUD base needs because the manager refuses work outside one.
	 */
	request<R>(work: () => Promise<R>): Promise<R>;
	close(): Promise<void>;
}

async function typeOrmSeriesStore(): Promise<ISeriesStore> {
	const dataSource = new DataSource({
		type: 'better-sqlite3',
		database: ':memory:',
		entities: [TypeOrmSequence],
		synchronize: false,
		logging: false,
		invalidWhereValuesBehavior: gauzyConfig.TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
	});

	await dataSource.initialize();

	for (const statement of SEQUENCE_TABLE_DDL) {
		await dataSource.query(statement);
	}

	const service = new SequenceService(
		dataSource.getRepository(Sequence) as any,
		unreachable('MikroORM sequence repository'),
		unreachable('idempotency service')
	);

	jest.spyOn(service, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);

	// The lock is recorded rather than taken: TypeORM refuses one on SQLite, and what is asserted is the
	// decision the service makes for a dialect that has one.
	const locks: Array<string | undefined> = [];
	const getOne = SelectQueryBuilder.prototype.getOne;

	jest.spyOn(SelectQueryBuilder.prototype, 'setLock').mockImplementation(function (this: any, mode: any) {
		this.__lock = mode;

		return this;
	});
	const reads = jest.spyOn(SelectQueryBuilder.prototype, 'getOne').mockImplementation(async function (this: any) {
		if (this.expressionMap?.mainAlias?.name === 'sequence') {
			locks.push(this.__lock);
		}

		return getOne.apply(this);
	});

	return {
		service,
		rows: () => dataSource.query(`SELECT * FROM "sequence" ORDER BY "key", "channelId"`),
		overtakeNextRead: () => {
			const before = reads.mock.calls.length;

			reads.mockImplementationOnce(async function (this: any) {
				const series = await getOne.apply(this);

				return series ? { ...series, nextValue: series.nextValue - 1 } : series;
			});

			return { reads: () => reads.mock.calls.length - before };
		},
		locks: () => locks,
		transaction: (work) => dataSource.transaction((manager) => work(manager)),
		request: (work) => work(),
		close: () => dataSource.destroy()
	};
}

async function mikroOrmSeriesStore(): Promise<ISeriesStore> {
	const orm = await MikroORM.init({
		driver: BetterSqliteDriver,
		dbName: ':memory:',
		entities: [MikroOrmTenant, MikroOrmOrganization, MikroOrmSequence],
		namingStrategy: EntityCaseNamingStrategy,
		forceUtcTimezone: true,
		allowGlobalContext: false,
		discovery: { warnWhenNoEntities: false }
	});
	const connection = orm.em.getConnection();

	for (const statement of SEQUENCE_TABLE_DDL) {
		await connection.execute(statement, [], 'run');
	}

	// The CRUD base reads the TypeORM metadata under either ORM, for its column checks and an update's version
	// column; answered as absent, it skips both.
	const service = new SequenceService(
		unreachable('TypeORM sequence repository', {
			metadata: undefined,
			// The tenant of a channel is read through TypeORM under either ORM, and this store holds no channel table.
			manager: { connection: { hasMetadata: () => false } }
		}),
		new MikroOrmBaseEntityRepository<any>(orm.em as any, 'Sequence') as any,
		unreachable('idempotency service')
	);

	jest.spyOn(service, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);

	// MikroORM's SQLite platform leaves a lock mode out of the statement, so the read runs as it would
	// and the mode it was asked for is recorded. The outer call is the service's; MikroORM re-enters
	// `findOne` on the fork a read without an identity map runs on, and that call is not counted.
	const locks: Array<string | undefined> = [];
	const findOne = MikroOrmEntityManager.prototype.findOne;
	let depth = 0;

	const reads = jest.spyOn(MikroOrmEntityManager.prototype, 'findOne').mockImplementation(async function (
		this: any,
		...args: any[]
	) {
		const outer = depth === 0;

		if (outer && args[0] === Sequence) {
			locks.push(args[2]?.lockMode === LockMode.PESSIMISTIC_WRITE ? 'pessimistic_write' : undefined);
		}

		depth += 1;

		try {
			return await (findOne as any).apply(this, args);
		} finally {
			depth -= 1;
		}
	});

	return {
		service,
		rows: () => connection.execute(`SELECT * FROM "sequence" ORDER BY "key", "channelId"`, [], 'all'),
		overtakeNextRead: () => {
			const before = reads.mock.calls.length;

			reads.mockImplementationOnce(async function (this: any, ...args: any[]) {
				depth += 1;

				try {
					const series = await (findOne as any).apply(this, args);

					return series ? { ...series, nextValue: series.nextValue - 1 } : series;
				} finally {
					depth -= 1;
				}
			});

			// The re-entrant call on the fork is one more call of the spy per read.
			return { reads: () => (reads.mock.calls.length - before) / 2 };
		},
		locks: () => locks,
		transaction: (work) => orm.em.fork().transactional((em) => work(em)),
		request: (work) => MikroOrmRequestContext.create(orm.em, work),
		close: () => orm.close(true)
	};
}

/** Acts as a signed-in caller of a tenant and organization, or outside any request (`null`). */
function actAs(tenantId: string | null, organizationId: string | null = null): void {
	jest
		.spyOn(RequestContext, 'currentUser')
		.mockReturnValue(tenantId ? ({ id: `user-of-${tenantId}`, tenantId, lastOrganizationId: organizationId } as never) : null);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId as never);
	jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(organizationId as never);
}

/** Acts as a signed-in tenant admin of a tenant, with no organization selected. */
function actAsTenantAdmin(tenantId: string, role: RolesEnum): void {
	actAs(tenantId, null);
	jest
		.spyOn(RequestContext, 'currentUser')
		.mockReturnValue({ id: `admin-of-${tenantId}`, tenantId, lastOrganizationId: null, role: { name: role } } as never);
}

/** The instant a stored `datetime` names: both stores keep TypeORM's zone-less UTC text. */
const instantOf = (stored: string | null): string | null => (stored ? `${stored.replace(' ', 'T')}Z` : null);

describe.each([
	[MultiORMEnum.TypeORM, typeOrmSeriesStore],
	[MultiORMEnum.MikroORM, mikroOrmSeriesStore]
] as const)('Numbering documents on %s, against a real SQLite store', (orm, createStore) => {
	let store: ISeriesStore;

	beforeEach(async () => {
		isPostgresMock.mockReturnValue(false);
		isMySQLMock.mockReturnValue(false);
		store = await createStore();
		actAs('tenant-a', 'org-a');
	});

	afterEach(async () => {
		await store?.close();
		jest.restoreAllMocks();
		isPostgresMock.mockImplementation(actualConfig.isPostgres);
		isMySQLMock.mockImplementation(actualConfig.isMySQL);
	});

	describe('allocating a number', () => {
		it('hands out one value per allocation, in order, and writes the counter to the row', async () => {
			await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });

			const numbers = [];

			for (let index = 0; index < 3; index += 1) {
				numbers.push((await store.service.allocate('ORDER')).formatted);
			}

			expect(numbers).toEqual(['SO-000001', 'SO-000002', 'SO-000003']);
			expect(await store.rows()).toMatchObject([
				{ key: 'ORDER', nextValue: 4, tenantId: 'tenant-a', organizationId: 'org-a', channelId: null }
			]);
		});

		it('never hands concurrent allocations one value twice, and advances the series by exactly what it handed out', async () => {
			await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });

			const settled = await Promise.allSettled([1, 2, 3, 4, 5].map(() => store.service.allocate('ORDER')));
			const values = settled
				.filter((outcome): outcome is PromiseFulfilledResult<any> => outcome.status === 'fulfilled')
				.map((outcome) => outcome.value.value as number)
				.sort((left, right) => left - right);

			expect(new Set(values).size).toBe(values.length);

			if (orm === MultiORMEnum.MikroORM) {
				// MikroORM's pool queues each allocation's transaction behind the one holding the connection,
				// so all five are numbered, one after another.
				expect(values).toEqual([1, 2, 3, 4, 5]);
				expect((await store.rows())[0].nextValue).toBe(6);
			}

			// TypeORM's better-sqlite3 driver holds one connection and refuses a `BEGIN` on it while another
			// allocation's transaction is open, so there some of the five fail outright. That is the driver's
			// behaviour, the same before this arm existed; what is asserted of it is the guarantee: no value
			// is handed out twice.
		});

		it('writes nothing for an allocation whose series moved under it, reads again, and takes the next number', async () => {
			await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });
			await store.service.allocate('ORDER');

			// The next read answers `1`, the value the table held before the allocation above committed.
			const overtaken = store.overtakeNextRead();
			const allocated = await store.service.allocate('ORDER');

			// Control: an unconditional write handed out `1` a second time and left the counter at `2`.
			expect(allocated.value).toBe(2);
			expect(overtaken.reads()).toBe(2);
			expect((await store.rows())[0].nextValue).toBe(3);
		});

		it('rolls the step, so a reserved range is handed out one block at a time', async () => {
			await store.service.ensure({ key: 'RANGE', prefix: 'R-', step: 10, nextValue: 100 });

			expect((await store.service.allocate('RANGE')).value).toBe(100);
			expect((await store.service.allocate('RANGE')).value).toBe(110);
			expect((await store.rows())[0].nextValue).toBe(120);
		});

		it('refuses a series that is not active, or that was never configured, and costs no number', async () => {
			await store.service.ensure({ key: 'ORDER', isActive: false });

			await expect(store.service.allocate('ORDER')).rejects.toBeInstanceOf(BadRequestException);
			await expect(store.service.allocate('INVOICE')).rejects.toBeInstanceOf(NotFoundException);
			expect((await store.rows())[0].nextValue).toBe(1);
		});

		it('reads the series FOR UPDATE on Postgres inside the allocation, and without a lock outside a transaction', async () => {
			await store.service.createSeries({ key: 'ORDER', prefix: 'SO-' });

			isPostgresMock.mockReturnValue(true);

			await store.service.createSeries({ key: 'ORDER', channelId: CHANNEL });

			const outside = store.locks().length;

			await store.service.allocate('ORDER', { channelId: CHANNEL });

			// The creations' reads run outside a transaction, where both ORMs refuse a lock; the allocation's
			// read runs inside its own, and takes one.
			expect(outside).toBeGreaterThan(0);
			expect(store.locks().slice(0, outside).every((lock) => lock === undefined)).toBe(true);
			expect(store.locks().slice(outside)).toEqual(['pessimistic_write']);
		});
	});

	describe('allocating inside the caller’s transaction', () => {
		it('numbers the document the caller’s transaction writes, and the counter commits with it', async () => {
			await store.service.ensure({ key: 'INVOICE', prefix: 'INV-' });

			const allocated = await store.transaction((manager) => store.service.allocateWithin(manager, 'INVOICE'));

			expect(allocated).toEqual({ formatted: 'INV-000001', value: 1, key: 'INVOICE' });
			expect((await store.rows())[0].nextValue).toBe(2);
		});

		it('gives the number back when the caller’s transaction rolls back, so the next document takes it', async () => {
			await store.service.ensure({ key: 'INVOICE', prefix: 'INV-' });
			await store.service.allocate('INVOICE');

			const refused = store.transaction(async (manager) => {
				await store.service.allocateWithin(manager, 'INVOICE');
				throw new Error('The invoice failed its totals check.');
			});

			await expect(refused).rejects.toThrow('The invoice failed its totals check.');
			expect((await store.rows())[0].nextValue).toBe(2);

			const next = await store.transaction((manager) => store.service.allocateWithin(manager, 'INVOICE'));

			expect(next.value).toBe(2);
		});

		it('moves no counter when the number cannot be formatted, even when the caller catches the error and commits', async () => {
			// A width the DTO accepts and the column stores, and wider than any string can be.
			await store.service.ensure({ key: 'INVOICE', prefix: 'INV-', padding: 1_073_741_824 });

			await store.transaction(async (manager) => {
				await expect(store.service.allocateWithin(manager, 'INVOICE')).rejects.toThrow(/Invalid string length/);
			});

			expect((await store.rows())[0].nextValue).toBe(1);

			await expect(store.service.allocate('INVOICE')).rejects.toThrow(/Invalid string length/);
			expect((await store.rows())[0].nextValue).toBe(1);
		});

		it('reads again and takes the next number when the series moved under it', async () => {
			await store.service.ensure({ key: 'INVOICE', prefix: 'INV-' });
			await store.service.allocate('INVOICE');

			const overtaken = store.overtakeNextRead();
			const allocated = await store.transaction((manager) => store.service.allocateWithin(manager, 'INVOICE'));

			expect(allocated.value).toBe(2);
			expect(overtaken.reads()).toBe(2);
			expect((await store.rows())[0].nextValue).toBe(3);
		});

		it('reads the series FOR UPDATE on Postgres, on the caller’s transaction', async () => {
			await store.service.ensure({ key: 'INVOICE', prefix: 'INV-' });
			isPostgresMock.mockReturnValue(true);
			const before = store.locks().length;

			await store.transaction((manager) => store.service.allocateWithin(manager, 'INVOICE'));

			expect(store.locks().slice(before)).toEqual(['pessimistic_write']);
		});

		it('refuses a manager outside a transaction and moves no counter', async () => {
			await store.service.ensure({ key: 'INVOICE', prefix: 'INV-' });
			const outsideTransaction = (store.service as any).seriesManager;

			await expect(store.service.allocateWithin(outsideTransaction, 'INVOICE')).rejects.toThrow(
				/needs the caller's transaction/
			);
			expect((await store.rows())[0].nextValue).toBe(1);
		});
	});

	describe('moving a counter forward', () => {
		/** Binds a counter guard that refuses every move of one key, as a gap-free feature would. */
		const guardKey = (key: string) => {
			const guard = {
				refusalFor: jest.fn(async (series: { key: string }, _move: string) => {
					if (series.key !== key) {
						return null;
					}
					return `the series '${key}' is numbered without gaps.`;
				})
			};
			(store.service as any).counterGuard = guard;
			return guard;
		};

		it('moves the counter forward, so the next document takes the stated value', async () => {
			const series = await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });

			const moved = await store.service.advanceSeries(series.id as ID, 500);

			expect(moved.nextValue).toBe(500);
			expect((await store.service.allocate('ORDER')).formatted).toBe('SO-000500');
		});

		it.each([[1], [0], [-4], [2.5]])('refuses %p, which is not above the current next value of 1', async (nextValue) => {
			const series = await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });

			await expect(store.service.advanceSeries(series.id as ID, nextValue)).rejects.toBeInstanceOf(
				BadRequestException
			);
			expect((await store.rows())[0].nextValue).toBe(1);
		});

		it('refuses a value below the current next value, so a number already handed out is never repeated', async () => {
			const series = await store.service.ensure({ key: 'ORDER', nextValue: 40 });

			await expect(store.service.advanceSeries(series.id as ID, 12)).rejects.toThrow(
				/already continues from 40/
			);
			expect((await store.rows())[0].nextValue).toBe(40);
		});

		it('moves nothing when an allocation moved the series between its read and its write', async () => {
			const series = await store.service.ensure({ key: 'ORDER' });
			await store.service.allocate('ORDER');

			store.overtakeNextRead();

			await expect(store.service.advanceSeries(series.id as ID, 90)).rejects.toBeInstanceOf(ConflictException);
			expect((await store.rows())[0].nextValue).toBe(2);
		});

		it('refuses a series of another organization as a miss', async () => {
			const series = await store.service.ensure({ key: 'ORDER' });
			actAs('tenant-a', 'org-b');

			await expect(store.service.advanceSeries(series.id as ID, 90)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('refuses moving or restarting an organization’s series for a caller with no organization, as a miss', async () => {
			const series = await store.service.ensure({
				key: 'ORDER',
				resetPolicy: SequenceResetPolicy.MONTHLY,
				nextValue: 77,
				lastResetAt: new Date('2026-02-01T00:00:00.000Z')
			});
			const march = new Date('2026-03-10T09:00:00.000Z');
			actAs('tenant-a', null);

			await expect(store.service.advanceSeries(series.id as ID, 90, { at: march })).rejects.toBeInstanceOf(
				NotFoundException
			);
			await expect(store.service.resetSeries(series.id as ID, { at: march })).rejects.toBeInstanceOf(
				NotFoundException
			);

			const [row] = await store.rows();

			expect(row.nextValue).toBe(77);
			expect(instantOf(row.lastResetAt)).toBe('2026-02-01T00:00:00.000Z');
		});

		it('keeps the tenant’s own series reachable for any caller with no organization, and every series for a tenant admin or a job', async () => {
			const organizationSeries = await store.service.ensure({ key: 'ORDER' });
			actAs('tenant-a', null);
			const tenantSeries = await store.service.ensure({ key: 'IMPORT' });

			expect((await store.service.advanceSeries(tenantSeries.id as ID, 10)).nextValue).toBe(10);

			actAsTenantAdmin('tenant-a', RolesEnum.ADMIN);
			expect((await store.service.advanceSeries(organizationSeries.id as ID, 20)).nextValue).toBe(20);

			actAsTenantAdmin('tenant-a', RolesEnum.SUPER_ADMIN);
			expect((await store.service.advanceSeries(organizationSeries.id as ID, 30)).nextValue).toBe(30);

			actAs(null);
			expect((await store.service.advanceSeries(organizationSeries.id as ID, 40)).nextValue).toBe(40);
		});

		it('refuses moving or restarting a series its feature guards, with the feature’s reason, and moves no counter', async () => {
			const guarded = await store.service.ensure({ key: 'INVOICE', resetPolicy: SequenceResetPolicy.MONTHLY });
			const guard = guardKey('INVOICE');

			await expect(store.service.advanceSeries(guarded.id as ID, 90)).rejects.toThrow(
				"PRECONDITION_REQUIRED: the series 'INVOICE' is numbered without gaps."
			);
			await expect(store.service.resetSeries(guarded.id as ID)).rejects.toThrow(/numbered without gaps/);

			expect(guard.refusalFor.mock.calls.map(([, move]) => move)).toEqual(['advance', 'reset']);
			expect(guard.refusalFor.mock.calls[0][0]).toMatchObject({
				id: guarded.id,
				key: 'INVOICE',
				tenantId: 'tenant-a',
				organizationId: 'org-a'
			});
			expect((await store.rows())[0]).toMatchObject({ nextValue: 1, lastResetAt: null });
		});

		it('refuses a value whose next allocation the counter column could not store', async () => {
			const series = await store.service.ensure({ key: 'ORDER', step: 10 });

			await expect(store.service.advanceSeries(series.id as ID, 2_147_483_640)).rejects.toThrow(
				/above the largest value the counter holds/
			);
			expect((await store.service.advanceSeries(series.id as ID, 2_147_483_637)).nextValue).toBe(2_147_483_637);
		});

		it('keeps an advance made after a restart fell due, so the next allocation does not rewind it', async () => {
			const series = await store.service.ensure({ key: 'ORDER', resetPolicy: SequenceResetPolicy.MONTHLY });
			const february = new Date('2026-02-10T09:00:00.000Z');
			const march = new Date('2026-03-04T09:00:00.000Z');
			await store.service.allocate('ORDER', { at: february });
			await store.service.allocate('ORDER', { at: february });

			await store.service.advanceSeries(series.id as ID, 500, { at: march });

			expect((await store.service.allocate('ORDER', { at: march })).value).toBe(500);
		});

		it('compares an advance with the value the due restart starts from', async () => {
			const series = await store.service.ensure({ key: 'ORDER', resetPolicy: SequenceResetPolicy.MONTHLY });
			const february = new Date('2026-02-10T09:00:00.000Z');
			const march = new Date('2026-03-04T09:00:00.000Z');
			await store.service.allocate('ORDER', { at: february });
			await store.service.allocate('ORDER', { at: february });

			// February ended at 3; March restarts from 1, so number 1 issued elsewhere in March is skipped with 2.
			await store.service.advanceSeries(series.id as ID, 2, { at: march });

			expect((await store.service.allocate('ORDER', { at: march })).value).toBe(2);
		});

		it('refuses a move a guard refuses without a reason, with a default reason, and moves no counter', async () => {
			const guarded = await store.service.ensure({
				key: 'INVOICE',
				resetPolicy: SequenceResetPolicy.MONTHLY,
				nextValue: 77,
				lastResetAt: new Date('2026-02-01T00:00:00.000Z')
			});
			const march = new Date('2026-03-10T09:00:00.000Z');
			(store.service as any).counterGuard = { refusalFor: jest.fn(async () => '') };

			await expect(store.service.advanceSeries(guarded.id as ID, 90, { at: march })).rejects.toThrow(
				"PRECONDITION_REQUIRED: the feature that numbers the series 'INVOICE' does not allow this advance."
			);
			await expect(store.service.resetSeries(guarded.id as ID, { at: march })).rejects.toThrow(
				/does not allow this reset/
			);

			const [row] = await store.rows();

			expect(row.nextValue).toBe(77);
			expect(instantOf(row.lastResetAt)).toBe('2026-02-01T00:00:00.000Z');
		});

		it('lets a guard allow the series it does not own', async () => {
			const series = await store.service.ensure({ key: 'ORDER' });
			guardKey('INVOICE');

			expect((await store.service.advanceSeries(series.id as ID, 7)).nextValue).toBe(7);
		});
	});

	describe('the scope of a series', () => {
		it('prefers the channel’s own series, falls back to the organization’s, and never reads another scope', async () => {
			await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });
			await store.service.ensure({ key: 'ORDER', prefix: 'WEB-', channelId: CHANNEL });

			expect((await store.service.findSeries('ORDER', CHANNEL)).prefix).toBe('WEB-');
			expect((await store.service.findSeries('ORDER', OTHER_CHANNEL)).prefix).toBe('SO-');
			expect((await store.service.allocate('ORDER', { channelId: CHANNEL })).formatted).toBe('WEB-000001');
			expect((await store.service.allocate('ORDER', { channelId: OTHER_CHANNEL })).formatted).toBe('SO-000001');

			actAs('tenant-b', 'org-b');

			await expect(store.service.findSeries('ORDER')).rejects.toBeInstanceOf(NotFoundException);
			await expect(store.service.allocate('ORDER')).rejects.toBeInstanceOf(NotFoundException);

			actAs('tenant-a', 'org-b');

			await expect(store.service.allocate('ORDER')).rejects.toBeInstanceOf(NotFoundException);
			expect((await store.rows()).map((row) => row.nextValue)).toEqual([2, 2]);
		});

		it('allocates for a caller with no tenant or no organization on neither ORM, and never from another scope', async () => {
			actAs(null);
			await store.service.ensure({ key: 'IMPORT', prefix: 'IMP-' });

			actAs('tenant-a', 'org-a');
			await store.service.ensure({ key: 'IMPORT', prefix: 'A-' });

			// The TypeORM arm's locked read states the scope as `where({ tenantId: null, … })`, which its
			// builder compiles to `= NULL` and which matches no row; the MikroORM arm finds what it finds —
			// nothing — rather than reading `IS NULL` and numbering the tenant-less series.
			actAs(null);
			expect((await store.service.findSeries('IMPORT')).prefix).toBe('IMP-');
			await expect(store.service.allocate('IMPORT')).rejects.toBeInstanceOf(NotFoundException);

			actAs('tenant-a', null);
			await expect(store.service.allocate('IMPORT')).rejects.toBeInstanceOf(NotFoundException);

			actAs('tenant-a', 'org-a');
			expect((await store.service.allocate('IMPORT')).formatted).toBe('A-000001');
			expect((await store.rows()).map((row) => [row.tenantId, row.nextValue])).toEqual(
				expect.arrayContaining([
					[null, 1],
					['tenant-a', 2]
				])
			);
		});
	});

	describe('restarting a series', () => {
		it('restarts a daily series once per day, stamped at the whole second', async () => {
			await store.service.ensure({
				key: 'DAILY',
				resetPolicy: SequenceResetPolicy.DAILY,
				nextValue: 41,
				lastResetAt: new Date('2026-03-03T00:00:00.000Z')
			});

			const lastSecond = await store.service.allocate('DAILY', { at: new Date('2026-03-04T23:59:59.700Z') });

			// The restart of the 4th, stamped without its fraction: MySQL rounds `.700` into the next second,
			// which is the next day, and the 5th's first allocation would then have taken no restart.
			expect(instantOf((await store.rows())[0].lastResetAt)).toBe('2026-03-04T23:59:59.000Z');

			const sameDay = await store.service.allocate('DAILY', { at: new Date('2026-03-04T23:59:59.900Z') });
			const nextDay = await store.service.allocate('DAILY', { at: new Date('2026-03-05T00:00:00.300Z') });
			const [row] = await store.rows();

			expect([lastSecond.value, sameDay.value, nextDay.value]).toEqual([1, 2, 1]);
			expect(instantOf(row.lastResetAt)).toBe('2026-03-05T00:00:00.000Z');
			expect(row.nextValue).toBe(2);
		});

		it('restarts on demand when the policy says a restart is due, and refuses one that is not', async () => {
			await store.service.ensure({
				key: 'MONTHLY',
				resetPolicy: SequenceResetPolicy.MONTHLY,
				nextValue: 77,
				lastResetAt: new Date('2026-02-01T00:00:00.000Z')
			});

			const [{ id }] = await store.rows();
			const restarted = await store.service.resetSeries(id as ID, { at: new Date('2026-03-10T08:15:30.450Z') });

			expect(restarted).toMatchObject({ id, nextValue: 1 });
			expect(new Date(restarted.lastResetAt).toISOString()).toBe('2026-03-10T08:15:30.000Z');
			expect(instantOf((await store.rows())[0].lastResetAt)).toBe('2026-03-10T08:15:30.000Z');

			await expect(store.service.resetSeries(id as ID, { at: new Date('2026-03-20T00:00:00.000Z') })).rejects.toBeInstanceOf(
				BadRequestException
			);

			actAs('tenant-b', 'org-b');
			await expect(store.service.resetSeries(id as ID, { at: new Date('2026-04-02T00:00:00.000Z') })).rejects.toBeInstanceOf(
				NotFoundException
			);
			expect((await store.rows())[0]).toMatchObject({ nextValue: 1 });
		});

		it('refuses an operator restart that an allocation overtook, rather than rewinding over the number it handed out', async () => {
			await store.service.ensure({
				key: 'MONTHLY',
				resetPolicy: SequenceResetPolicy.MONTHLY,
				nextValue: 77,
				lastResetAt: new Date('2026-02-01T00:00:00.000Z')
			});

			const [{ id }] = await store.rows();

			store.overtakeNextRead();

			await expect(store.service.resetSeries(id as ID, { at: new Date('2026-03-10T00:00:00.000Z') })).rejects.toBeInstanceOf(
				ConflictException
			);
			expect((await store.rows())[0]).toMatchObject({ nextValue: 77 });
			expect(instantOf((await store.rows())[0].lastResetAt)).toBe('2026-02-01T00:00:00.000Z');
		});
	});

	describe('reading and changing the configuration of a series', () => {
		it('refuses reading or changing an organization’s series for a caller with no organization, as a miss', async () => {
			const series = await store.service.ensure({ key: 'ORDER', prefix: 'SO-' });
			actAs('tenant-a', null);

			await store.request(async () => {
				await expect(store.service.findSeriesOrFail(series.id as ID)).rejects.toBeInstanceOf(NotFoundException);
				await expect(
					store.service.updateSeries(series.id as ID, { prefix: 'X-', padding: 2, isActive: false })
				).rejects.toBeInstanceOf(NotFoundException);
			});

			const [row] = await store.rows();

			expect(row).toMatchObject({ prefix: 'SO-', padding: 6 });
			expect(Boolean(row.isActive)).toBe(true);
		});

		it('keeps the tenant’s own series reachable for any caller with no organization, and every series for a tenant admin, a job or its organization', async () => {
			const organizationSeries = await store.service.ensure({ key: 'ORDER' });
			actAs('tenant-a', null);
			const tenantSeries = await store.service.ensure({ key: 'IMPORT' });

			const renamePrefix = async (id: ID, prefix: string): Promise<string | undefined> => {
				await store.request(() => store.service.updateSeries(id, { prefix }));

				const read = await store.request(() => store.service.findSeriesOrFail(id));

				return read.prefix;
			};

			expect(await renamePrefix(tenantSeries.id as ID, 'IMP-')).toBe('IMP-');

			actAsTenantAdmin('tenant-a', RolesEnum.ADMIN);
			expect(await renamePrefix(organizationSeries.id as ID, 'ADM-')).toBe('ADM-');

			actAsTenantAdmin('tenant-a', RolesEnum.SUPER_ADMIN);
			expect(await renamePrefix(organizationSeries.id as ID, 'SUP-')).toBe('SUP-');

			actAs(null);
			expect(await renamePrefix(organizationSeries.id as ID, 'JOB-')).toBe('JOB-');

			actAs('tenant-a', 'org-a');
			expect(await renamePrefix(organizationSeries.id as ID, 'ORG-')).toBe('ORG-');
			expect((await store.rows()).map((row) => [row.key, row.prefix])).toEqual([
				['IMPORT', 'IMP-'],
				['ORDER', 'ORG-']
			]);
		});
	});

	describe('listing the series', () => {
		/** Series of org-a, of org-b, and of the tenant itself (stored without an organization). */
		const seedTenantSeries = async (): Promise<void> => {
			await store.service.ensure({ key: 'ORDER' });
			actAs('tenant-a', 'org-b');
			await store.service.ensure({ key: 'RETURN' });
			actAs('tenant-a', null);
			await store.service.ensure({ key: 'IMPORT' });
		};

		const listedKeys = async (filter?: { key?: string }): Promise<string[]> => {
			const listed = await store.request(() => store.service.listSeries(filter));

			return listed.map((series) => series.key);
		};

		it('lists only the tenant’s own series for a caller with no organization, never another organization’s', async () => {
			await seedTenantSeries();
			actAs('tenant-a', null);

			expect(await listedKeys()).toEqual(['IMPORT']);
			expect(await listedKeys({ key: 'ORDER' })).toEqual([]);
		});

		it('lists every series of the tenant for a tenant admin or a job, and its own for an organization', async () => {
			await seedTenantSeries();

			actAsTenantAdmin('tenant-a', RolesEnum.ADMIN);
			expect(await listedKeys()).toEqual(['IMPORT', 'ORDER', 'RETURN']);

			actAsTenantAdmin('tenant-a', RolesEnum.SUPER_ADMIN);
			expect(await listedKeys()).toEqual(['IMPORT', 'ORDER', 'RETURN']);

			actAs(null);
			expect(await listedKeys()).toEqual(['IMPORT', 'ORDER', 'RETURN']);

			actAs('tenant-a', 'org-b');
			expect(await listedKeys()).toEqual(['RETURN']);
		});
	});

	describe('creating a series', () => {
		it('creates a series in the caller’s scope with the documented defaults, once per key and channel', async () => {
			const created = await store.service.createSeries({ key: 'INVOICE', prefix: 'INV-' });
			const channel = await store.service.createSeries({ key: 'INVOICE', prefix: 'WEB-', channelId: CHANNEL });

			expect(created).toMatchObject({ key: 'INVOICE', prefix: 'INV-', padding: 6, nextValue: 1, step: 1 });
			expect(channel.id).not.toBe(created.id);
			await expect(store.service.createSeries({ key: 'INVOICE' })).rejects.toBeInstanceOf(BadRequestException);
			await expect(store.service.createSeries({ key: 'INVOICE', channelId: CHANNEL })).rejects.toBeInstanceOf(
				BadRequestException
			);
			expect(await store.rows()).toMatchObject([
				{ key: 'INVOICE', channelId: null, tenantId: 'tenant-a', organizationId: 'org-a', padding: 6, resetPolicy: 'NEVER' },
				{ key: 'INVOICE', channelId: CHANNEL, tenantId: 'tenant-a', organizationId: 'org-a', prefix: 'WEB-' }
			]);
		});

		it('ensures a series once, in the scope the caller states when no request carries one', async () => {
			actAs(null);

			const first = await store.service.ensure({ key: 'ORDER', tenantId: 'tenant-x', organizationId: 'org-x' });
			const second = await store.service.ensure({ key: 'ORDER', tenantId: 'tenant-x', organizationId: 'org-x' });

			expect(second.id).toBe(first.id);
			expect(await store.rows()).toMatchObject([
				{ key: 'ORDER', tenantId: 'tenant-x', organizationId: 'org-x', padding: 6, nextValue: 1, step: 1 }
			]);
		});
	});
});
