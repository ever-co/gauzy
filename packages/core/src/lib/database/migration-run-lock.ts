import { createHash } from 'node:crypto';
import { DataSource, Migration, MigrationExecutor, QueryRunner } from 'typeorm';
import { DatabaseTypeEnum } from '@gauzy/config';
import { withExpressionIndexesLeftToMigrations } from './expression-index-synchronization';
import {
	recordMigratedGeneratedColumns,
	takeKeyColumnGenerations,
	withKeyColumnGenerations
} from './generated-column-synchronization';
import { MYSQL_DRIVERS } from './migration-helpers';

/**
 * The Postgres advisory lock held around a whole migration run (two fixed 32-bit keys). The two-key
 * form is a key space of its own in Postgres, so it can never collide with the single-key locks that
 * individual migrations take on their own timestamps (e.g. `1790000021000`).
 */
export const MIGRATION_RUN_LOCK_KEYS: readonly [number, number] = [0x6761757a, 0x6d696772];

/**
 * The start of the MySQL named lock held around a whole migration run. Named locks are server-wide, so the
 * name goes on with a digest of the database's full name (MySQL refuses lock names over 64 characters): two
 * databases on one server never wait for each other, as on Postgres, where advisory locks belong to one
 * database. Individual migrations lock `gauzy:migration:<timestamp or name>`, which this name never equals.
 */
export const MYSQL_MIGRATION_RUN_LOCK_PREFIX = 'gauzy:migration-run:';

/** Hex characters of the SHA-256 kept after the prefix: 60 characters in all. */
const MYSQL_MIGRATION_RUN_LOCK_DIGEST_LENGTH = 40;

/**
 * How long a MySQL run waits for the lock. Finite because MariaDB refuses the negative timeout MySQL reads as
 * "wait forever"; a wait that long means a holder that never let go, and the run fails naming the lock.
 */
export const MYSQL_MIGRATION_RUN_LOCK_TIMEOUT_SECONDS = 3600;

/** The MySQL run lock's name for one database, from its full name. */
export function mysqlMigrationRunLockName(database: string): string {
	const digest = createHash('sha256').update(database).digest('hex');
	const shortDigest = digest.slice(0, MYSQL_MIGRATION_RUN_LOCK_DIGEST_LENGTH);
	return `${MYSQL_MIGRATION_RUN_LOCK_PREFIX}${shortDigest}`;
}

type RunMigrationsOptions = Parameters<DataSource['runMigrations']>[0];

/** How one dialect takes and releases the run lock, and ends a session that may still hold it. */
export interface MigrationRunLock {
	acquire(queryRunner: QueryRunner): Promise<void>;
	release(queryRunner: QueryRunner): Promise<void>;
	discardSession(queryRunner: QueryRunner): Promise<void>;
}

export const POSTGRES_MIGRATION_RUN_LOCK: MigrationRunLock = {
	acquire: async (queryRunner) => {
		await queryRunner.query('SELECT pg_advisory_lock($1, $2)', [...MIGRATION_RUN_LOCK_KEYS]);
	},
	release: async (queryRunner) => {
		await queryRunner.query('SELECT pg_advisory_unlock($1, $2)', [...MIGRATION_RUN_LOCK_KEYS]);
	},
	discardSession: discardPostgresSession
};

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
 */
export async function withMigrationRunLock<T>(
	dataSource: Pick<DataSource, 'createQueryRunner'>,
	run: (queryRunner: QueryRunner) => Promise<T>,
	runLock: MigrationRunLock = POSTGRES_MIGRATION_RUN_LOCK
): Promise<T> {
	const queryRunner = dataSource.createQueryRunner();
	let lockMayBeHeld = false;
	try {
		await queryRunner.connect();
		await runLock.acquire(queryRunner);
		lockMayBeHeld = true;
		try {
			return await run(queryRunner);
		} finally {
			// A failed unlock must not hide the run's own error; the session is discarded below instead.
			const unlocked = await unlock(queryRunner, runLock);
			lockMayBeHeld = !unlocked;
		}
	} finally {
		if (lockMayBeHeld) {
			await runLock.discardSession(queryRunner);
		} else {
			await queryRunner.release();
		}
	}
}

/** Releases the lock, after rolling back anything a failed migration left open; false if that failed. */
async function unlock(queryRunner: QueryRunner, runLock: MigrationRunLock): Promise<boolean> {
	try {
		if (queryRunner.isTransactionActive) {
			await queryRunner.rollbackTransaction();
		}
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
	const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
	const database = String(row?.database ?? '');
	return mysqlMigrationRunLockName(database);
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
 * The Gauzy API and the Teams API run the same image against one database, and both run the pending
 * migrations when they boot (`migrationsRun`). TypeORM reads the executed migrations, runs the missing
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
			runLock
		);
	}
}
