import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	createIndexIfMissing,
	hasIndex,
	MigrationIndexSpec,
	migrationDialect,
	quoteIdentifierFor
} from '../migration-helpers';

const TABLE = 'employee_notification';

/** The index, as `EmployeeNotification` declares it (`@ColumnIndex`), so `synchronize` and this migration agree. */
const CATEGORY_INDEX: MigrationIndexSpec = {
	name: 'IDX_employee_notification_receiver_category_read',
	columns: ['tenantId', 'receiverEmployeeId', 'category', 'isRead']
};

/** What Postgres holds under the index's name. */
type PostgresIndexState = 'valid' | 'invalid' | 'missing';

/**
 * An index on `employee_notification (tenantId, receiverEmployeeId, category, isRead)`: a person's unread count per
 * category reads it instead of every notification of the person. The column comes in
 * `1791000032300-AddCategoryToEmployeeNotification`.
 *
 * Safe to run on a live database: an added index, nothing rewritten. On Postgres it is built CONCURRENTLY, which
 * never blocks reads or writes of the table, and therefore outside a transaction (`transaction = false`; Gauzy runs
 * migrations in `each` mode). A concurrent build that was interrupted leaves an INVALID index behind, which
 * `IF NOT EXISTS` would then keep: such a leftover is dropped and rebuilt. Inside a transaction block (a rollback,
 * or the `all` transaction mode, which both wrap the migration whatever it declares) the statements run without
 * CONCURRENTLY, which Postgres would refuse there. MySQL builds a secondary index in place, without blocking
 * writes, and SQLite has a single writer: both get the plain statement, unless the index exists.
 *
 * `down` drops the index.
 */
export class AddEmployeeNotificationCategoryIndex1791000032310 implements MigrationInterface {
	name = 'AddEmployeeNotificationCategoryIndex1791000032310';

	/** `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block. */
	transaction = false;

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		const dialect = migrationDialect(queryRunner);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		if (dialect === 'postgres') {
			await this.postgresUp(queryRunner);
			return;
		}
		await createIndexIfMissing(queryRunner, TABLE, CATEGORY_INDEX);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		const dialect = migrationDialect(queryRunner);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		const indexName = quoteIdentifierFor(dialect, CATEGORY_INDEX.name);
		if (dialect === 'postgres') {
			await queryRunner.query(`DROP INDEX ${this.concurrently(queryRunner)}IF EXISTS ${indexName}`);
			return;
		}
		if (dialect === 'sqlite') {
			await queryRunner.query(`DROP INDEX IF EXISTS ${indexName}`);
			return;
		}
		if (await hasIndex(queryRunner, TABLE, CATEGORY_INDEX.name)) {
			await queryRunner.query(`DROP INDEX ${indexName} ON ${quoteIdentifierFor(dialect, TABLE)}`);
		}
	}

	/**
	 * Builds the index without blocking the table. An earlier, interrupted concurrent build leaves an index that is
	 * not valid (`pg_index.indisvalid = false`) and is never used: it is dropped first, so the index is rebuilt rather
	 * than kept broken.
	 */
	private async postgresUp(queryRunner: QueryRunner): Promise<void> {
		const state = await this.postgresIndexState(queryRunner);
		if (state === 'valid') {
			return;
		}
		const concurrently = this.concurrently(queryRunner);
		const indexName = quoteIdentifierFor('postgres', CATEGORY_INDEX.name);
		if (state === 'invalid') {
			await queryRunner.query(`DROP INDEX ${concurrently}IF EXISTS ${indexName}`);
		}
		const tableName = quoteIdentifierFor('postgres', TABLE);
		const columns = CATEGORY_INDEX.columns.map((column) => quoteIdentifierFor('postgres', column));
		await queryRunner.query(
			`CREATE INDEX ${concurrently}IF NOT EXISTS ${indexName} ON ${tableName} (${columns.join(', ')})`
		);
	}

	private async postgresIndexState(queryRunner: QueryRunner): Promise<PostgresIndexState> {
		const [existing] = (await queryRunner.query(
			`SELECT i.indisvalid AS "valid"
			 FROM pg_class c
			 JOIN pg_index i ON i.indexrelid = c.oid
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE c.relname = $1 AND n.nspname = current_schema()`,
			[CATEGORY_INDEX.name]
		)) as Array<{ valid: boolean }>;
		if (!existing) {
			return 'missing';
		}
		if (existing.valid === true) {
			return 'valid';
		}
		return 'invalid';
	}

	/**
	 * `CONCURRENTLY`, unless the statement runs inside a transaction block, where Postgres refuses it: the executor
	 * honours `transaction = false` on `up`, but a rollback (`migration:revert`) or an `all` transaction mode still
	 * wraps the migration, and a plain `CREATE` / `DROP INDEX` (a short lock on the table) is better than a failed
	 * migration there.
	 */
	private concurrently(queryRunner: QueryRunner): string {
		if (queryRunner.isTransactionActive) {
			return '';
		}
		return 'CONCURRENTLY ';
	}
}
