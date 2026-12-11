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
	MigrationRunSession,
	POSTGRES_MIGRATION_RUN_LOCK_POLL_MS,
	createPostgresMigrationRunLock,
	createPostgresMigrationRunSession,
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
	/**
	 * What taking the lock answers at once while another session holds it (Postgres asks with
	 * `pg_try_advisory_lock`). Without it the statement waits until the holder unlocks (MySQL's `GET_LOCK`).
	 */
	readonly busyRows?: readonly object[];
	readonly answers?: Readonly<Record<string, readonly object[]>>;
}

const PG_LOCK_SQL = 'SELECT pg_try_advisory_lock($1, $2) AS "acquired"';
const PG_UNLOCK_SQL = 'SELECT pg_advisory_unlock($1, $2)';
const PG_SHOW_TIMEOUT_SQL = 'SHOW statement_timeout';
const PG_SET_TIMEOUT_SQL = `SELECT set_config('statement_timeout', $1, false)`;
const PG_RESET_TIMEOUT_SQL = 'RESET statement_timeout';
const MYSQL_DATABASE_SQL = 'SELECT DATABASE() AS `database`';
const MYSQL_LOCK_SQL = 'SELECT GET_LOCK(?, ?) AS `acquired`';
const MYSQL_UNLOCK_SQL = 'SELECT RELEASE_LOCK(?)';
/** Each MySQL lock statement reads the session's database first, to name the lock after it. */
const MYSQL_LOCK = [MYSQL_DATABASE_SQL, MYSQL_LOCK_SQL];
const MYSQL_UNLOCK = [MYSQL_DATABASE_SQL, MYSQL_UNLOCK_SQL];

/**
 * A minimal stand-in for one database shared by several processes: the `migrations` table and the run
 * lock. The lock statement answers "busy" at once where the dialect asks (Postgres), and otherwise blocks
 * until the holder unlocks (MySQL).
 */
class FakeDatabase {
	readonly migrationsTable: string[] = [];
	private holder: object | null = null;
	private waiting: Array<() => void> = [];

	/** How many sessions are inside a lock statement that has not answered yet. */
	get blockedStatements(): number {
		return this.waiting.length;
	}

	constructor(private readonly statements: FakeRunLockStatements) {}

