// cspell:ignore regclass xmin
/**
 * The boot wait of a process that does not run migrations (`DB_MIGRATIONS_RUN=false`), against a real
 * Postgres: what it reads, what it leaves open while it waits, and when it ends.
 *
 * pending-migrations.spec.ts covers the loop with the database replaced. These cases check the claims that
 * depend on the database: looking for pending migrations writes nothing (it does not even create the
 * `migrations` table), a wait that looks many times needs one connection and holds no transaction and no
 * snapshot between two looks (a snapshot is what blocks a concurrent index build of the migration run it
 * waits for, see migration-run-lock.postgres.spec.ts), and the wait ends once another process has applied the
 * migrations.
 *
 * Skipped unless GAUZY_TEST_POSTGRES_URL is set:
 *
 *   docker run --rm -d -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55481:5432 postgres:18
 *   GAUZY_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:55481/postgres \
 *     yarn jest -c packages/core/jest.config.ts --rootDir packages/core src/lib/database/pending-migrations.postgres
 */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import { DataSource, MigrationExecutor, MigrationInterface, QueryRunner } from 'typeorm';
import { listPendingMigrations, waitForAppliedMigrations } from './pending-migrations';

const POSTGRES_URL = process.env.GAUZY_TEST_POSTGRES_URL;
const describePostgres = POSTGRES_URL ? describe : describe.skip;

const SUFFIX = randomBytes(4).toString('hex');
const FIRST_TABLE = `pending_migrations_spec_a_${SUFFIX}`;
const SECOND_TABLE = `pending_migrations_spec_b_${SUFFIX}`;
const MIGRATIONS_TABLE = `migrations_pending_spec_${SUFFIX}`;
/** Names the sessions of the waiting process in pg_stat_activity. */
const WAITING_PROCESS = `gauzy-pending-spec-${SUFFIX}`;

class CreateFirstTable1790000099100 implements MigrationInterface {
	name = 'CreateFirstTable1790000099100';

	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`CREATE TABLE "${FIRST_TABLE}" ("id" integer PRIMARY KEY)`);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`DROP TABLE IF EXISTS "${FIRST_TABLE}"`);
	}
}

class CreateSecondTable1790000099200 implements MigrationInterface {
	name = 'CreateSecondTable1790000099200';

	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`CREATE TABLE "${SECOND_TABLE}" ("id" integer PRIMARY KEY)`);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`DROP TABLE IF EXISTS "${SECOND_TABLE}"`);
	}
}

const BOTH = [CreateFirstTable1790000099100, CreateSecondTable1790000099200];

jest.setTimeout(60_000);

