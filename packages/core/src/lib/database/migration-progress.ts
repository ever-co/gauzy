import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';

/** The migrations that already report their progress: a second call never wraps one twice. */
const reporting = new WeakSet<MigrationInterface>();

/**
 * Makes every migration of the data source say when its `up()` starts and when it ends, with the time it
 * took: a run of many migrations, some of them hours long, then shows where it is. TypeORM calls `up()` on
 * these same instances and only for the pending migrations, so nothing is logged for an applied one.
 *
 * The closing line says that `up()` finished, not that the migration is applied: TypeORM records the migration
 * and commits after `up()` returns, and either step can still fail. What was applied is what the run lists
 * when it ends (`Migration <name> has been run successfully!`).
 *
 * @param dataSource - An initialized data source
 * @param log - Where the lines go
 */
export function logMigrationProgress(
	dataSource: Pick<DataSource, 'migrations'>,
	log: (message: string) => void = (message) => console.log(message)
): void {
	for (const migration of dataSource.migrations) {
		if (reporting.has(migration)) {
			continue;
		}
		reporting.add(migration);
		const up = migration.up;
		const name = migration.name ?? migration.constructor.name;
		migration.up = async function (this: MigrationInterface, queryRunner: QueryRunner): Promise<any> {
			const startedAt = Date.now();
			log(`[migration] ${name}: started`);
			try {
				await up.call(this, queryRunner);
			} catch (error) {
				log(`[migration] ${name}: FAILED after ${Date.now() - startedAt} ms`);
				throw error;
			}
			log(`[migration] ${name}: up() finished in ${Date.now() - startedAt} ms`);
		};
	}
}
