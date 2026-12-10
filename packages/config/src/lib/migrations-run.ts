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
