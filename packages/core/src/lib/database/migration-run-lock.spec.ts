import { DataSource, MigrationExecutor, QueryRunner } from 'typeorm';
import { MysqlQueryRunner } from 'typeorm/driver/mysql/MysqlQueryRunner';
import type { MysqlDriver } from 'typeorm/driver/mysql/MysqlDriver';
import { takeKeyColumnGenerations } from './generated-column-synchronization';
import {
	MIGRATION_RUN_LOCK_KEYS,
	MYSQL_MIGRATION_RUN_LOCK,
	MYSQL_MIGRATION_RUN_LOCK_PREFIX,
	MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS,
	MigrationLockingDataSource,
	mysqlMigrationRunLockName,
	usesMigrationRunLock,
	withMigrationRunLock
} from './migration-run-lock';

/**
 * The statements a fake database reads as taking and releasing the run lock, what taking it answers, and
 * the rows any other statement answers.
 */
interface FakeRunLockStatements {
	readonly lock: string;
	readonly unlock: string;
	readonly lockRows: readonly object[];
	readonly answers?: Readonly<Record<string, readonly object[]>>;
}

const MYSQL_DATABASE_SQL = 'SELECT DATABASE() AS `database`';
const MYSQL_LOCK_SQL = 'SELECT GET_LOCK(?, ?) AS `acquired`';
const MYSQL_UNLOCK_SQL = 'SELECT RELEASE_LOCK(?)';
/** Each MySQL lock statement reads the session's database first, to name the lock after it. */
const MYSQL_LOCK = [MYSQL_DATABASE_SQL, MYSQL_LOCK_SQL];
const MYSQL_UNLOCK = [MYSQL_DATABASE_SQL, MYSQL_UNLOCK_SQL];

/**
 * A minimal stand-in for one database shared by several processes: the `migrations` table and the run
 * lock, with the lock statement blocking until the holder unlocks.
 */
class FakeDatabase {
	readonly migrationsTable: string[] = [];
	private holder: object | null = null;
	private waiting: Array<() => void> = [];

	constructor(private readonly statements: FakeRunLockStatements) {}

	/** A query runner for one session (one pooled connection of one process). */
	session(log: string[] = []): QueryRunner {
		const session = {};
		const query = async (sql: string) => {
			log.push(sql);
			if (sql.startsWith(this.statements.lock)) {
				while (this.holder && this.holder !== session) {
					await new Promise<void>((resolve) => this.waiting.push(resolve));
				}
				this.holder = session;
				return [...this.statements.lockRows];
			} else if (sql.startsWith(this.statements.unlock)) {
				if (this.holder === session) {
					this.holder = null;
					this.waiting.splice(0).forEach((wake) => wake());
				}
			}
			return [...(this.statements.answers?.[sql] ?? [])];
		};
		return {
			connect: async () => log.push('connect'),
			release: async () => log.push('release'),
			query
		} as unknown as QueryRunner;
	}

	/**
	 * What TypeORM's executor does with the table: read the executed migrations, run the missing ones
	 * (yielding, as real DDL does), then record each.
	 */
	async executePending(all: string[]): Promise<string[]> {
		const executed = new Set(this.migrationsTable);
		const pending = all.filter((name) => !executed.has(name));
		for (const name of pending) {
			await new Promise((resolve) => setImmediate(resolve));
			this.migrationsTable.push(name);
		}
		return pending;
	}
}

/** Postgres: `pg_advisory_lock` on the two run-lock keys. */
class FakePostgres extends FakeDatabase {
	constructor() {
		super({ lock: 'SELECT pg_advisory_lock(', unlock: 'SELECT pg_advisory_unlock(', lockRows: [] });
	}
}

/** MySQL: `GET_LOCK` on the run lock's name, answering 1 once it holds it. */
class FakeMySql extends FakeDatabase {
	constructor() {
		super({
			lock: 'SELECT GET_LOCK(',
			unlock: 'SELECT RELEASE_LOCK(',
			lockRows: [{ acquired: 1 }],
			answers: { [MYSQL_DATABASE_SQL]: [{ database: 'gauzy' }] }
		});
	}
}

const MIGRATIONS = ['EverInstance1790000021000', 'EverStatsReport1790000021100'];

