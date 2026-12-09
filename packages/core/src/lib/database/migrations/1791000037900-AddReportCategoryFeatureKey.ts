import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';

/** The databases this migration runs on. Both SQLite drivers share one entry. */
type Dialect = 'postgres' | 'sqlite' | 'mysql';

/** The tables that gain the column: the report catalogue's categories and its reports. */
const TABLES: readonly string[] = ['report_category', 'report'];

const COLUMN = 'featureKey';

/** The column's definition on each database, as TypeORM creates it for a nullable `varchar(64)`. */
const COLUMN_TYPE: Readonly<Record<Dialect, string>> = {
	postgres: 'character varying(64)',
	sqlite: 'varchar(64)',
	mysql: 'varchar(64) NULL'
};

/**
 * Adds a nullable `featureKey` to `report_category` and `report`: the feature code a catalogue row belongs to. A row
 * with a key is listed only for tenants with that feature on; every existing row keeps a null key and is listed as
 * before. Nothing is backfilled and no index is added, so no row is rewritten.
 *
 * Running `up` twice is harmless (each column is checked first), and an advisory lock (a
 * named lock on MySQL) makes two processes that boot together against one database run it one after the other.
 * `down` drops the column on PostgreSQL and MySQL; SQLite keeps it, as every additive column of the platform is kept
 * there.
 */
export class AddReportCategoryFeatureKey1791000037900 implements MigrationInterface {
	name = 'AddReportCategoryFeatureKey1791000037900';

	/** Advisory lock key that serialises concurrent runs of this migration on PostgreSQL. */
	private readonly advisoryLockKey = 1791000037900;

	/** The MySQL named lock of this migration. MySQL refuses lock names over 64 characters. */
	readonly mysqlLockName = `gauzy:migration:${this.advisoryLockKey}`;

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		const dialect = dialectOf(queryRunner);
		const isPostgresTransaction = dialect === 'postgres' && queryRunner.isTransactionActive;
		if (isPostgresTransaction) {
			await queryRunner.query(`SELECT pg_advisory_xact_lock($1)`, [this.advisoryLockKey]);
		}
		if (dialect === 'mysql') {
			await withMysqlNamedLock(queryRunner, this.mysqlLockName, () => addColumns(queryRunner, dialect));
			return;
		}
		await addColumns(queryRunner, dialect);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		const dialect = dialectOf(queryRunner);
		if (dialect === 'sqlite') {
			console.log(chalk.gray(`${this.name}: the embedded dialect keeps its additive columns.`));
			return;
		}
		for (const table of TABLES) {
			const isPresent = (await queryRunner.hasTable(table)) && (await queryRunner.hasColumn(table, COLUMN));
			if (isPresent) {
				await queryRunner.query(`ALTER TABLE ${quoted(dialect, table)} DROP COLUMN ${quoted(dialect, COLUMN)}`);
			}
		}
	}
}

/** Adds the column to each table that exists and lacks it. */
async function addColumns(queryRunner: QueryRunner, dialect: Dialect): Promise<void> {
	for (const table of TABLES) {
		if (!(await queryRunner.hasTable(table))) {
			continue;
		}
		if (await queryRunner.hasColumn(table, COLUMN)) {
			continue;
		}
		await queryRunner.query(
			`ALTER TABLE ${quoted(dialect, table)} ADD COLUMN ${quoted(dialect, COLUMN)} ${COLUMN_TYPE[dialect]}`
		);
	}
}

/** The dialect of the connection's driver. Throws before any statement runs on any other database. */
function dialectOf(queryRunner: QueryRunner): Dialect {
	switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
		case DatabaseTypeEnum.postgres:
			return 'postgres';
		case DatabaseTypeEnum.sqlite:
		case DatabaseTypeEnum.betterSqlite3:
			return 'sqlite';
		case DatabaseTypeEnum.mysql:
			return 'mysql';
		default:
			throw new Error(`Unsupported database: ${queryRunner.connection.options.type}`);
	}
}

/**
 * Runs `work` while holding a MySQL named lock (`GET_LOCK`), so that two processes running the migration at once run
 * its checks and DDL one after the other. The lock is session-level and released in `finally`.
 */
async function withMysqlNamedLock(
	queryRunner: QueryRunner,
	lockName: string,
	work: () => Promise<void>
): Promise<void> {
	const [row] = await queryRunner.query(`SELECT GET_LOCK(?, 120) AS \`acquired\``, [lockName]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(`Could not acquire the MySQL migration lock ${lockName}.`);
	}
	try {
		await work();
	} finally {
		await queryRunner.query(`SELECT RELEASE_LOCK(?)`, [lockName]);
	}
}

/** Quotes an identifier the way the dialect expects: backticks on MySQL, double quotes elsewhere. */
function quoted(dialect: Dialect, identifier: string): string {
	if (dialect === 'mysql') {
		return `\`${identifier}\``;
	}
	return `"${identifier}"`;
}
