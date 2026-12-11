// cspell:ignore indisvalid indexrelid relname locktype classid objid objsubid
/**
 * The migration run lock against a real Postgres: the deadlock of 2026-12-09, and its fix.
 *
 * Two API processes booted against one database. The first took the run lock and ran a migration that
 * builds an index CONCURRENTLY; the second waited for the lock inside `SELECT pg_advisory_lock(...)`. A
 * waiting statement holds a snapshot, and `CREATE INDEX CONCURRENTLY` waits for every older snapshot of
 * the database: each waited for the other, Postgres failed the index build with "deadlock detected" and
 * left an INVALID index behind, the run failed, and the two processes swapped roles, for 90 minutes.
 *
 * The CONTROL case reproduces that with the statement the lock used to wait in. The other cases run the
 * lock as it is now, which asks with `pg_try_advisory_lock` and keeps no statement open while it waits.
 *
 * Needs a Postgres the spec may create tables in, so it is skipped unless GAUZY_TEST_POSTGRES_URL is set:
 *
 *   docker run --rm -d -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55481:5432 postgres:18
 *   GAUZY_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:55481/postgres \
 *     yarn jest -c packages/core/jest.config.ts --rootDir packages/core src/lib/database/migration-run-lock.postgres
 */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	MIGRATION_RUN_LOCK_KEYS,
	MigrationLockingDataSource,
	createPostgresMigrationRunLock
} from './migration-run-lock';

const POSTGRES_URL = process.env.GAUZY_TEST_POSTGRES_URL;
const describePostgres = POSTGRES_URL ? describe : describe.skip;

/** Postgres's SQLSTATE for "deadlock detected". */
const DEADLOCK_DETECTED = '40P01';

const SUFFIX = randomBytes(4).toString('hex');
const TABLE = `migration_run_lock_spec_${SUFFIX}`;
const INDEX = `IDX_migration_run_lock_spec_${SUFFIX}`;
const MIGRATIONS_TABLE = `migrations_run_lock_spec_${SUFFIX}`;
const KEYS = [...MIGRATION_RUN_LOCK_KEYS];

/** How long the migration below sleeps before it builds its index; set from the server's deadlock_timeout. */
let secondsBeforeTheIndexBuild = 0;

/** A migration shaped like Gauzy's own concurrent index builds: outside a transaction, one statement. */
class BuildIndexConcurrently1790000099000 implements MigrationInterface {
	name = 'BuildIndexConcurrently1790000099000';
	/** `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block. */
	transaction = false;

	async up(queryRunner: QueryRunner): Promise<void> {
		// Long enough for the other process to have waited past the server's deadlock check.
		await queryRunner.query('SELECT pg_sleep($1)', [secondsBeforeTheIndexBuild]);
		await queryRunner.query(`CREATE INDEX CONCURRENTLY "${INDEX}" ON "${TABLE}" ("value")`);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`DROP INDEX IF EXISTS "${INDEX}"`);
	}
}

/** Postgres's SQLSTATE for a statement cancelled by `statement_timeout`. */
const QUERY_CANCELED = '57014';

/** The statement timeout the sessions of the timeout cases come with, as a role's or a server's default would be. */
const SESSION_STATEMENT_TIMEOUT_MS = 300;
/** How long their migrations take: well past that timeout. */
const SECONDS_PAST_THE_TIMEOUT = 1;

/** Outlasts its session's statement timeout outside a transaction, as a concurrent index build does. */
class OutlastsTheTimeoutOutsideATransaction1790000099100 implements MigrationInterface {
	name = 'OutlastsTheTimeoutOutsideATransaction1790000099100';
	transaction = false;

	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query('SELECT pg_sleep($1)', [SECONDS_PAST_THE_TIMEOUT]);
	}

	async down(): Promise<void> {
		return undefined;
	}
}

/** The same inside the transaction every other migration runs in. */
class OutlastsTheTimeoutInATransaction1790000099200 implements MigrationInterface {
	name = 'OutlastsTheTimeoutInATransaction1790000099200';

	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query('SELECT pg_sleep($1)', [SECONDS_PAST_THE_TIMEOUT]);
	}

	async down(): Promise<void> {
		return undefined;
	}
}

jest.setTimeout(120_000);