describe('migration run lock', () => {
	afterEach(() => jest.restoreAllMocks());

	it('applies to Postgres and MySQL, never to SQLite', () => {
		expect(usesMigrationRunLock({ type: 'postgres' })).toBe(true);
		expect(usesMigrationRunLock({ type: 'mysql' })).toBe(true);
		expect(usesMigrationRunLock({ type: 'mariadb' })).toBe(true);
		expect(usesMigrationRunLock({ type: 'better-sqlite3' })).toBe(false);
		expect(usesMigrationRunLock({ type: 'sqlite' })).toBe(false);
	});

	it('uses the two-key advisory lock, a key space apart from the per-migration single-key locks', () => {
		for (const key of MIGRATION_RUN_LOCK_KEYS) {
			expect(Number.isInteger(key) && key > 0 && key < 2 ** 31).toBe(true);
		}
	});

	it('names the MySQL lock apart from the per-migration locks, within the 64 characters MySQL accepts', () => {
		// Per-migration names: `gauzy:migration:<timestamp or name>` and `gauzy-<plugin>:migrations`.
		expect(MYSQL_MIGRATION_RUN_LOCK_PREFIX.startsWith('gauzy:migration:')).toBe(false);
		expect(MYSQL_MIGRATION_RUN_LOCK_PREFIX.startsWith('gauzy-')).toBe(false);
		for (const database of ['', 'gauzy', 'x'.repeat(64)]) {
			const name = mysqlMigrationRunLockName(database);
			expect(name.startsWith(MYSQL_MIGRATION_RUN_LOCK_PREFIX)).toBe(true);
			expect(name.length).toBeLessThanOrEqual(64);
		}
	});

	it('names the MySQL lock from the whole database name, so names alike for 44 characters get two locks', () => {
		const shared = 'acme_production_tenant_workspace_reporting_e';
		expect(shared).toHaveLength(44);

		expect(mysqlMigrationRunLockName(`${shared}u1`)).not.toBe(mysqlMigrationRunLockName(`${shared}u2`));
		expect(mysqlMigrationRunLockName(`${shared}u1`)).toBe(mysqlMigrationRunLockName(`${shared}u1`));
	});

	describe('withMigrationRunLock', () => {
		it('locks, runs on the locked connection, unlocks and releases, in that order', async () => {
			const log: string[] = [];
			const queryRunner = new FakePostgres().session(log);
			let ranOn: QueryRunner | undefined;

			const result = await withMigrationRunLock({ createQueryRunner: () => queryRunner }, async (runner) => {
				ranOn = runner;
				log.push('run');
				return 'done';
			});

			expect(result).toBe('done');
			expect(ranOn).toBe(queryRunner);
			expect(log).toEqual([
				'connect',
				'SELECT pg_advisory_lock($1, $2)',
				'run',
				'SELECT pg_advisory_unlock($1, $2)',
				'release'
			]);
		});

		it('unlocks and releases when the run fails, and reports the run failure', async () => {
			const log: string[] = [];
			const queryRunner = new FakePostgres().session(log);

			await expect(
				withMigrationRunLock({ createQueryRunner: () => queryRunner }, async () => {
					throw new Error('migration failed');
				})
			).rejects.toThrow('migration failed');

			expect(log.slice(-2)).toEqual(['SELECT pg_advisory_unlock($1, $2)', 'release']);
		});

		/** A query runner whose unlock fails, shaped like TypeORM's Postgres one. */
		const failingUnlock = (withReleaseWithError = true) => {
			const queryRunner: {
				connect: jest.Mock;
				release: jest.Mock;
				query: jest.Mock;
				releasePostgresConnection?: jest.Mock;
			} = {
				connect: jest.fn(async () => undefined),
				release: jest.fn(async () => undefined),
				query: jest.fn(async (sql: string) => {
					if (sql.includes('unlock')) throw new Error('unlock failed');
					return [];
				})
			};
			if (withReleaseWithError) {
				queryRunner.releasePostgresConnection = jest.fn(async () => undefined);
			}
			return queryRunner;
		};

		it('keeps the run result when the unlock fails, and discards the session instead of pooling it', async () => {
			const queryRunner = failingUnlock();

			await expect(
				withMigrationRunLock(
					{ createQueryRunner: () => queryRunner as unknown as QueryRunner },
					async () => 'done'
				)
			).resolves.toBe('done');

			// Pooled, the session would keep the lock and make every other process wait.
			expect(queryRunner.releasePostgresConnection).toHaveBeenCalledWith(expect.any(Error));
			expect(queryRunner.release).not.toHaveBeenCalled();
		});

		it('falls back to a plain release when the query runner cannot be discarded', async () => {
			const queryRunner = failingUnlock(false);

			await withMigrationRunLock(
				{ createQueryRunner: () => queryRunner as unknown as QueryRunner },
				async () => 'done'
			);

			expect(queryRunner.release).toHaveBeenCalled();
		});

		it('rolls back a transaction a failed migration left open before unlocking', async () => {
			const log: string[] = [];
			const queryRunner = Object.assign(new FakePostgres().session(log), {
				isTransactionActive: true,
				rollbackTransaction: async () => void log.push('rollback')
			});

			await expect(
				withMigrationRunLock({ createQueryRunner: () => queryRunner }, async () => {
					throw new Error('migration failed');
				})
			).rejects.toThrow('migration failed');

			expect(log.slice(-3)).toEqual(['rollback', 'SELECT pg_advisory_unlock($1, $2)', 'release']);
		});

		it('records each migration once when two processes boot against one database at the same time', async () => {
			const database = new FakePostgres();
			const boot = () =>
				withMigrationRunLock({ createQueryRunner: () => database.session() }, () =>
					database.executePending(MIGRATIONS)
				);

			const [first, second] = await Promise.all([boot(), boot()]);

			expect(database.migrationsTable).toEqual(MIGRATIONS);
			expect([...first, ...second].sort()).toEqual([...MIGRATIONS].sort());
		});

		it('CONTROL: without the lock, the same two boots record every migration twice', async () => {
			const database = new FakePostgres();

			await Promise.all([database.executePending(MIGRATIONS), database.executePending(MIGRATIONS)]);

			expect(database.migrationsTable).toHaveLength(MIGRATIONS.length * 2);
		});

		describe('on MySQL', () => {
			const lockWith = (queryRunner: QueryRunner, run: (runner: QueryRunner) => Promise<unknown>) =>
				withMigrationRunLock({ createQueryRunner: () => queryRunner }, run, MYSQL_MIGRATION_RUN_LOCK);

			it('takes the named lock first and releases it last, on the connection the run uses', async () => {
				const log: string[] = [];
				const queryRunner = new FakeMySql().session(log);
				let ranOn: QueryRunner | undefined;

				await lockWith(queryRunner, async (runner) => {
					ranOn = runner;
					log.push('run');
				});

				expect(ranOn).toBe(queryRunner);
				expect(log).toEqual(['connect', ...MYSQL_LOCK, 'run', ...MYSQL_UNLOCK, 'release']);
			});

			/** A session on `database` that records the parameters of every statement. */
			const recordingSession = (database: string) => {
				const query = jest.fn(async (sql: string) => {
					if (sql === MYSQL_DATABASE_SQL) {
						return [{ database }];
					}
					if (sql === MYSQL_LOCK_SQL) {
						return [{ acquired: 1 }];
					}
					return [];
				});
				const queryRunner = { connect: async () => undefined, release: async () => undefined, query };
				return { queryRunner: queryRunner as unknown as QueryRunner, query };
			};

			it('locks and releases the name of the session database, and waits a bounded time for it', async () => {
				const { queryRunner, query } = recordingSession('gauzy');
				const name = mysqlMigrationRunLockName('gauzy');

				await lockWith(queryRunner, async () => undefined);

				expect(query).toHaveBeenCalledWith(MYSQL_LOCK_SQL, [name, MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS]);
				expect(query).toHaveBeenCalledWith(MYSQL_UNLOCK_SQL, [name]);
				expect(MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS).toBeGreaterThan(0);
			});

			it('takes two locks for two databases whose names differ only after 44 characters', async () => {
				const shared = 'acme_production_tenant_workspace_reporting_e';
				const first = recordingSession(`${shared}u1`);
				const second = recordingSession(`${shared}u2`);

				await lockWith(first.queryRunner, async () => undefined);
				await lockWith(second.queryRunner, async () => undefined);

				const lockedName = (query: jest.Mock): unknown => {
					const lockCall = query.mock.calls.find(([sql]) => sql === MYSQL_LOCK_SQL);
					return lockCall?.[1]?.[0];
				};
				expect(lockedName(first.query)).toBe(mysqlMigrationRunLockName(`${shared}u1`));
				expect(lockedName(second.query)).toBe(mysqlMigrationRunLockName(`${shared}u2`));
				expect(lockedName(first.query)).not.toBe(lockedName(second.query));
			});

			it('rolls back what a failed migration left open, then releases the lock, and reports the failure', async () => {
				const log: string[] = [];
				const queryRunner = Object.assign(new FakeMySql().session(log), {
					isTransactionActive: true,
					rollbackTransaction: async () => void log.push('rollback')
				});

				await expect(
					lockWith(queryRunner, async () => {
						throw new Error('migration failed');
					})
				).rejects.toThrow('migration failed');

				expect(log).toEqual(['connect', ...MYSQL_LOCK, 'rollback', ...MYSQL_UNLOCK, 'release']);
			});

			it.each([
				['timed out', 0],
				['failed', null]
			])(
				'does not run when the wait for the lock %s, and pools the session that never held it',
				async (_, acquired) => {
					const log: string[] = [];
					const queryRunner = {
						connect: async () => void log.push('connect'),
						release: async () => void log.push('release'),
						query: async (sql: string) => {
							log.push(sql);
							return [{ acquired }];
						}
					} as unknown as QueryRunner;
					const run = jest.fn();

					await expect(lockWith(queryRunner, run)).rejects.toThrow(MYSQL_MIGRATION_RUN_LOCK_PREFIX);

					expect(run).not.toHaveBeenCalled();
					expect(log).toEqual(['connect', ...MYSQL_LOCK, 'release']);
				}
			);

			/** TypeORM's own MySQL query runner, on a pool connection that records what happens to it. */
			const typeOrmMySqlRunner = (failRelease: boolean) => {
				const poolConnection = { destroy: jest.fn(), release: jest.fn() };
				const driver = { dataSource: {}, obtainMasterConnection: async () => poolConnection };
				const queryRunner = new MysqlQueryRunner(driver as unknown as MysqlDriver, 'master');
				jest.spyOn(queryRunner, 'query').mockImplementation(async (sql: string) => {
					if (failRelease && sql.startsWith('SELECT RELEASE_LOCK(')) {
						throw new Error('connection lost');
					}
					return [{ acquired: 1 }];
				});
				return { queryRunner, poolConnection };
			};

			it('keeps the run result when the release fails, and destroys the connection instead of pooling it', async () => {
				const { queryRunner, poolConnection } = typeOrmMySqlRunner(true);

				await expect(lockWith(queryRunner, async () => 'done')).resolves.toBe('done');

				// Pooled, the session would keep the lock and make every other process wait.
				expect(poolConnection.destroy).toHaveBeenCalled();
				expect(poolConnection.release).not.toHaveBeenCalled();
			});

			it('returns the connection to the pool when the release succeeds', async () => {
				const { queryRunner, poolConnection } = typeOrmMySqlRunner(false);

				await lockWith(queryRunner, async () => 'done');

				expect(poolConnection.release).toHaveBeenCalled();
				expect(poolConnection.destroy).not.toHaveBeenCalled();
			});

			it('falls back to a plain release when the query runner has no connection to destroy', async () => {
				const queryRunner = {
					connect: jest.fn(async () => undefined),
					release: jest.fn(async () => undefined),
					query: jest.fn(async (sql: string) => {
						if (sql.startsWith('SELECT RELEASE_LOCK(')) {
							throw new Error('connection lost');
						}
						return [{ acquired: 1 }];
					})
				};

				await lockWith(queryRunner as unknown as QueryRunner, async () => 'done');

				expect(queryRunner.release).toHaveBeenCalled();
			});
		});
	});

	describe('MigrationLockingDataSource.runMigrations', () => {
		/** The override, called on a stand-in data source (only the members it reads). */
		const runMigrations = (dataSource: object, options?: Parameters<DataSource['runMigrations']>[0]) =>
			MigrationLockingDataSource.prototype.runMigrations.call(dataSource as MigrationLockingDataSource, options);

		it.each(['better-sqlite3', 'sqlite'])('runs exactly as TypeORM does on %s, without a lock', async (type) => {
			const plain = jest.spyOn(DataSource.prototype, 'runMigrations').mockResolvedValue([]);
			const createQueryRunner = jest.fn();
			const dataSource = { options: { type }, isInitialized: true, createQueryRunner };

			await runMigrations(dataSource, { transaction: 'each' });

			expect(plain).toHaveBeenCalledWith({ transaction: 'each' });
			expect(createQueryRunner).not.toHaveBeenCalled();
		});

		it('on Postgres, runs the pending migrations on the locked connection with the configured transaction mode', async () => {
			const log: string[] = [];
			const queryRunner = new FakePostgres().session(log);
			const plain = jest.spyOn(DataSource.prototype, 'runMigrations');
			let seen: { queryRunner?: QueryRunner; transaction?: string; fake?: boolean } = {};
			jest.spyOn(MigrationExecutor.prototype, 'executePendingMigrations').mockImplementation(async function () {
				const executor = this as { queryRunner: QueryRunner; transaction: string; fake: boolean };
				seen = { queryRunner: executor.queryRunner, transaction: executor.transaction, fake: executor.fake };
				log.push('execute');
				return [];
			});
			const dataSource = {
				options: { type: 'postgres', migrationsTransactionMode: 'each' },
				isInitialized: true,
				createQueryRunner: () => queryRunner,
				driver: { options: {}, database: undefined, buildTableName: (name: string) => name }
			};

			await runMigrations(dataSource);

			expect(plain).not.toHaveBeenCalled();
			expect(seen).toEqual({ queryRunner, transaction: 'each', fake: false });
			expect(log).toEqual([
				'connect',
				'SELECT pg_advisory_lock($1, $2)',
				'execute',
				'SELECT pg_advisory_unlock($1, $2)',
				'release'
			]);
		});

		describe('on MySQL', () => {
			/** A MySQL data source whose query runners are sessions of `database`. */
			const mySqlDataSource = (database: FakeMySql, log?: string[]) => ({
				options: { type: 'mysql', migrationsTransactionMode: 'each' },
				isInitialized: true,
				createQueryRunner: () => database.session(log),
				driver: { options: {}, database: undefined, buildTableName: (name: string) => name }
			});

			it('runs the pending migrations between taking the named lock and releasing it', async () => {
				const log: string[] = [];
				const plain = jest.spyOn(DataSource.prototype, 'runMigrations');
				let transaction: string | undefined;
				jest.spyOn(MigrationExecutor.prototype, 'executePendingMigrations').mockImplementation(
					async function () {
						transaction = (this as { transaction: string }).transaction;
						log.push('execute');
						return [];
					}
				);

				await runMigrations(mySqlDataSource(new FakeMySql(), log));

				expect(plain).not.toHaveBeenCalled();
				expect(transaction).toBe('each');
				expect(log).toEqual(['connect', ...MYSQL_LOCK, 'execute', ...MYSQL_UNLOCK, 'release']);
			});

			it('releases the named lock last when a migration fails, and reports the failure', async () => {
				const log: string[] = [];
				jest.spyOn(MigrationExecutor.prototype, 'executePendingMigrations').mockImplementation(async () => {
					log.push('execute');
					throw new Error('migration failed');
				});

				await expect(runMigrations(mySqlDataSource(new FakeMySql(), log))).rejects.toThrow('migration failed');

				expect(log).toEqual(['connect', ...MYSQL_LOCK, 'execute', ...MYSQL_UNLOCK, 'release']);
			});

			it('records each migration once when two processes boot against one database at the same time', async () => {
				const database = new FakeMySql();
				jest.spyOn(MigrationExecutor.prototype, 'executePendingMigrations').mockImplementation(async () => {
					await database.executePending(MIGRATIONS);
					return [];
				});

				await Promise.all([runMigrations(mySqlDataSource(database)), runMigrations(mySqlDataSource(database))]);

				expect(database.migrationsTable).toEqual(MIGRATIONS);
			});
		});

		it('leaves a data source that is not initialized to TypeORM, which refuses it', async () => {
			const plain = jest
				.spyOn(DataSource.prototype, 'runMigrations')
				.mockRejectedValue(new Error('not connected'));
			const createQueryRunner = jest.fn();

			await expect(
				runMigrations({ options: { type: 'postgres' }, isInitialized: false, createQueryRunner })
			).rejects.toThrow('not connected');
			expect(createQueryRunner).not.toHaveBeenCalled();
			expect(plain).toHaveBeenCalled();
		});
	});

	describe('MigrationLockingDataSource.synchronize', () => {
		/** A stand-in Postgres data source whose database holds `UQ_channel_default` on an expression, and its log. */
		const postgresStandIn = (isInitialized: boolean) => {
			const log: string[] = [];
			const index = { name: 'UQ_channel_default', synchronize: true };
			const dataSource = {
				options: { type: 'postgres' },
				isInitialized,
				entityMetadatas: [{ tableName: 'channel', indices: [index] }],
				query: async () => {
					log.push('read the indexes held on an expression');
					return [{ table: 'channel', name: 'UQ_channel_default' }];
				}
			};
			jest.spyOn(DataSource.prototype, 'synchronize').mockImplementation(async (drop?: boolean) => {
				log.push(`synchronize, drop first: ${drop}, UQ_channel_default synchronized: ${index.synchronize}`);
			});
			return { dataSource: dataSource as unknown as MigrationLockingDataSource, log };
		};

		/** The override, called once on a new stand-in. */
		const synchronize = async (isInitialized: boolean, dropBeforeSync?: boolean) => {
			const { dataSource, log } = postgresStandIn(isInitialized);
			await MigrationLockingDataSource.prototype.synchronize.call(dataSource, dropBeforeSync);
			return log;
		};

		it('leaves the indexes held on an expression to the migrations before TypeORM synchronizes', async () => {
			expect(await synchronize(true)).toEqual([
				'read the indexes held on an expression',
				'synchronize, drop first: false, UQ_channel_default synchronized: false'
			]);
		});

		it('synchronizes those indexes again when a later synchronization drops the schema first', async () => {
			const { dataSource, log } = postgresStandIn(true);

			await MigrationLockingDataSource.prototype.synchronize.call(dataSource);
			await MigrationLockingDataSource.prototype.synchronize.call(dataSource, true);

			expect(log).toEqual([
				'read the indexes held on an expression',
				'synchronize, drop first: false, UQ_channel_default synchronized: false',
				'synchronize, drop first: true, UQ_channel_default synchronized: true'
			]);
		});

		it('reads nothing when the schema is dropped first, or when the data source is not connected', async () => {
			expect([await synchronize(true, true), await synchronize(false)]).toEqual([
				['synchronize, drop first: true, UQ_channel_default synchronized: true'],
				['synchronize, drop first: false, UQ_channel_default synchronized: true']
			]);
		});

		it('records on MySQL the expression of a generated column a migration created before TypeORM synchronizes', async () => {
			const log: string[] = [];
			const keyColumn = {
				databaseName: 'deletedKey',
				generatedType: 'STORED',
				asExpression: 'IF(1, 1, 0)',
				isSelect: false,
				isInsert: false,
				isUpdate: false
			};
			const dataSource = {
				options: { type: 'mysql' },
				isInitialized: true,
				metadataTableName: 'typeorm_metadata',
				entityMetadatas: [{ tableName: 'channel', indices: [], columns: [keyColumn] }],
				query: async (sql: string, parameters: unknown[] = []) => {
					const inserts = sql.startsWith('INSERT');
					if (inserts) {
						log.push(`record the expression of channel.deletedKey: ${parameters[4]}`);
					}
					const readsColumns = sql.includes('COLUMNS');
					if (readsColumns) {
						return [{ schema: 'gauzy_sync_example', table: 'channel', name: 'deletedKey' }];
					}
					const readsTables = sql.includes('TABLES');
					if (readsTables) {
						return [{ present: 1 }];
					}
					return [];
				}
			};
			// As `buildMetadatas` leaves it: the key column without its generation.
			takeKeyColumnGenerations(dataSource as unknown as DataSource);
			jest.spyOn(DataSource.prototype, 'synchronize').mockImplementation(async (drop?: boolean) => {
				log.push(
					`synchronize, drop first: ${drop}, channel.deletedKey generated as: ${keyColumn.asExpression}`
				);
			});

			await MigrationLockingDataSource.prototype.synchronize.call(
				dataSource as unknown as MigrationLockingDataSource
			);

			expect({ log, generatedAfterwardsAs: keyColumn.asExpression }).toEqual({
				log: [
					'record the expression of channel.deletedKey: IF(1, 1, 0)',
					'synchronize, drop first: false, channel.deletedKey generated as: IF(1, 1, 0)'
				],
				generatedAfterwardsAs: undefined
			});
		});
	});
});
