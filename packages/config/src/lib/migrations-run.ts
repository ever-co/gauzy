/**
 * Who runs the database migrations: every process when it boots (the default), or one dedicated run.
 *
 * `DB_MIGRATIONS_RUN` (default `true`): `true` keeps the behaviour every installation had before the flag
 * existed, the API and the worker run the pending migrations when they boot. `false` turns that off for this
 * process: the migrations are then run once per release by `node migration.js migration:run` (the compiled
 * migration CLI shipped beside `main.js`), and the API or worker started with `false` waits at boot until the
 * database holds every migration its build knows.
 *
 * `DB_MIGRATIONS_WAIT` (default `true`, read only when `DB_MIGRATIONS_RUN=false`): `false` boots without
 * that wait, whatever the schema is.
 *
 * Why the flag exists: several API processes that share one database (replicas, or the Gauzy and Ever Teams
 * deployments) all migrated at boot. They ran one after the other under the migration run lock, yet a
 * process waiting for the lock still blocked every `CREATE INDEX CONCURRENTLY` of the holder, and a long
 * migration ran inside the startup probe's deadline of the pod that happened to hold the lock.
 */
export const DB_MIGRATIONS_RUN_ENV = 'DB_MIGRATIONS_RUN';
export const DB_MIGRATIONS_WAIT_ENV = 'DB_MIGRATIONS_WAIT';
export const DB_MIGRATIONS_STATEMENT_TIMEOUT_ENV = 'DB_MIGRATIONS_STATEMENT_TIMEOUT';

/** The value of `DB_MIGRATIONS_STATEMENT_TIMEOUT` that leaves the session's own statement timeout in place. */
export const DB_MIGRATIONS_STATEMENT_TIMEOUT_KEEP = 'keep';

/** The largest `statement_timeout` PostgreSQL accepts, in milliseconds (about 24 days). */
export const POSTGRES_MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Reads a `true` / `false` switch. Unset or blank is `undefined`; anything else is refused, so a typo in a
 * switch that keeps a process from migrating never reads as "migrate".
 */
function readSwitch(name: string, env: Environment): boolean | undefined {
	const value = env[name]?.trim().toLowerCase();
	if (!value) {
		return undefined;
	}
	if (value === 'true') {
		return true;
	}
	if (value === 'false') {
		return false;
	}
	throw new Error(`${name} must be "true" or "false", got "${env[name]}".`);
}

/**
 * Whether this process runs the pending migrations when it boots (TypeORM's `migrationsRun`).
 *
 * `DB_SYNCHRONIZE=true` builds the schema from the entities and never runs migrations, as before.
 */
export function runsMigrationsOnBoot(env: Environment = process.env): boolean {
	const run = readSwitch(DB_MIGRATIONS_RUN_ENV, env);
	if (env.DB_SYNCHRONIZE === 'true') {
		return false;
	}
	return run ?? true;
}

/**
 * Whether this process waits at boot for another process to apply the pending migrations: boot-time
 * migrations are switched off (`DB_MIGRATIONS_RUN=false`) and the wait is not (`DB_MIGRATIONS_WAIT=false`).
 *
 * Never under `DB_SYNCHRONIZE=true`: a synchronized schema records no migration, so the wait would never end.
 *
 * `DB_MIGRATIONS_WAIT` is read, and a wrong value in it refused, only where it decides something: a process
 * that migrates itself does not stop on a variable it has no use for.
 */
export function waitsForMigrationsOnBoot(env: Environment = process.env): boolean {
	const run = readSwitch(DB_MIGRATIONS_RUN_ENV, env);
	if (run !== false || env.DB_SYNCHRONIZE === 'true') {
		return false;
	}
	return readSwitch(DB_MIGRATIONS_WAIT_ENV, env) ?? true;
}

/**
 * The PostgreSQL `statement_timeout`, in milliseconds, of the session that runs the migrations
 * (`DB_MIGRATIONS_STATEMENT_TIMEOUT`). `0`, the default, is no limit; `undefined` (the value `keep`) leaves
 * the session with whatever timeout it has.
 *
 * Why a run does not keep the session's timeout by default: a timeout set for the application's queries, on
 * the role (`ALTER ROLE ... SET statement_timeout`), the database, the server or with `DB_STATEMENT_TIMEOUT`,
 * also cancels a migration that builds an index on a large table. `CREATE INDEX CONCURRENTLY` cancelled that
 * way leaves an invalid index behind, and the next run meets the same limit.
 *
 * Read when a migration run starts, so a process that runs none never stops on a wrong value in it.
 */
export function migrationsStatementTimeoutMs(env: Environment = process.env): number | undefined {
	const value = env[DB_MIGRATIONS_STATEMENT_TIMEOUT_ENV]?.trim().toLowerCase();
	if (!value) {
		return 0;
	}
	if (value === DB_MIGRATIONS_STATEMENT_TIMEOUT_KEEP) {
		return undefined;
	}
	const milliseconds = /^\d+$/.test(value) ? Number(value) : Number.NaN;
	if (!(milliseconds <= POSTGRES_MAX_STATEMENT_TIMEOUT_MS)) {
		throw new Error(
			`${DB_MIGRATIONS_STATEMENT_TIMEOUT_ENV} must be a whole number of milliseconds from 0 (no limit) to ` +
				`${POSTGRES_MAX_STATEMENT_TIMEOUT_MS}, or "${DB_MIGRATIONS_STATEMENT_TIMEOUT_KEEP}", got "${env[DB_MIGRATIONS_STATEMENT_TIMEOUT_ENV]}".`
		);
	}
	return milliseconds;
}
