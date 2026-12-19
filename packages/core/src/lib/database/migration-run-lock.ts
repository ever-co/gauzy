import { setTimeout as sleep } from 'node:timers/promises';
import { DataSource, Migration, MigrationExecutor, QueryRunner } from 'typeorm';
import { DatabaseTypeEnum, migrationsStatementTimeoutMs } from '@gauzy/config';
import { withExpressionIndexesLeftToMigrations } from './expression-index-synchronization';
import {
	recordMigratedGeneratedColumns,
	takeKeyColumnGenerations,
	withKeyColumnGenerations
} from './generated-column-synchronization';
import { databaseScopedMysqlLockName, MYSQL_DRIVERS, readDatabaseScopedMysqlLockName } from './migration-helpers';

/**
 * The Postgres advisory lock held around a whole migration run (two fixed 32-bit keys). The two-key
 * form is a key space of its own in Postgres, so it can never collide with the single-key locks that
 * individual migrations take on their own timestamps (e.g. `1790000021000`).
 */
export const MIGRATION_RUN_LOCK_KEYS: readonly [number, number] = [0x6761757a, 0x6d696772];

/** How often a Postgres process that found the run lock taken asks for it again. */
export const POSTGRES_MIGRATION_RUN_LOCK_POLL_MS = 1000;

/** How often a Postgres process still waiting for the run lock says so. */
export const POSTGRES_MIGRATION_RUN_LOCK_REPORT_MS = 60_000;

/** The key the MySQL named lock held around a whole migration run is built from. */
const MYSQL_MIGRATION_RUN_LOCK_KEY = 'gauzy:migration-run';

/**
 * The start of the MySQL named lock held around a whole migration run. Named locks are server-wide, so the
 * name goes on with a digest of the database's full name (MySQL refuses lock names over 64 characters): two
 * databases on one server never wait for each other, as on Postgres, where advisory locks belong to one
 * database. Individual migrations lock `gauzy:migration:<timestamp or name>`, which this name never equals.
 */
export const MYSQL_MIGRATION_RUN_LOCK_PREFIX = `${MYSQL_MIGRATION_RUN_LOCK_KEY}:`;

/**
 * How long a MySQL run waits for the lock. Finite because MariaDB refuses the negative timeout MySQL reads as
 * "wait forever"; a wait that long means a holder that never let go, and the run fails naming the lock.
 */
export const MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS = 3600;

/** The MySQL run lock's name for one database, from its full name. */
export function mysqlMigrationRunLockName(database: string): string {
	return databaseScopedMysqlLockName(MYSQL_MIGRATION_RUN_LOCK_KEY, database);
}

type RunMigrationsOptions = Parameters<DataSource['runMigrations']>[0];

/** How one dialect takes and releases the run lock, and ends a session that may still hold it. */
export interface MigrationRunLock {
	acquire(queryRunner: QueryRunner): Promise<void>;
	release(queryRunner: QueryRunner): Promise<void>;
	discardSession(queryRunner: QueryRunner): Promise<void>;
}

/**
 * What a run changes on the session that holds the lock, and how it takes that back before the session
 * returns to the pool. A session whose `restore` fails is ended, never pooled.
 */
export interface MigrationRunSession {
	prepare(queryRunner: QueryRunner): Promise<void>;
	restore(queryRunner: QueryRunner): Promise<void>;
}

export const POSTGRES_SHOW_STATEMENT_TIMEOUT_SQL = 'SHOW statement_timeout';
export const POSTGRES_SET_STATEMENT_TIMEOUT_SQL = `SELECT set_config('statement_timeout', $1, false)`;
export const POSTGRES_RESET_STATEMENT_TIMEOUT_SQL = 'RESET statement_timeout';

/** What the Postgres migration session can be given: tests silence it. */
export interface PostgresMigrationRunSessionOptions {
	/** The run's `statement_timeout` in milliseconds, 0 for none. */
	readonly statementTimeoutMs: number;
	readonly log?: (message: string) => void;
}

/**
 * Gives the migrations their own `statement_timeout` (none, unless `DB_MIGRATIONS_STATEMENT_TIMEOUT` says
 * otherwise) on the session that runs them, and gives the session its own back afterwards.
 *
 * A statement timeout protects the application from a runaway query. It comes with the session, from the
 * role (`ALTER ROLE ... SET statement_timeout`), the database, the server or `DB_STATEMENT_TIMEOUT`, so the
 * migrations ran under it too: on 2026-12-09 a role's 60 s limit cancelled `CREATE INDEX CONCURRENTLY` on a
 * table of 21 million rows at every try, each one leaving an invalid index. Whoever runs the migrations, a
 * build that long is their work, not a runaway query.
 *
 * Set for the session, not for a transaction: a concurrent index build runs outside any transaction. That
 * needs a session of its own, as the run lock does (a direct connection, or a pooler in session mode).
 */