describePostgres('migration run lock on a real Postgres', () => {
	let holder: Client;
	let waiter: Client;
	let observer: Client;
	let deadlockTimeoutMs: number;

	/** The part of a query runner the lock uses, on one session. */
	const runnerOf = (client: Client) =>
		({
			query: async (sql: string, parameters?: unknown[]) => (await client.query(sql, parameters)).rows
		}) as unknown as QueryRunner;

	const connect = async (): Promise<Client> => {
		const client = new Client({ connectionString: POSTGRES_URL });
		await client.connect();
		return client;
	};

	/** The error a statement ended with, or none. */
	const outcome = async (statement: Promise<unknown>): Promise<{ code?: string } | undefined> =>
		statement.then(
			() => undefined,
			(error: { code?: string }) => error
		);

	/** Whether the index exists and Postgres will use it; `undefined` when there is none. */
	const indexIsValid = async (): Promise<boolean | undefined> => {
		const { rows } = await observer.query(
			`SELECT i.indisvalid AS "valid" FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`,
			[INDEX]
		);
		return rows[0]?.valid;
	};

	/** How many sessions of this database hold the run lock, and how many wait for it inside a statement. */
	const runLock = async (): Promise<{ held: number; waiting: number }> => {
		const { rows } = await observer.query(
			`SELECT count(*) FILTER (WHERE granted)::int AS "held", count(*) FILTER (WHERE NOT granted)::int AS "waiting"
			   FROM pg_locks
			  WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND objsubid = 2
			    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
			KEYS
		);
		return rows[0];
	};

	/**
	 * Returns once `condition` holds; fails after `deadlineMs`, or as soon as `condition` throws.
	 *
	 * Without the deadline a condition that never holds was left to Jest's timeout, which only reports the
	 * case as failed: this loop went on asking the database, and the `finally` of the case, which gives the
	 * run lock back on both sessions, was never reached. Both waits below end within one round trip to the
	 * database, so the default is far above them and far below the 120 s a case has.
	 */
	const until = async (
		what: string,
		condition: () => boolean | Promise<boolean>,
		deadlineMs = 20_000
	): Promise<void> => {
		const startedAt = Date.now();
		while (!(await condition())) {
			if (Date.now() - startedAt > deadlineMs) {
				throw new Error(`Not within ${deadlineMs} ms: ${what}`);
			}
			await sleep(25);
		}
	};

	beforeAll(async () => {
		[holder, waiter, observer] = await Promise.all([connect(), connect(), connect()]);
		const { rows } = await observer.query(
			`SELECT setting::int AS "ms" FROM pg_settings WHERE name = 'deadlock_timeout'`
		);
		deadlockTimeoutMs = rows[0].ms;
		secondsBeforeTheIndexBuild = (deadlockTimeoutMs + 500) / 1000;
		await observer.query(`CREATE TABLE "${TABLE}" ("id" serial PRIMARY KEY, "value" integer NOT NULL)`);
		await observer.query(`INSERT INTO "${TABLE}" ("value") SELECT generate_series(1, 1000)`);
	});

	afterEach(async () => {
		await observer.query(`DROP INDEX IF EXISTS "${INDEX}"`);
	});

	afterAll(async () => {
		await observer.query(`DROP TABLE IF EXISTS "${TABLE}"`);
		await observer.query(`DROP TABLE IF EXISTS "${MIGRATIONS_TABLE}"`);
		await Promise.all([holder.end(), waiter.end(), observer.end()]);
	});

	it('CONTROL: a process waiting inside pg_advisory_lock deadlocks the index the holder builds concurrently', async () => {
		await holder.query('SELECT pg_advisory_lock($1, $2)', KEYS);
		const waiting = outcome(waiter.query('SELECT pg_advisory_lock($1, $2)', KEYS));
		let waited: { code?: string } | undefined;
		try {
			await until('one session waiting inside pg_advisory_lock', async () => (await runLock()).waiting === 1);
			// Past the waiter's own deadlock check, which finds nothing yet: the holder is not waiting for anyone.
			await sleep(deadlockTimeoutMs + 500);

			const build = await outcome(holder.query(`CREATE INDEX CONCURRENTLY "${INDEX}" ON "${TABLE}" ("value")`));

			// The index build is the victim, and what it leaves is an index Postgres never uses.
			expect(build?.code).toBe(DEADLOCK_DETECTED);
			expect(await indexIsValid()).toBe(false);
		} finally {
			// Whatever the assertions said, both sessions let the lock go: the next case uses them again.
			await holder.query('SELECT pg_advisory_unlock($1, $2)', KEYS);
			waited = await waiting;
			await waiter.query('SELECT pg_advisory_unlock($1, $2)', KEYS);
		}
		expect(waited).toBeUndefined();
	});

	it('a process asking with pg_try_advisory_lock lets the holder build its index, then gets the lock', async () => {
		const messages: string[] = [];
		const lock = createPostgresMigrationRunLock({ pollMs: 50, log: (message) => messages.push(message) });
		await lock.acquire(runnerOf(holder));

		let acquired = false;
		let holderHasReleased = false;
		const waiting = lock.acquire(runnerOf(waiter)).then(() => {
			acquired = true;
		});
		try {
			await until('the first message of the process waiting for the lock', () => messages.length > 0);
			// As long as the CONTROL waited before its index build.
			await sleep(deadlockTimeoutMs + 500);

			// No statement of the waiter is open inside the database.
			expect(await runLock()).toEqual({ held: 1, waiting: 0 });

			const build = await outcome(holder.query(`CREATE INDEX CONCURRENTLY "${INDEX}" ON "${TABLE}" ("value")`));

			expect(build).toBeUndefined();
			expect(await indexIsValid()).toBe(true);
			expect(acquired).toBe(false);

			await lock.release(runnerOf(holder));
			holderHasReleased = true;
			await waiting;

			expect(acquired).toBe(true);
			expect(await runLock()).toEqual({ held: 1, waiting: 0 });
		} finally {
			// Whatever the assertions said, both sessions let the lock go: the next case uses them again.
			if (!holderHasReleased) {
				await lock.release(runnerOf(holder));
			}
			await waiting.catch(() => undefined);
			await lock.release(runnerOf(waiter));
		}
		expect(await runLock()).toEqual({ held: 0, waiting: 0 });
	});

	it('two processes running the same concurrent index migration at once: built once, recorded once', async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		const process = () =>
			new MigrationLockingDataSource({
				type: 'postgres',
				url: POSTGRES_URL,
				migrations: [BuildIndexConcurrently1790000099000],
				migrationsTableName: MIGRATIONS_TABLE,
				migrationsTransactionMode: 'each'
			});
		const [first, second] = [process(), process()];

		try {
			// Both connect before anything is checked, so a source that did connect is closed below even when
			// the other one could not.
			const connected = await Promise.allSettled([first.initialize(), second.initialize()]);
			for (const result of connected) {
				if (result.status === 'rejected') {
					throw result.reason;
				}
			}

			const [byFirst, bySecond] = await Promise.all([
				first.runMigrations({ transaction: 'each' }),
				second.runMigrations({ transaction: 'each' })
			]);

			expect([...byFirst, ...bySecond].map((migration) => migration.name)).toEqual([
				'BuildIndexConcurrently1790000099000'
			]);
			expect(await indexIsValid()).toBe(true);
			const { rows } = await observer.query(`SELECT "name" FROM "${MIGRATIONS_TABLE}"`);
			expect(rows).toEqual([{ name: 'BuildIndexConcurrently1790000099000' }]);
			expect(await runLock()).toEqual({ held: 0, waiting: 0 });
		} finally {
			jest.restoreAllMocks();
			await Promise.all(
				[first, second].filter((source) => source.isInitialized).map((source) => source.destroy())
			);
		}
	});

	describe('a session that comes with a statement timeout', () => {
		const savedSetting = process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT;
		const tables: string[] = [];

		/**
		 * One process whose only pooled session has a 300 ms statement timeout from its start, which is how a
		 * limit set on the role, the database or the server reaches it too.
		 */
		const processWithTheTimeout = (migrationsTable: string) => {
			tables.push(migrationsTable);
			return new MigrationLockingDataSource({
				type: 'postgres',
				url: POSTGRES_URL,
				migrations: [
					OutlastsTheTimeoutOutsideATransaction1790000099100,
					OutlastsTheTimeoutInATransaction1790000099200
				],
				migrationsTableName: migrationsTable,
				migrationsTransactionMode: 'each',
				extra: { max: 1, statement_timeout: SESSION_STATEMENT_TIMEOUT_MS }
			});
		};

		const recorded = async (migrationsTable: string): Promise<string[]> => {
			const { rows } = await observer.query(`SELECT "name" FROM "${migrationsTable}" ORDER BY "id"`);
			return rows.map((row: { name: string }) => row.name);
		};

		beforeEach(() => {
			jest.spyOn(console, 'log').mockImplementation(() => undefined);
		});

		afterEach(() => {
			jest.restoreAllMocks();
			if (savedSetting === undefined) {
				delete process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT;
			} else {
				process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT = savedSetting;
			}
		});

		afterAll(async () => {
			for (const table of tables) {
				await observer.query(`DROP TABLE IF EXISTS "${table}"`);
			}
		});

		it('runs migrations that outlast it to the end, and has its timeout back when the run is over', async () => {
			delete process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT;
			const migrationsTable = `migrations_timeout_lifted_spec_${SUFFIX}`;
			const source = processWithTheTimeout(migrationsTable);
			try {
				await source.initialize();
				// The limit is real: the same statement the migrations run is cancelled outside a run.
				const before = await outcome(source.query('SELECT pg_sleep($1)', [SECONDS_PAST_THE_TIMEOUT]));
				expect(before?.code).toBe(QUERY_CANCELED);

				const ran = await source.runMigrations({ transaction: 'each' });

				expect(ran.map((migration) => migration.name)).toEqual([
					'OutlastsTheTimeoutOutsideATransaction1790000099100',
					'OutlastsTheTimeoutInATransaction1790000099200'
				]);
				expect(await recorded(migrationsTable)).toEqual(ran.map((migration) => migration.name));
				// The pool has one session, so this is the one that ran the migrations.
				expect(await source.query('SHOW statement_timeout')).toEqual([
					{ statement_timeout: `${SESSION_STATEMENT_TIMEOUT_MS}ms` }
				]);
				const after = await outcome(source.query('SELECT pg_sleep($1)', [SECONDS_PAST_THE_TIMEOUT]));
				expect(after?.code).toBe(QUERY_CANCELED);
				expect(await runLock()).toEqual({ held: 0, waiting: 0 });
			} finally {
				if (source.isInitialized) {
					await source.destroy();
				}
			}
		});

		it('CONTROL: with DB_MIGRATIONS_STATEMENT_TIMEOUT=keep the first of them is cancelled', async () => {
			process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT = 'keep';
			const migrationsTable = `migrations_timeout_kept_spec_${SUFFIX}`;
			const source = processWithTheTimeout(migrationsTable);
			try {
				await source.initialize();

				const run = await outcome(source.runMigrations({ transaction: 'each' }));

				expect(run?.code).toBe(QUERY_CANCELED);
				expect(await recorded(migrationsTable)).toEqual([]);
				expect(await runLock()).toEqual({ held: 0, waiting: 0 });
			} finally {
				if (source.isInitialized) {
					await source.destroy();
				}
			}
		});

		it('gives the migrations the limit DB_MIGRATIONS_STATEMENT_TIMEOUT names, when it names one', async () => {
			// Shorter than the migrations, and not the session's own 300 ms: the run is cancelled by this one.
			process.env.DB_MIGRATIONS_STATEMENT_TIMEOUT = '600';
			const migrationsTable = `migrations_timeout_named_spec_${SUFFIX}`;
			const source = processWithTheTimeout(migrationsTable);
			let shownDuringTheRun: string | undefined;
			const up = jest
				.spyOn(OutlastsTheTimeoutOutsideATransaction1790000099100.prototype, 'up')
				.mockImplementation(async (queryRunner: QueryRunner) => {
					const [row] = await queryRunner.query('SHOW statement_timeout');
					shownDuringTheRun = row.statement_timeout;
					await queryRunner.query('SELECT pg_sleep($1)', [SECONDS_PAST_THE_TIMEOUT]);
				});
			try {
				await source.initialize();

				const run = await outcome(source.runMigrations({ transaction: 'each' }));

				expect(up).toHaveBeenCalled();
				expect(shownDuringTheRun).toBe('600ms');
				expect(run?.code).toBe(QUERY_CANCELED);
				expect(await source.query('SHOW statement_timeout')).toEqual([
					{ statement_timeout: `${SESSION_STATEMENT_TIMEOUT_MS}ms` }
				]);
			} finally {
				if (source.isInitialized) {
					await source.destroy();
				}
			}
		});
	});
});
