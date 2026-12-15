import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { lockMigrations, migrationDialect } from '../migration-helpers';

const TABLE = 'organization_sprint';
const COLUMN = 'projectId';

/** The key that serialises concurrent runs of this migration on PostgreSQL. */
const LOCK_KEY = 'gauzy-core:organization-sprint-project-nullable:migrations';

/** The column as SQLite's stored `CREATE TABLE` writes it: the name, its type, then the constraint. */
const SQLITE_NOT_NULL = /("projectId"\s+varchar(?:\(\d+\))?)\s+NOT NULL/i;
const SQLITE_NULLABLE = /("projectId"\s+varchar(?:\(\d+\))?)(?![(\w])(?!\s+NOT NULL)/i;

/**
 * [GARD] `organization_sprint.projectId` may be empty: a sprint belongs to the organization and holds tasks of any
 * project, each task keeping its own project (`task.projectId`). The first migration created the column NOT NULL
 * (`"projectId" uuid NOT NULL`), although the entity always declared the relation nullable.
 *
 * Only the constraint changes: no row is written, the foreign key to `organization_project` and every index stay.
 * The sprints made before keep the project they were made in. `up` run again changes nothing.
 *
 * - PostgreSQL: `ALTER COLUMN ... DROP NOT NULL`.
 * - MySQL: `MODIFY` with the column's own type, read from the catalogue, and `NULL`.
 * - SQLite: the constraint is taken out of the table's stored definition (`writable_schema`), the way SQLite
 *   documents for removing a NOT NULL (https://www.sqlite.org/lang_altertable.html, "other kinds of schema changes"). The table is NOT rebuilt: dropping the old table would run the delete rules of
 *   the tables that point at a sprint (tasks would leave their sprints, sprint members would be deleted).
 *
 * `down` puts NOT NULL back only while every sprint still has a project; with a sprint of the organization in the
 * table it leaves the column nullable, since restoring the constraint would mean inventing a project for it.
 */
export class AlterOrganizationSprintProjectNullable1791000095700 implements MigrationInterface {
	name = 'AlterOrganizationSprintProjectNullable1791000095700';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}

		switch (migrationDialect(queryRunner)) {
			case 'postgres':
				await queryRunner.query(`ALTER TABLE "${TABLE}" ALTER COLUMN "${COLUMN}" DROP NOT NULL`);
				break;
			case 'mysql': {
				const type = await mysqlColumnType(queryRunner);
				if (type) {
					await queryRunner.query(`ALTER TABLE \`${TABLE}\` MODIFY \`${COLUMN}\` ${type} NULL`);
				}
				break;
			}
			case 'sqlite':
				await rewriteSqliteDefinition(queryRunner, SQLITE_NOT_NULL, '$1');
				break;
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}

		const dialect = migrationDialect(queryRunner);
		const quote = dialect === 'mysql' ? '`' : '"';
		const [{ count }] = await queryRunner.query(
			`SELECT COUNT(*) AS ${quote}count${quote} FROM ${quote}${TABLE}${quote} WHERE ${quote}${COLUMN}${quote} IS NULL`
		);
		if (Number(count) > 0) {
			console.log(
				chalk.yellow(
					`${this.name}: ${count} sprint(s) of the organization have no project; "${COLUMN}" stays nullable.`
				)
			);
			return;
		}

		switch (dialect) {
			case 'postgres':
				await queryRunner.query(`ALTER TABLE "${TABLE}" ALTER COLUMN "${COLUMN}" SET NOT NULL`);
				break;
			case 'mysql': {
				const type = await mysqlColumnType(queryRunner);
				if (type) {
					await queryRunner.query(`ALTER TABLE \`${TABLE}\` MODIFY \`${COLUMN}\` ${type} NOT NULL`);
				}
				break;
			}
			case 'sqlite':
				await rewriteSqliteDefinition(queryRunner, SQLITE_NULLABLE, '$1 NOT NULL');
				break;
		}
	}
}

/** The column's type as MySQL holds it (`varchar(255)`), so `MODIFY` changes nothing but the constraint. */
async function mysqlColumnType(queryRunner: QueryRunner): Promise<string | null> {
	const rows: Array<{ type?: string; TYPE?: string }> = await queryRunner.query(
		'SELECT COLUMN_TYPE AS `type` FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
		[TABLE, COLUMN]
	);
	const type = rows[0]?.type ?? rows[0]?.TYPE ?? null;
	// A type is letters, digits, spaces, brackets and commas (`varchar(255)`): anything else is not put in the DDL.
	return type && /^[A-Za-z0-9 (),]+$/.test(type) ? type : null;
}

/**
 * Rewrites the `projectId` column inside the table's stored `CREATE TABLE`, when `from` matches it (it does not when
 * the constraint is already as wanted, so a second run writes nothing). The rows and the other tables are untouched.
 */
async function rewriteSqliteDefinition(queryRunner: QueryRunner, from: RegExp, to: string): Promise<void> {
	const rows: Array<{ sql: string }> = await queryRunner.query(
		`SELECT "sql" FROM "sqlite_master" WHERE "type" = 'table' AND "name" = ?`,
		[TABLE]
	);
	const sql = rows[0]?.sql;
	if (!sql || !from.test(sql)) {
		return;
	}
	const rewritten = sql.replace(from, to);
	const [{ schema_version: version }] = await queryRunner.query('PRAGMA schema_version');

	// better-sqlite3 opens its databases "defensive", which refuses a write to the stored definitions even with
	// `writable_schema` on: it is lifted for these statements alone.
	const database = (queryRunner.connection as unknown as { driver?: { databaseConnection?: SqliteHandle } }).driver
		?.databaseConnection;
	const defensive = typeof database?.unsafeMode === 'function';
	if (defensive) {
		database.unsafeMode(true);
	}
	await queryRunner.query('PRAGMA writable_schema = ON');
	try {
		await queryRunner.query(`UPDATE "sqlite_master" SET "sql" = ? WHERE "type" = 'table' AND "name" = ?`, [
			rewritten,
			TABLE
		]);
		// A new schema version makes every connection read the definition again.
		await queryRunner.query(`PRAGMA schema_version = ${Number(version) + 1}`);
	} finally {
		await queryRunner.query('PRAGMA writable_schema = OFF');
		if (defensive) {
			database.unsafeMode(false);
		}
	}
}

/** What this migration uses of a better-sqlite3 database. */
interface SqliteHandle {
	unsafeMode?: (unsafe?: boolean) => unknown;
}