export function createPostgresMigrationRunSession(options: PostgresMigrationRunSessionOptions): MigrationRunSession {
	const log = options.log ?? ((message: string) => console.log(message));
	const wanted = String(options.statementTimeoutMs);

	return {
		prepare: async (queryRunner) => {
			const [row] = await queryRunner.query(POSTGRES_SHOW_STATEMENT_TIMEOUT_SQL);
			const before = String(row?.statement_timeout ?? '');
			await queryRunner.query(POSTGRES_SET_STATEMENT_TIMEOUT_SQL, [wanted]);
			// Postgres shows a limit with its unit (`1min`, `300ms`) and no limit as `0`.
			const unchanged = before === wanted || before === `${wanted}ms`;
			if (before && !unchanged) {
				const now = options.statementTimeoutMs === 0 ? 'no limit' : `${wanted} ms`;
				const session = before === '0' ? 'no limit' : before;
				log(`The migrations run with a statement timeout of their own: ${now} (the session's: ${session}).`);
			}
		},
		restore: async (queryRunner) => {
			await queryRunner.query(POSTGRES_RESET_STATEMENT_TIMEOUT_SQL);
		}
	};
}

/** The session settings of a run against this database: only Postgres has any, and none with `keep`. */
function migrationRunSessionFor(options: { readonly type?: string }): MigrationRunSession | undefined {
	if (String(options.type) !== DatabaseTypeEnum.postgres) {
		return undefined;
	}
	const statementTimeoutMs = migrationsStatementTimeoutMs();
	return statementTimeoutMs === undefined ? undefined : createPostgresMigrationRunSession({ statementTimeoutMs });
}

/** One try for the run lock: answers at once, true when this session now holds it. */
export const POSTGRES_TRY_LOCK_SQL = 'SELECT pg_try_advisory_lock($1, $2) AS "acquired"';
export const POSTGRES_UNLOCK_SQL = 'SELECT pg_advisory_unlock($1, $2)';

/** What the wait for the Postgres run lock can be given: tests shorten it and silence it. */
export interface PostgresMigrationRunLockOptions {
	/** Milliseconds between two tries. */
	readonly pollMs?: number;
	/** Milliseconds between two "still waiting" lines. */
	readonly reportMs?: number;
	readonly log?: (message: string) => void;
}

/**
 * The Postgres run lock, taken by ASKING for it (`pg_try_advisory_lock`) every `pollMs` until it is free,
 * never by waiting inside `pg_advisory_lock`.
 *
 * A session blocked inside `SELECT pg_advisory_lock(...)` is in the middle of a statement, so it holds a
 * snapshot for as long as it waits. `CREATE INDEX CONCURRENTLY` waits for every transaction of the database
 * whose snapshot is older than its own before each of its later phases. With the lock holder building such an
 * index and a second process waiting for the lock, each waited for the other: Postgres reported a deadlock,
 * failed the index build, the migration run failed, the waiting process took the lock and met the same
 * deadlock against the first one, now retrying. Two booting API processes repeated that for 90 minutes on
 * 2026-12-09, every round a full index build written to the WAL.
 *
 * Each try is one short statement that never blocks; between two tries the session is idle, in no
 * transaction and with no snapshot, so the holder's index builds never wait for it.
 */
export function createPostgresMigrationRunLock(options: PostgresMigrationRunLockOptions = {}): MigrationRunLock {
	const pollMs = options.pollMs ?? POSTGRES_MIGRATION_RUN_LOCK_POLL_MS;
	const reportMs = options.reportMs ?? POSTGRES_MIGRATION_RUN_LOCK_REPORT_MS;
	const log = options.log ?? ((message: string) => console.log(message));

	return {
		acquire: async (queryRunner) => {
			const startedAt = Date.now();
			let reportedAt: number | undefined;
			for (;;) {
				const [row] = await queryRunner.query(POSTGRES_TRY_LOCK_SQL, [...MIGRATION_RUN_LOCK_KEYS]);
				if (isTrue(row?.acquired)) {
					if (reportedAt !== undefined) {
						log(`Migration run lock acquired after ${secondsSince(startedAt)} s.`);
					}
					return;
				}
				const now = Date.now();
				if (reportedAt === undefined) {
					log('Another process is running the database migrations: waiting for it to finish.');
					reportedAt = now;
				} else if (now - reportedAt >= reportMs) {
					log(`Still waiting for the database migrations of another process (${secondsSince(startedAt)} s).`);
					reportedAt = now;
				}
				await sleep(pollMs);
			}
		},
		release: async (queryRunner) => {
			await queryRunner.query(POSTGRES_UNLOCK_SQL, [...MIGRATION_RUN_LOCK_KEYS]);
		},
		discardSession: discardPostgresSession
	};
}

