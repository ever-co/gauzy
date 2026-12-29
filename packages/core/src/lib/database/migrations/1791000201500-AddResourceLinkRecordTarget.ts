import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addColumnIfMissing,
	createIndexIfMissing,
	hasColumn,
	hasIndex,
	lockMigrations,
	MigrationColumnType,
	MigrationDialect,
	migrationDialect,
	MigrationIndexSpec,
	quoteIdentifierFor,
	rebuildSqliteTable
} from '../migration-helpers';

const TABLE = 'resource_link';

/** The columns this migration adds, all empty on the links that exist. */
const COLUMNS: Array<[string, MigrationColumnType]> = [
	['targetEntity', { postgres: 'character varying(64)', mysql: 'varchar(64) NULL', sqlite: 'varchar(64)' }],
	['targetEntityId', { postgres: 'uuid', mysql: 'varchar(36) NULL', sqlite: 'varchar' }],
	['role', { postgres: 'character varying(32)', mysql: 'varchar(32) NULL', sqlite: 'varchar(32)' }],
	['linkedBy', { postgres: 'character varying(16)', mysql: 'varchar(16) NULL', sqlite: 'varchar(16)' }]
];

const HAS_TARGET = '"targetEntityId" IS NOT NULL';

const UNIQUE_KEY: MigrationIndexSpec = {
	name: 'UQ_resource_link_record_target',
	columns: ['entity', 'entityId', 'targetEntity', 'targetEntityId'],
	unique: true
};

const TARGET_INDEX: MigrationIndexSpec = {
	name: 'IDX_resource_link_tenant_target',
	columns: ['tenantId', 'targetEntity', 'targetEntityId']
};

/** The definition of `url` in a SQLite table, from its name up to the end of what is stated about it. */
const SQLITE_REQUIRED_URL = /("url"\s+text)\s+NOT\s+NULL/i;
const SQLITE_OPTIONAL_URL = /("url"\s+text)(?!\s+NOT\s+NULL)/i;

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Lets a resource link point to another record instead of a URL.
 *
 * - `targetEntity` and `targetEntityId` name the other record, `role` says how the two are linked and `linkedBy` who
 *   linked them. All four are empty on every link that exists.
 * - `url` may be empty, for the links to a record. SQLite cannot change that in place, so the table is rebuilt there
 *   from its own definition, with every row, column and index it has.
 * - One record is linked to another once: a unique key on both, for the rows with a target. MySQL has no filtered index
 *   and gets a plain unique key, in which the rows without a target hold NULL and never compete.
 * - An index finds the links that point to a record.
 *
 * No row is changed. Every step looks first at what is there, so running `up` again issues no DDL, also after a run
 * that stopped half way on MySQL, which commits each statement on its own.
 *
 * `down` puts the table back as it was. It refuses while links between records exist, before it changes anything:
 * they have no URL, so the old table cannot hold them, and it deletes none.
 */
export class AddResourceLinkRecordTarget1791000201500 implements MigrationInterface {
	name = 'AddResourceLinkRecordTarget1791000201500';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const dialect = migrationDialect(queryRunner);

		if (await this.urlIsRequired(queryRunner, dialect)) {
			await this.changeUrl(queryRunner, dialect, 'optional');
		}
		for (const [column, type] of COLUMNS) {
			await addColumnIfMissing(queryRunner, TABLE, column, type);
		}
		await createIndexIfMissing(queryRunner, TABLE, {
			...UNIQUE_KEY,
			// Stated to the helper only where it can be kept: with a condition it would drop the uniqueness on MySQL.
			...(dialect === 'mysql' ? {} : { where: { postgres: HAS_TARGET, sqlite: HAS_TARGET } })
		});
		await createIndexIfMissing(queryRunner, TABLE, TARGET_INDEX);
	}

	/**
	 * Down Migration
	 *
	 * @param queryRunner
	 */
	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const dialect = migrationDialect(queryRunner);
		const table = quoteIdentifierFor(dialect, TABLE);
		await this.assertEveryLinkHasUrl(queryRunner, dialect);

		for (const { name } of [TARGET_INDEX, UNIQUE_KEY]) {
			if (await hasIndex(queryRunner, TABLE, name)) {
				const index = quoteIdentifierFor(dialect, name);
				await queryRunner.query(
					dialect === 'mysql' ? `DROP INDEX ${index} ON ${table}` : `DROP INDEX ${index}`
				);
			}
		}
		for (const [column] of [...COLUMNS].reverse()) {
			if (await hasColumn(queryRunner, TABLE, column)) {
				await queryRunner.query(`ALTER TABLE ${table} DROP COLUMN ${quoteIdentifierFor(dialect, column)}`);
			}
		}
		if (!(await this.urlIsRequired(queryRunner, dialect))) {
			await this.changeUrl(queryRunner, dialect, 'required');
		}
	}

	/** Whether `resource_link.url` takes no empty value. */
	private async urlIsRequired(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<boolean> {
		if (dialect === 'sqlite') {
			const columns: Array<{ name: string; notnull: number }> = await queryRunner.query(
				`PRAGMA table_info("${TABLE}")`
			);
			return columns.some(({ name, notnull }) => name === 'url' && Boolean(notnull));
		}
		const rows: unknown[] = await queryRunner.query(
			dialect === 'postgres'
				? `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2 AND is_nullable = 'NO'`
				: `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? AND IS_NULLABLE = 'NO'`,
			[TABLE, 'url']
		);
		return rows.length > 0;
	}

	private async changeUrl(
		queryRunner: QueryRunner,
		dialect: MigrationDialect,
		to: 'optional' | 'required'
	): Promise<void> {
		switch (dialect) {
			case 'postgres':
				await queryRunner.query(
					`ALTER TABLE "resource_link" ALTER COLUMN "url" ${to === 'optional' ? 'DROP' : 'SET'} NOT NULL`
				);
				return;
			case 'mysql':
				await queryRunner.query(
					`ALTER TABLE \`resource_link\` MODIFY COLUMN \`url\` text ${to === 'optional' ? 'NULL' : 'NOT NULL'}`
				);
				return;
			case 'sqlite':
				await rebuildSqliteTable(queryRunner, TABLE, (definition) =>
					to === 'optional'
						? definition.replace(SQLITE_REQUIRED_URL, '$1')
						: definition.replace(SQLITE_OPTIONAL_URL, '$1 NOT NULL')
				);
				return;
		}
	}

	/** Refuses to revert while a link has no URL, or points to a record. */
	private async assertEveryLinkHasUrl(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		const quote = (name: string) => quoteIdentifierFor(dialect, name);
		const withoutUrl = `${quote('url')} IS NULL`;
		const toRecord = `${quote('targetEntityId')} IS NOT NULL`;
		const condition = (await hasColumn(queryRunner, TABLE, 'targetEntityId'))
			? `${withoutUrl} OR ${toRecord}`
			: withoutUrl;

		const [row]: Array<{ links: number | string }> = await queryRunner.query(
			`SELECT COUNT(*) AS ${quote('links')} FROM ${quote(TABLE)} WHERE ${condition}`
		);
		const links = Number(row?.links ?? 0);
		if (links > 0) {
			throw new Error(
				`${this.name}: ${links} link(s) between records exist, which the table cannot hold without this migration. ` +
					`Export and remove them, and revert again.`
			);
		}
	}
}
