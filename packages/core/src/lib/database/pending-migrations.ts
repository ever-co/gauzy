import { setTimeout as sleep } from 'node:timers/promises';
import { DataSource, MigrationExecutor } from 'typeorm';

/** How often a process that does not run migrations itself looks whether they have been applied. */
export const PENDING_MIGRATIONS_POLL_MS = 5000;

/** How often a process still waiting for the migrations says so. */
export const PENDING_MIGRATIONS_REPORT_MS = 60_000;

/** How many pending migrations a log line names before it says "and N more". */
const NAMED_PENDING_MIGRATIONS = 5;

export interface WaitForAppliedMigrationsOptions {
	/** Milliseconds between two looks. */
	readonly pollMs?: number;
	/** Milliseconds between two "still waiting" lines. */
	readonly reportMs?: number;
	readonly log?: (message: string) => void;
}

/**
 * The names of the migrations this build knows and the database has not recorded, oldest first.
 *
 * Reads the `migrations` table and nothing else: it never creates the table (a missing table means every
 * migration is pending) and takes no lock.
 */
export async function listPendingMigrations(dataSource: DataSource): Promise<string[]> {
	const pending = await new MigrationExecutor(dataSource).getPendingMigrations();
	return pending.map((migration) => migration.name);
}

/**
 * Returns once the database holds every migration this build knows, looking every `pollMs`.
 *
 * For a process that does not run migrations when it boots (`DB_MIGRATIONS_RUN=false`): the dedicated
 * migration run (`node migration.js migration:run`) may start after this process, in another deployment or
 * at another time, and the process must not serve from a schema older than its code. Each look is one short
 * read; between two looks the process is in no transaction and holds no snapshot, so it never stands in the
 * way of the migrations it waits for (see the run lock in migration-run-lock.ts).
 *
 * A build older than the database (a rollback) knows only migrations that are already recorded and does not
 * wait at all.
 */
export async function waitForAppliedMigrations(
	dataSource: DataSource,
	options: WaitForAppliedMigrationsOptions = {}
): Promise<void> {
	const pollMs = options.pollMs ?? PENDING_MIGRATIONS_POLL_MS;
	const reportMs = options.reportMs ?? PENDING_MIGRATIONS_REPORT_MS;
	const log = options.log ?? ((message: string) => console.log(message));
	const startedAt = Date.now();
	let reportedAt: number | undefined;

	for (;;) {
		const pending = await listPendingMigrations(dataSource);
		if (pending.length === 0) {
			if (reportedAt !== undefined) {
				const seconds = Math.round((Date.now() - startedAt) / 1000);
				log(`Database migrations are applied (waited ${seconds} s): starting.`);
			}
			return;
		}
		const now = Date.now();
		if (reportedAt === undefined || now - reportedAt >= reportMs) {
			log(
				`Waiting for ${describePendingMigrations(pending)} to be applied. This process does not run ` +
					'migrations (DB_MIGRATIONS_RUN=false): run "node migration.js migration:run" against this database.'
			);
			reportedAt = now;
		}
		await sleep(pollMs);
	}
}

/**
 * Connects the data source, then waits until another process has applied the migrations this build knows.
 * Nest leaves a data source that is already initialized as it is. If the wait fails (the database went
 * away), the data source is closed before Nest builds the next one, so no pool is left behind.
 */
export async function initializeOnceMigrationsAreApplied(
	dataSource: DataSource,
	options: WaitForAppliedMigrationsOptions = {}
): Promise<void> {
	await dataSource.initialize();
	try {
		await waitForAppliedMigrations(dataSource, options);
	} catch (error) {
		await dataSource.destroy().catch(() => undefined);
		throw error;
	}
}

/** "3 pending database migrations (A, B, C)", naming the first few. */
export function describePendingMigrations(pending: readonly string[]): string {
	const named = pending.slice(0, NAMED_PENDING_MIGRATIONS).join(', ');
	const rest = pending.length - NAMED_PENDING_MIGRATIONS;
	const names = rest > 0 ? `${named} and ${rest} more` : named;
	return `${pending.length} pending database migration${pending.length === 1 ? '' : 's'} (${names})`;
}