export const POSTGRES_MIGRATION_RUN_LOCK: MigrationRunLock = createPostgresMigrationRunLock();

/** A Postgres boolean as the driver hands it over (`true`), or as text (`t`, `true`). */
function isTrue(value: unknown): boolean {
	return value === true || value === 't' || value === 'true';
}

function secondsSince(startedAt: number): number {
	return Math.round((Date.now() - startedAt) / 1000);
}

export const MYSQL_MIGRATION_RUN_LOCK: MigrationRunLock = {
	acquire: acquireMySqlRunLock,
	release: async (queryRunner) => {
		const name = await readMySqlRunLockName(queryRunner);
		await queryRunner.query('SELECT RELEASE_LOCK(?)', [name]);
	},
	discardSession: discardMySqlSession
};

/** The run lock of this database, or none (SQLite). */
function migrationRunLockFor(options: { readonly type?: string }): MigrationRunLock | undefined {
	const type = String(options.type);
	if (type === DatabaseTypeEnum.postgres) {
		return POSTGRES_MIGRATION_RUN_LOCK;
	}
	if (MYSQL_DRIVERS.includes(type)) {
		return MYSQL_MIGRATION_RUN_LOCK;
	}
	return undefined;
}

/** Whether runs against this database take the cross-process lock (Postgres and MySQL). */
export function usesMigrationRunLock(options: { readonly type?: string }): boolean {
	return migrationRunLockFor(options) !== undefined;
}

/**
 * Runs `run` while holding the migration-run lock, on the connection that holds it.
 *
 * Session-level rather than transaction-level: with `migrationsTransactionMode: 'each'` every migration
 * commits on its own, and the lock has to outlast all of them. Postgres and MySQL also release it when the
 * session ends, so a process that dies mid-run cannot leave the others waiting. If the explicit unlock
 * fails, the session is discarded rather than returned to the pool, where it would keep the lock.
 *
 * `session`, when given, is what the run changes on that connection (Postgres: its statement timeout). It is
 * applied once the lock is held and taken back before the lock is released; a session that could not be put
 * back as it was is discarded too.
 */
export async function withMigrationRunLock<T>(
	dataSource: Pick<DataSource, 'createQueryRunner'>,
	run: (queryRunner: QueryRunner) => Promise<T>,
	runLock: MigrationRunLock = POSTGRES_MIGRATION_RUN_LOCK,
	session?: MigrationRunSession
): Promise<T> {
	const queryRunner = dataSource.createQueryRunner();
	// True while the session holds the lock or the run's settings: it must not go back to the pool like that.
	let sessionIsTaken = false;
	try {
		await queryRunner.connect();
		await runLock.acquire(queryRunner);
		sessionIsTaken = true;
		try {
			await session?.prepare(queryRunner);
			return await run(queryRunner);
		} finally {
			// A failed unlock must not hide the run's own error; the session is discarded below instead.
			const givenBack = await unlock(queryRunner, runLock, session);
			sessionIsTaken = !givenBack;
		}
	} finally {
		if (sessionIsTaken) {
			await runLock.discardSession(queryRunner);
		} else {
			await queryRunner.release();
		}
	}
}

/**
 * Rolls back anything a failed migration left open, takes the run's session settings back, then releases the
 * lock; false if any of that failed.
 */
async function unlock(
	queryRunner: QueryRunner,
	runLock: MigrationRunLock,
	session?: MigrationRunSession
): Promise<boolean> {
	try {
		if (queryRunner.isTransactionActive) {
			await queryRunner.rollbackTransaction();
		}
		await session?.restore(queryRunner);
		await runLock.release(queryRunner);
		return true;
	} catch {
		return false;
	}
}

/**
 * Takes the MySQL run lock. `GET_LOCK` answers 1 once the lock is held, 0 when the wait timed out and NULL on
 * an error; only 1 lets the run go on.
 */
async function acquireMySqlRunLock(queryRunner: QueryRunner): Promise<void> {
	const name = await readMySqlRunLockName(queryRunner);
	const [row] = await queryRunner.query('SELECT GET_LOCK(?, ?) AS `acquired`', [
		name,
		MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS
	]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(
			`Could not acquire the MySQL migration run lock ${name} within ${MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS} seconds: another process may still be running the migrations.`
		);
	}
}

/** The run lock's name for the database this session uses. */
async function readMySqlRunLockName(queryRunner: QueryRunner): Promise<string> {
	return readDatabaseScopedMysqlLockName(queryRunner, MYSQL_MIGRATION_RUN_LOCK_KEY);
}