	/** A query runner for one session (one pooled connection of one process). */
	session(log: string[] = []): QueryRunner {
		const session = {};
		const query = async (sql: string) => {
			log.push(sql);
			if (sql.startsWith(this.statements.lock)) {
				if (this.statements.busyRows && this.holder && this.holder !== session) {
					return [...this.statements.busyRows];
				}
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

/** Postgres: `pg_try_advisory_lock` on the two run-lock keys, answering at once whether it took the lock. */
class FakePostgres extends FakeDatabase {
	constructor() {
		super({
			lock: 'SELECT pg_try_advisory_lock(',
			unlock: 'SELECT pg_advisory_unlock(',
			lockRows: [{ acquired: true }],
			busyRows: [{ acquired: false }]
		});
	}
}

/** The Postgres run lock asking every millisecond, silently. */
const fastPostgresLock = (log: (message: string) => void = () => undefined, reportMs?: number) =>
	createPostgresMigrationRunLock({ pollMs: 1, reportMs, log });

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
			expect(log).toEqual(['connect', PG_LOCK_SQL, 'run', PG_UNLOCK_SQL, 'release']);
		});

		it('unlocks and releases when the run fails, and reports the run failure', async () => {
			const log: string[] = [];
			const queryRunner = new FakePostgres().session(log);

			await expect(
				withMigrationRunLock({ createQueryRunner: () => queryRunner }, async () => {
					throw new Error('migration failed');
				})
			).rejects.toThrow('migration failed');

			expect(log.slice(-2)).toEqual([PG_UNLOCK_SQL, 'release']);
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
					return [{ acquired: true }];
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

			expect(log.slice(-3)).toEqual(['rollback', PG_UNLOCK_SQL, 'release']);
		});

		describe('with settings of its own on the session', () => {
			/** Session settings that only say when they are applied and taken back. */
			const loggingSession = (log: string[]): MigrationRunSession => ({
				prepare: async () => void log.push('prepare'),
				restore: async () => void log.push('restore')
			});

			it('applies them once the lock is held, and takes them back before it lets the lock go', async () => {
				const log: string[] = [];
				const queryRunner = new FakePostgres().session(log);

				await withMigrationRunLock(
					{ createQueryRunner: () => queryRunner },
					async () => void log.push('run'),
					fastPostgresLock(),
					loggingSession(log)
				);

				expect(log).toEqual(['connect', PG_LOCK_SQL, 'prepare', 'run', 'restore', PG_UNLOCK_SQL, 'release']);
			});

			it('takes them back when the run fails, after rolling back what the run left open', async () => {
				const log: string[] = [];
				const queryRunner = Object.assign(new FakePostgres().session(log), {
					isTransactionActive: true,
					rollbackTransaction: async () => void log.push('rollback')
				});

				await expect(
					withMigrationRunLock(
						{ createQueryRunner: () => queryRunner },
						async () => {
							throw new Error('migration failed');
						},
						fastPostgresLock(),
						loggingSession(log)
					)
				).rejects.toThrow('migration failed');

				expect(log.slice(-4)).toEqual(['rollback', 'restore', PG_UNLOCK_SQL, 'release']);
			});

			it('ends a session whose settings could not be taken back, instead of pooling it', async () => {
				const log: string[] = [];
				const discarded: Error[] = [];
				const queryRunner = Object.assign(new FakePostgres().session(log), {
					releasePostgresConnection: async (error: Error) => void discarded.push(error)
				});

				const result = await withMigrationRunLock(
					{ createQueryRunner: () => queryRunner },
					async () => 'done',
					fastPostgresLock(),
					{
						prepare: async () => undefined,
						restore: async () => {
							throw new Error('connection lost');
						}
					}
				);

				// Pooled, the session would serve the application's queries with the migrations' timeout.
				expect(result).toBe('done');
				expect(discarded).toHaveLength(1);
				expect(log).toEqual(['connect', PG_LOCK_SQL]);
			});

			it('does not run when they cannot be applied, and gives the lock back', async () => {
				const log: string[] = [];
				const queryRunner = new FakePostgres().session(log);
				const run = jest.fn(async () => 'done');

				await expect(
					withMigrationRunLock({ createQueryRunner: () => queryRunner }, run, fastPostgresLock(), {
						prepare: async () => {
							throw new Error('permission denied');
						},
						restore: async () => void log.push('restore')
					})
				).rejects.toThrow('permission denied');

				expect(run).not.toHaveBeenCalled();
				expect(log).toEqual(['connect', PG_LOCK_SQL, 'restore', PG_UNLOCK_SQL, 'release']);
			});
		});

		describe('the Postgres migration session', () => {
			/** A session that shows `statementTimeout` as its own, and the statements it was sent. */
			const sessionShowing = (statementTimeout: string) => {
				const sent: Array<[string, unknown[] | undefined]> = [];
				const queryRunner = {
					query: async (sql: string, parameters?: unknown[]) => {
						sent.push([sql, parameters]);
						return sql === PG_SHOW_TIMEOUT_SQL ? [{ statement_timeout: statementTimeout }] : [];
					}
				} as unknown as QueryRunner;
				return { queryRunner, sent };
			};

			it('lifts the statement timeout the session came with, says so, and gives it back afterwards', async () => {
				const messages: string[] = [];
				const { queryRunner, sent } = sessionShowing('1min');
				const session = createPostgresMigrationRunSession({
					statementTimeoutMs: 0,
					log: (message) => messages.push(message)
				});

				await session.prepare(queryRunner);
				await session.restore(queryRunner);

				expect(sent).toEqual([
					[PG_SHOW_TIMEOUT_SQL, undefined],
					[PG_SET_TIMEOUT_SQL, ['0']],
					[PG_RESET_TIMEOUT_SQL, undefined]
				]);
				expect(messages).toEqual([
					"The migrations run with a statement timeout of their own: no limit (the session's: 1min)."
				]);
			});

			it('gives the migrations the limit that was asked for', async () => {
				const messages: string[] = [];
				const { queryRunner, sent } = sessionShowing('0');
				const session = createPostgresMigrationRunSession({
					statementTimeoutMs: 21_600_000,
					log: (message) => messages.push(message)
				});

				await session.prepare(queryRunner);

				expect(sent[1]).toEqual([PG_SET_TIMEOUT_SQL, ['21600000']]);
				expect(messages).toEqual([
					"The migrations run with a statement timeout of their own: 21600000 ms (the session's: no limit)."
				]);
			});

			it.each([
				['0', 0],
				['300ms', 300]
			])('says nothing when the session already has that timeout (%s)', async (shown, statementTimeoutMs) => {
				const messages: string[] = [];
				const { queryRunner } = sessionShowing(shown);

				await createPostgresMigrationRunSession({
					statementTimeoutMs,
					log: (message) => messages.push(message)
				}).prepare(queryRunner);

				expect(messages).toEqual([]);
			});
		});

		it('records each migration once when two processes boot against one database at the same time', async () => {
			const database = new FakePostgres();
			const boot = () =>
				withMigrationRunLock(
					{ createQueryRunner: () => database.session() },
					() => database.executePending(MIGRATIONS),
					fastPostgresLock()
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

		describe('on Postgres', () => {
			/**
			 * Resolves once `condition` holds, yielding to timers in between; fails after `deadlineMs`.
			 *
			 * Without the deadline a condition that never holds was left to Jest's timeout, which only reports
			 * the case as failed while this loop goes on looking. The waits below take a few timer ticks against
			 * the fake database, so the default is far above them and well below the 5 s a case has here (Jest's
			 * default): the case fails with what it waited for, not with a timeout.
			 */
			const until = async (what: string, condition: () => boolean, deadlineMs = 2_000): Promise<void> => {
				const startedAt = Date.now();
				while (!condition()) {
					if (Date.now() - startedAt > deadlineMs) {
						throw new Error(`Not within ${deadlineMs} ms: ${what}`);
					}
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
			};

			it('asks for the lock with a statement that answers at once, never with one that waits', async () => {
				const log: string[] = [];
				const database = new FakePostgres();

				await fastPostgresLock().acquire(database.session(log));

				expect(log).toEqual([PG_LOCK_SQL]);
				expect(log.some((sql) => sql.startsWith('SELECT pg_advisory_lock('))).toBe(false);
				expect(POSTGRES_MIGRATION_RUN_LOCK_POLL_MS).toBeGreaterThan(0);
			});

			it('asks again until the holder lets go, with no statement left open in between', async () => {
				const database = new FakePostgres();
				const holder = database.session();
				const waiterLog: string[] = [];
				const lock = fastPostgresLock();
				await lock.acquire(holder);

				let acquired = false;
				const waiting = lock.acquire(database.session(waiterLog)).then(() => {
					acquired = true;
				});
				try {
					await until('3 asks for the lock by the waiter', () => waiterLog.length >= 3);

					// Refused three times and still not holding it; and nothing of the waiter is inside the database:
					// a statement that waited there would hold a snapshot, which is what the holder's
					// CREATE INDEX CONCURRENTLY deadlocked against.
					expect(acquired).toBe(false);
					expect(database.blockedStatements).toBe(0);
				} finally {
					// Also when the wait above ran out: left alone, the waiter asks every millisecond for good.
					await lock.release(holder);
					await waiting;
				}

				expect(acquired).toBe(true);
				expect(new Set(waiterLog)).toEqual(new Set([PG_LOCK_SQL]));
			});

			it('CONTROL: a lock statement that waits stays open inside the database for the whole wait', async () => {
				const database = new FakeMySql();
				const holder = database.session();
				await MYSQL_MIGRATION_RUN_LOCK.acquire(holder);

				const waiting = MYSQL_MIGRATION_RUN_LOCK.acquire(database.session());
				try {
					await until(
						'one lock statement blocked inside the database',
						() => database.blockedStatements === 1
					);
				} finally {
					await MYSQL_MIGRATION_RUN_LOCK.release(holder);
					await waiting;
				}
				expect(database.blockedStatements).toBe(0);
			});

			it('says that it waits, keeps saying so, and says when it got the lock', async () => {
				const database = new FakePostgres();
				const holder = database.session();
				const messages: string[] = [];
				const waiterLog: string[] = [];
				const lock = fastPostgresLock((message) => messages.push(message), 0);
				await lock.acquire(holder);

				const waiting = lock.acquire(database.session(waiterLog));
				try {
					await until('3 asks for the lock by the waiter', () => waiterLog.length >= 3);
				} finally {
					// Also when the wait above ran out: the waiter would go on asking, and reporting, for good.
					await lock.release(holder);
					await waiting;
				}

				expect(messages[0]).toBe(
					'Another process is running the database migrations: waiting for it to finish.'
				);
				expect(messages[1]).toMatch(
					/^Still waiting for the database migrations of another process \(\d+ s\)\.$/
				);
				expect(messages[messages.length - 1]).toMatch(/^Migration run lock acquired after \d+ s\.$/);
			});

			it('says nothing when the lock is free', async () => {
				const messages: string[] = [];

				await fastPostgresLock((message) => messages.push(message)).acquire(new FakePostgres().session());

				expect(messages).toEqual([]);
			});

			it.each([[true], ['t'], ['true']])('reads %p as "this session holds the lock"', async (acquired) => {
				const query = jest.fn(async () => [{ acquired }]);

				await fastPostgresLock().acquire({ query } as unknown as QueryRunner);

				expect(query).toHaveBeenCalledTimes(1);
			});

			it('does not run when asking for the lock fails, and pools the session that never held it', async () => {
				const log: string[] = [];
				const queryRunner = {
					connect: async () => void log.push('connect'),
					release: async () => void log.push('release'),
					query: async (sql: string) => {
						log.push(sql);
						throw new Error('connection lost');
					}
				} as unknown as QueryRunner;
				const run = jest.fn();

				await expect(
					withMigrationRunLock({ createQueryRunner: () => queryRunner }, run, fastPostgresLock())
				).rejects.toThrow('connection lost');

				expect(run).not.toHaveBeenCalled();
				expect(log).toEqual(['connect', PG_LOCK_SQL, 'release']);
			});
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
		// Every case starts without the setting, whatever the environment of the test run holds.
		const savedStatementTimeout = process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT;
		beforeEach(() => {
			delete process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT;
		});
		afterEach(() => {
			if (savedStatementTimeout === undefined) {
				delete process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT;
			} else {
				process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT = savedStatementTimeout;
			}
		});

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
			// Between the lock and the migrations the session's statement timeout is lifted, and given back after.
			expect(log).toEqual([
				'connect',
				PG_LOCK_SQL,
				PG_SHOW_TIMEOUT_SQL,
				PG_SET_TIMEOUT_SQL,
				'execute',
				PG_RESET_TIMEOUT_SQL,
				PG_UNLOCK_SQL,
				'release'
			]);
		});

		describe('DB_MIGRATIONS_STATEMENT_TIMEOUT on Postgres', () => {
			const postgresDataSource = (createQueryRunner: () => QueryRunner) => ({
				options: { type: 'postgres', migrationsTransactionMode: 'each' },
				isInitialized: true,
				createQueryRunner,
				driver: { options: {}, database: undefined, buildTableName: (name: string) => name }
			});

			it('leaves the session with its own timeout when the value is keep', async () => {
				process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT = 'keep';
				const log: string[] = [];
				const queryRunner = new FakePostgres().session(log);
				jest.spyOn(MigrationExecutor.prototype, 'executePendingMigrations').mockImplementation(async () => {
					log.push('execute');
					return [];
				});

				await runMigrations(postgresDataSource(() => queryRunner));

				expect(log).toEqual(['connect', PG_LOCK_SQL, 'execute', PG_UNLOCK_SQL, 'release']);
			});

			it('refuses a value it cannot read before it takes a connection or the lock', async () => {
				process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT = '6h';
				const createQueryRunner = jest.fn();

				await expect(runMigrations(postgresDataSource(createQueryRunner))).rejects.toThrow(
					'DB_MIGRATIONS_STATEMENT_TIMEOUT'
				);
				expect(createQueryRunner).not.toHaveBeenCalled();
			});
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
