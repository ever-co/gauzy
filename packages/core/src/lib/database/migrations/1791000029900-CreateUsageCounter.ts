import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	migrationDialect,
	MigrationDialect,
	MigrationIndexSpec,
	quoteIdentifierFor,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '../migration-helpers';

/** The table this migration creates. */
const TABLE = 'usage_counter';

/** The columns of a counter, after the tenant and organization base columns, as each dialect writes them. */
const COUNTER_COLUMNS: Readonly<Record<MigrationDialect, string>> = {
	postgres: `"organizationKey" character varying(36) NOT NULL, "subjectKind" character varying(16) NOT NULL, "subjectId" character varying(96), "subjectKey" character varying(96) NOT NULL, "metric" character varying(96) NOT NULL, "unit" character varying(8) NOT NULL, "grain" character varying(5) NOT NULL, "windowStart" date NOT NULL, "value" numeric(28,9) NOT NULL DEFAULT 0, "firstAt" TIMESTAMP NOT NULL, "lastAt" TIMESTAMP NOT NULL`,
	mysql: '`organizationKey` varchar(36) NOT NULL, `subjectKind` varchar(16) NOT NULL, `subjectId` varchar(96) NULL, `subjectKey` varchar(96) NOT NULL, `metric` varchar(96) NOT NULL, `unit` varchar(8) NOT NULL, `grain` varchar(5) NOT NULL, `windowStart` date NOT NULL, `value` decimal(28,9) NOT NULL DEFAULT 0, `firstAt` datetime NOT NULL, `lastAt` datetime NOT NULL',
	sqlite: `"organizationKey" varchar(36) NOT NULL, "subjectKind" varchar(16) NOT NULL, "subjectId" varchar(96), "subjectKey" varchar(96) NOT NULL, "metric" varchar(96) NOT NULL, "unit" varchar(8) NOT NULL, "grain" varchar(5) NOT NULL, "windowStart" date NOT NULL, "value" numeric(28,9) NOT NULL DEFAULT (0), "firstAt" datetime NOT NULL, "lastAt" datetime NOT NULL`
};

/** The indexes of the table: the base ones, the one row per counter and window, and the reads by metric. */
const INDEXES: readonly MigrationIndexSpec[] = [
	...tenantOrganizationBaseIndexes(TABLE),
	{
		name: 'UQ_usage_counter_window',
		columns: ['tenantId', 'organizationKey', 'subjectKind', 'subjectKey', 'metric', 'unit', 'grain', 'windowStart'],
		unique: true
	},
	{ name: 'IDX_usage_counter_tenant_metric_window', columns: ['tenantId', 'metric', 'windowStart'] }
];

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const MIGRATION_LOCK_KEY = 'gauzy-core:migrations';

/** The MySQL named lock of this migration. MySQL refuses lock names over 64 characters. */
const MYSQL_LOCK_NAME = 'gauzy:migration:1791000029900';

/** How long a MySQL run waits for another process holding the named lock, in seconds. */
const MYSQL_LOCK_TIMEOUT_SECONDS = 120;

/**
 * Creates `usage_counter`, the table of the usage meter (`stats/usage-meter.service.ts`): one row per tenant,
 * organization, subject, metric, unit, grain and window, holding the sum of what was added in that window.
 *
 * Purely additive: one new table with its indexes and its tenant and organization keys, which cascade. No existing
 * table, column or row is touched, and nothing writes the table until a feature counts in the meter.
 *
 * Running `up` twice changes nothing: the table is created only when it is missing, and each index and key only when
 * it is missing. On PostgreSQL a transaction-scoped advisory lock, and on MySQL a named lock, make two processes that
 * boot together run it one after the other. `down` drops the table.
 */
export class CreateUsageCounter1791000029900 implements MigrationInterface {
	name = 'CreateUsageCounter1791000029900';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		const dialect = migrationDialect(queryRunner);
		if (dialect === 'mysql') {
			await withMysqlNamedLock(queryRunner, () => createTable(queryRunner, dialect));
			return;
		}
		await lockMigrations(queryRunner, MIGRATION_LOCK_KEY);
		await createTable(queryRunner, dialect);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await dropTableIfExists(queryRunner, TABLE);
	}
}

/** Creates the table when it is missing, then every index and foreign key that is missing. */
async function createTable(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const exists = await queryRunner.hasTable(TABLE);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect));
	}
	for (const index of INDEXES) {
		await createIndexIfMissing(queryRunner, TABLE, index);
	}
	for (const foreignKey of tenantOrganizationForeignKeys(TABLE)) {
		await addForeignKeyIfMissing(queryRunner, TABLE, foreignKey);
	}
}

/** The `CREATE TABLE` of the dialect. SQLite declares its foreign keys inside it; the other two add them after. */
function createTableStatement(dialect: MigrationDialect): string {
	const table = quoteIdentifierFor(dialect, TABLE);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${COUNTER_COLUMNS[dialect]}`;
	if (dialect === 'sqlite') {
		return `CREATE TABLE ${table} (${columns}, ${sqliteTenantOrganizationForeignKeys(TABLE)})`;
	}
	const primaryKey = `CONSTRAINT ${quoteIdentifierFor(dialect, 'PK_usage_counter')} PRIMARY KEY (${quoteIdentifierFor(dialect, 'id')})`;
	if (dialect === 'mysql') {
		return `CREATE TABLE ${table} (${columns}, ${primaryKey}) ENGINE=InnoDB`;
	}
	return `CREATE TABLE ${table} (${columns}, ${primaryKey})`;
}

/**
 * Runs `work` while holding this migration's MySQL named lock. MySQL has no transactional DDL and no lock around a
 * migration run, so without it two processes booting together would both find the table missing. The lock belongs
 * to the session and is released in `finally`.
 */
async function withMysqlNamedLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const [row] = await queryRunner.query('SELECT GET_LOCK(?, ?) AS `acquired`', [
		MYSQL_LOCK_NAME,
		MYSQL_LOCK_TIMEOUT_SECONDS
	]);
	const acquired = Number(row?.acquired) === 1;
	if (!acquired) {
		throw new Error(`Could not acquire the MySQL migration lock ${MYSQL_LOCK_NAME}.`);
	}
	try {
		await work();
	} finally {
		await queryRunner.query('SELECT RELEASE_LOCK(?)', [MYSQL_LOCK_NAME]);
	}
}