/**
 * Ends the session instead of pooling it. TypeORM's Postgres query runner releases with an error
 * through `releasePostgresConnection`, which makes pg-pool destroy the client rather than reuse it;
 * should that internal ever go away, this falls back to a plain release (the pool's idle timeout then
 * ends the session).
 */
async function discardPostgresSession(queryRunner: QueryRunner): Promise<void> {
	const releaseWithError = (queryRunner as unknown as { releasePostgresConnection?: (error: Error) => Promise<void> })
		.releasePostgresConnection;
	if (typeof releaseWithError === 'function') {
		await releaseWithError.call(
			queryRunner,
			new Error('Discarding the session: the migration run lock may still be held.')
		);
	} else {
		await queryRunner.release();
	}
}

/**
 * Ends the session instead of pooling it. TypeORM's MySQL query runner keeps its mysql2 pool connection in
 * `databaseConnection`, whose `destroy()` takes it out of the pool and closes it; MySQL then drops the named
 * locks of that session. Should that internal ever go away, this falls back to a plain release, and the lock
 * stays with that pooled session until it closes (Gauzy's pool keeps every idle connection open).
 */
async function discardMySqlSession(queryRunner: QueryRunner): Promise<void> {
	const connection = (queryRunner as unknown as { databaseConnection?: { destroy?: () => void } }).databaseConnection;
	const destroy = connection?.destroy;
	if (typeof destroy === 'function') {
		destroy.call(connection);
	} else {
		await queryRunner.release();
	}
}

/**
 * A `DataSource` whose migration runs are one-at-a-time across processes on Postgres and MySQL.
 *
 * The Gauzy API and the Teams API run the same image against one database, and unless `DB_MIGRATIONS_RUN=false`
 * both run the pending migrations when they boot (`migrationsRun`). TypeORM reads the executed migrations, runs the missing
 * ones and records each — and nothing stopped the second process from reading that list before the
 * first had written to it. Each migration then ran twice (harmlessly: they are idempotent, and the
 * newer ones serialize their own statements with an advisory lock) and was RECORDED twice, two rows
 * per migration in `migrations`. Holding one lock around the whole run makes the second process wait,
 * then read a list that already holds the first one's rows: it finds nothing pending.
 *
 * On MySQL a migration's own named lock does not close that gap: it is released when `up()` returns, and
 * TypeORM commits the migration's transaction after that, so a second process could take the lock, read
 * before the commit and insert the same seed rows again. The run lock is held across every commit.
 *
 * Used for every Gauzy data source that runs migrations: the application's (`DatabaseModule`), the
 * migration CLI and the seeder. SQLite runs exactly as before.
 *
 * Its schema synchronization (`DB_SYNCHRONIZE`, development only) leaves to the migrations the indexes
 * PostgreSQL holds on an expression, which TypeORM cannot read (see expression-index-synchronization.ts), and records
 * on MySQL the expression of the generated columns the migrations created (see generated-column-synchronization.ts).
 * The MySQL key columns of the unique rules keep their generation only while the schema is built, so no query of the
 * application reads them back.
 */
export class MigrationLockingDataSource extends DataSource {
	protected override async buildMetadatas(): Promise<void> {
		await super.buildMetadatas();
		takeKeyColumnGenerations(this);
	}

	override async synchronize(dropBeforeSync = false): Promise<void> {
		return withKeyColumnGenerations(this, async () => {
			// Not connected, TypeORM's own method throws the right error; dropped first, the schema holds nothing to keep.
			const keepsTheSchema = this.isInitialized && !dropBeforeSync;
			if (!keepsTheSchema) {
				return super.synchronize(dropBeforeSync);
			}
			return withExpressionIndexesLeftToMigrations(this, async () => {
				await recordMigratedGeneratedColumns(this);
				return super.synchronize(dropBeforeSync);
			});
		});
	}

	override async runMigrations(options?: RunMigrationsOptions): Promise<Migration[]> {
		const runLock = migrationRunLockFor(this.options);
		if (!runLock || !this.isInitialized) {
			// SQLite, or not connected (TypeORM's own method throws the right error for that).
			return super.runMigrations(options);
		}
		return withMigrationRunLock(
			this,
			(queryRunner) => {
				// What `DataSource.runMigrations` does, on the locked connection instead of a fresh one.
				const executor = new MigrationExecutor(this, queryRunner);
				executor.transaction = options?.transaction ?? this.options.migrationsTransactionMode ?? 'all';
				executor.fake = options?.fake ?? false;
				return executor.executePendingMigrations();
			},
			runLock,
			migrationRunSessionFor(this.options)
		);
	}
}