describePostgres('pending migrations on a real Postgres', () => {
	let observer: Client;
	const opened: DataSource[] = [];

	/** A connected process that knows `migrations`; `poolSize` caps its connections. */
	const processKnowing = async (
		migrations: (new () => MigrationInterface)[],
		options: { poolSize?: number; applicationName?: string } = {}
	): Promise<DataSource> => {
		const dataSource = new DataSource({
			type: 'postgres',
			url: POSTGRES_URL,
			migrations,
			migrationsTableName: MIGRATIONS_TABLE,
			migrationsTransactionMode: 'each',
			applicationName: options.applicationName,
			...(options.poolSize ? { extra: { max: options.poolSize } } : {})
		});
		opened.push(dataSource);
		await dataSource.initialize();
		return dataSource;
	};

	const exists = async (table: string): Promise<boolean> => {
		const { rows } = await observer.query(`SELECT to_regclass($1) IS NOT NULL AS "exists"`, [`"${table}"`]);
		return rows[0].exists;
	};

	/** What the sessions of the waiting process hold right now. */
	const sessionsOfTheWaitingProcess = async (): Promise<{
		sessions: number;
		inTransaction: number;
		idleWithSnapshot: number;
	}> => {
		const { rows } = await observer.query(
			`SELECT count(*)::int AS "sessions",
			        count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS "inTransaction",
			        count(*) FILTER (WHERE state = 'idle' AND (backend_xmin IS NOT NULL OR backend_xid IS NOT NULL))::int
			          AS "idleWithSnapshot"
			   FROM pg_stat_activity
			  WHERE application_name = $1`,
			[WAITING_PROCESS]
		);
		return rows[0];
	};

	/** Returns once `condition` holds; fails after `deadlineMs`, or as soon as `condition` throws. */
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
			await sleep(10);
		}
	};

	beforeAll(async () => {
		observer = new Client({ connectionString: POSTGRES_URL });
		await observer.connect();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await Promise.all(
			opened
				.splice(0)
				.filter((dataSource) => dataSource.isInitialized)
				.map((dataSource) => dataSource.destroy())
		);
		for (const table of [FIRST_TABLE, SECOND_TABLE, MIGRATIONS_TABLE]) {
			await observer.query(`DROP TABLE IF EXISTS "${table}"`);
		}
	});

	afterAll(async () => {
		await observer.end();
	});

	it('lists every migration as pending on a database without a migrations table, and creates nothing', async () => {
		const build = await processKnowing(BOTH);

		expect(await listPendingMigrations(build)).toEqual([
			'CreateFirstTable1790000099100',
			'CreateSecondTable1790000099200'
		]);

		expect(await exists(MIGRATIONS_TABLE)).toBe(false);
		expect(await exists(FIRST_TABLE)).toBe(false);
	});

	it('waits on one connection, with no transaction or snapshot between two looks, until another process has applied the migrations', async () => {
		const looks = jest.spyOn(MigrationExecutor.prototype, 'getPendingMigrations');
		const waitingProcess = await processKnowing(BOTH, { poolSize: 1, applicationName: WAITING_PROCESS });
		const migrationRun = await processKnowing(BOTH);
		const messages: string[] = [];

		let ended = false;
		let failure: unknown;
		const waiting = waitForAppliedMigrations(waitingProcess, {
			pollMs: 5,
			log: (message) => messages.push(message)
		}).then(() => {
			ended = true;
		});
		// Handled from the start: the wait may fail while the cleanup below closes its connection. A failure
		// before that is the result of this case, reported by the next check instead of a timeout.
		waiting.catch((error) => {
			failure = error ?? new Error('The wait failed.');
		});

		try {
			// Far more looks than the pool has connections: a look that kept its connection would stop the next.
			await until('25 looks for pending migrations', () => {
				if (failure) {
					throw failure;
				}
				return looks.mock.calls.length >= 25;
			});
			expect(ended).toBe(false);
			expect(messages[0]).toContain(
				'Waiting for 2 pending database migrations (CreateFirstTable1790000099100, CreateSecondTable1790000099200)'
			);

			// Sampled while it waits: at most its one connection, never inside a transaction, and no snapshot
			// held while idle.
			for (let sample = 0; sample < 20; sample++) {
				const sessions = await sessionsOfTheWaitingProcess();
				expect(sessions.sessions).toBeLessThanOrEqual(1);
				expect(sessions.inTransaction).toBe(0);
				expect(sessions.idleWithSnapshot).toBe(0);
				await sleep(5);
			}
			// Looking wrote nothing.
			expect(await exists(MIGRATIONS_TABLE)).toBe(false);

			const applied = await migrationRun.runMigrations({ transaction: 'each' });
			expect(applied.map((migration) => migration.name)).toEqual([
				'CreateFirstTable1790000099100',
				'CreateSecondTable1790000099200'
			]);
		} finally {
			// Ends the wait whatever the assertions said: with the migrations in, or with its connection gone.
			if (!(await exists(SECOND_TABLE))) {
				await waitingProcess.destroy();
			}
			await waiting.catch(() => undefined);
		}

		expect(ended).toBe(true);
		expect(messages[messages.length - 1]).toMatch(/^Database migrations are applied \(waited \d+ s\): starting\.$/);
		expect(await listPendingMigrations(waitingProcess)).toEqual([]);
	});

	it('does not wait in a build older than the database (a rollback)', async () => {
		const newerBuild = await processKnowing(BOTH);
		await newerBuild.runMigrations({ transaction: 'each' });
		const olderBuild = await processKnowing([CreateFirstTable1790000099100]);
		const messages: string[] = [];

		await waitForAppliedMigrations(olderBuild, { pollMs: 5, log: (message) => messages.push(message) });

		expect(messages).toEqual([]);
	});
});
