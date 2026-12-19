import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';

/** The table the run is recorded on. */
const SUBSCRIPTION_BILLING_TABLE = 'subscription_billing';

/** The billing run, recorded as a core operation, that billed the cycle. */
const OPERATION_COLUMN = 'operationId';

/** The index the cycles of one run are read by. */
const OPERATION_INDEX = 'IDX_subscription_billing_operation';

/**
 * Adds the billing run to the billing-cycle table: the `SUBSCRIPTION_BILLING_RUN` operation that billed the cycle, so a
 * run's outcome per subscription is read from its cycles.
 *
 * The column is nullable and starts empty: no existing cycle was billed by a run recorded as an operation, and a cycle
 * billed by hand, or by a run that states no filter, keeps it empty. The index serves the read of one run's cycles.
 *
 * Every statement is guarded, because this migration can meet a database that already carries what it adds: an
 * installation that has run a later release, a database restored from one, or this migration re-run after an
 * interrupted release. The column and the index are each probed before they are named, so a re-run issues no DDL at
 * all.
 *
 * All three dialects are written by hand, with the type the platform gives the table's `subscriptionId` in each, and the
 * down migration reverses the statements in the opposite order: an index cannot outlive the column it indexes.
 */
export class AddSubscriptionBillingOperationId1791000082160 implements MigrationInterface {
	name = 'AddSubscriptionBillingOperationId1791000082160';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
				await this.sqliteUpQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.postgres:
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.mysql:
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			default:
				throw Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}

	/**
	 * Down Migration
	 *
	 * @param queryRunner
	 */
	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
				await this.sqliteDownQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.postgres:
				await this.postgresDownQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.mysql:
				await this.mysqlDownQueryRunner(queryRunner);
				break;
			default:
				throw Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}

	/**
	 * PostgresDB Up Migration
	 *
	 * @param queryRunner
	 */
	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<any> {
		if (!(await queryRunner.hasTable(SUBSCRIPTION_BILLING_TABLE))) {
			return;
		}

		if (!(await queryRunner.hasColumn(SUBSCRIPTION_BILLING_TABLE, OPERATION_COLUMN))) {
			await queryRunner.query(`ALTER TABLE "subscription_billing" ADD COLUMN "operationId" uuid`);
		}

		if (!(await this.hasOperationIndex(queryRunner))) {
			await queryRunner.query(
				`CREATE INDEX "IDX_subscription_billing_operation" ON "subscription_billing" ("operationId")`
			);
		}
	}

	/**
	 * PostgresDB Down Migration
	 *
	 * @param queryRunner
	 */
	public async postgresDownQueryRunner(queryRunner: QueryRunner): Promise<any> {
		if (!(await queryRunner.hasTable(SUBSCRIPTION_BILLING_TABLE))) {
			return;
		}

		if (await this.hasOperationIndex(queryRunner)) {
			await queryRunner.query(`DROP INDEX "IDX_subscription_billing_operation"`);
		}

		if (await queryRunner.hasColumn(SUBSCRIPTION_BILLING_TABLE, OPERATION_COLUMN)) {
			await queryRunner.query(`ALTER TABLE "subscription_billing" DROP COLUMN "operationId"`);
		}
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * SQLite adds a nullable column with no default to an existing table in place, so the table is not rebuilt and the
	 * cycles it holds, their constraints and their indexes are left exactly as they are.
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<any> {
		if (!(await queryRunner.hasTable(SUBSCRIPTION_BILLING_TABLE))) {
			return;
		}

		if (!(await queryRunner.hasColumn(SUBSCRIPTION_BILLING_TABLE, OPERATION_COLUMN))) {
			await queryRunner.query(`ALTER TABLE "subscription_billing" ADD COLUMN "operationId" varchar`);
		}

		if (!(await this.hasOperationIndex(queryRunner))) {
			await queryRunner.query(
				`CREATE INDEX "IDX_subscription_billing_operation" ON "subscription_billing" ("operationId")`
			);
		}
	}

	/**
	 * SqliteDB and BetterSQlite3DB Down Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteDownQueryRunner(queryRunner: QueryRunner): Promise<any> {
		if (!(await queryRunner.hasTable(SUBSCRIPTION_BILLING_TABLE))) {
			return;
		}

		if (await this.hasOperationIndex(queryRunner)) {
			await queryRunner.query(`DROP INDEX "IDX_subscription_billing_operation"`);
		}

		if (await queryRunner.hasColumn(SUBSCRIPTION_BILLING_TABLE, OPERATION_COLUMN)) {
			await queryRunner.query(`ALTER TABLE "subscription_billing" DROP COLUMN "operationId"`);
		}
	}

	/**
	 * MySQL Up Migration
	 *
	 * The index is created after the column and only when it is not already there, because MySQL has no
	 * `CREATE INDEX IF NOT EXISTS` and a re-run that named an existing index would abort the migration rather than leave
	 * the database as it found it.
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<any> {
		if (!(await queryRunner.hasTable(SUBSCRIPTION_BILLING_TABLE))) {
			return;
		}

		if (!(await queryRunner.hasColumn(SUBSCRIPTION_BILLING_TABLE, OPERATION_COLUMN))) {
			await queryRunner.query(`ALTER TABLE \`subscription_billing\` ADD COLUMN \`operationId\` varchar(36) NULL`);
		}

		if (!(await this.hasOperationIndex(queryRunner))) {
			await queryRunner.query(
				`CREATE INDEX \`IDX_subscription_billing_operation\` ON \`subscription_billing\` (\`operationId\`)`
			);
		}
	}

	/**
	 * MySQL Down Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlDownQueryRunner(queryRunner: QueryRunner): Promise<any> {
		if (!(await queryRunner.hasTable(SUBSCRIPTION_BILLING_TABLE))) {
			return;
		}

		if (await this.hasOperationIndex(queryRunner)) {
			await queryRunner.query(`DROP INDEX \`IDX_subscription_billing_operation\` ON \`subscription_billing\``);
		}

		if (await queryRunner.hasColumn(SUBSCRIPTION_BILLING_TABLE, OPERATION_COLUMN)) {
			await queryRunner.query(`ALTER TABLE \`subscription_billing\` DROP COLUMN \`operationId\``);
		}
	}

	/**
	 * Whether the run index is already there.
	 *
	 * The catalogue is asked rather than the dialect: the dialects this platform runs disagree about whether an index can
	 * be created or dropped conditionally, and the table's own index list is the one answer all three give.
	 *
	 * @param queryRunner The query runner.
	 * @returns True when the index exists.
	 */
	private async hasOperationIndex(queryRunner: QueryRunner): Promise<boolean> {
		const table = await queryRunner.getTable(SUBSCRIPTION_BILLING_TABLE);

		return (table?.indices ?? []).some((index) => index.name === OPERATION_INDEX);
	}
}
