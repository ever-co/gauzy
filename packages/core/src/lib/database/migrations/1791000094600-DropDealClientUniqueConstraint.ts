import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { createIndexIfMissing, hasIndex, migrationDialect } from '../migration-helpers';

/** The unique clause of `deal` on exactly `clientId`, whatever the constraint is named. */
const SQLITE_CLIENT_UNIQUE_CLAUSE = /,\s*CONSTRAINT "[^"]+" UNIQUE \("clientId"\)/;

/**
 * Lets a client have more than one deal: the unique key on `deal.clientId` becomes a plain index.
 *
 * `Deal.client` was mapped as a one-to-one relation, so every database carries UNIQUE("clientId"): the second deal
 * of a client was refused, also when the first one was withdrawn (a soft-deleted row keeps its key).
 *
 * Only the key changes. No column is added or removed and no row is written, and the foreign key to
 * `organization_contact` stays. Existing data always fits the plain index. The reverse does not hold: once a client
 * has two deals, the unique key cannot come back, so `down()` refuses with the clients and their deals, before it
 * changes anything.
 *
 * The unique key is found by its column rather than by its name, so an install whose key was created under another
 * name is converted too, and a second run finds nothing left to do.
 */
export class DropDealClientUniqueConstraint1791000094600 implements MigrationInterface {
	name = 'DropDealClientUniqueConstraint1791000094600';

	/** The unique key TypeORM derived for the one-to-one relation. */
	private readonly uniqueKey = 'REL_1ae3abc0ae1dcf6c13f49b62b5';
	/** The plain index TypeORM derives for `@ColumnIndex()` on `clientId`, so a schema diff stays empty. */
	private readonly index = { name: 'IDX_1ae3abc0ae1dcf6c13f49b62b5', columns: ['clientId'] };

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(`${this.name} start running!`));

		switch (migrationDialect(queryRunner)) {
			case 'sqlite':
				await this.sqliteRebuildDeal(queryRunner, (definition) =>
					definition.replace(SQLITE_CLIENT_UNIQUE_CLAUSE, '')
				);
				await createIndexIfMissing(queryRunner, 'deal', this.index);
				break;
			case 'postgres':
				await this.postgresLimitLockWait(queryRunner);
				await createIndexIfMissing(queryRunner, 'deal', this.index);
				for (const name of await this.postgresClientUniqueKeys(queryRunner)) {
					await queryRunner.query(`ALTER TABLE "deal" DROP CONSTRAINT "${name}"`);
				}
				break;
			case 'mysql':
				// The plain index first: the foreign key on `clientId` needs an index at every moment, and MySQL
				// refuses to drop the last one that serves it.
				await createIndexIfMissing(queryRunner, 'deal', this.index);
				for (const name of await this.mysqlClientUniqueKeys(queryRunner)) {
					await queryRunner.query(`DROP INDEX \`${name}\` ON \`deal\``);
				}
				break;
		}
	}

	/**
	 * Down Migration
	 *
	 * @param queryRunner
	 */
	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(`${this.name} reverting changes!`));
		const dialect = migrationDialect(queryRunner);
		if (dialect === 'postgres') {
			// Before the check too: it reads `deal`, so it can wait for a lock as well.
			await this.postgresLimitLockWait(queryRunner);
		}
		await this.assertOneDealPerClient(queryRunner);

		switch (dialect) {
			case 'sqlite':
				await queryRunner.query(`DROP INDEX IF EXISTS "${this.index.name}"`);
				await this.sqliteRebuildDeal(queryRunner, (definition) => {
					if (SQLITE_CLIENT_UNIQUE_CLAUSE.test(definition)) {
						return definition;
					}
					const closing = definition.lastIndexOf(')');
					const clause = `, CONSTRAINT "${this.uniqueKey}" UNIQUE ("clientId")`;
					return definition.slice(0, closing) + clause + definition.slice(closing);
				});
				break;
			case 'postgres':
				if (!(await this.postgresClientUniqueKeys(queryRunner)).length) {
					await queryRunner.query(
						`ALTER TABLE "deal" ADD CONSTRAINT "${this.uniqueKey}" UNIQUE ("clientId")`
					);
				}
				await queryRunner.query(`DROP INDEX IF EXISTS "${this.index.name}"`);
				break;
			case 'mysql':
				if (!(await this.mysqlClientUniqueKeys(queryRunner)).length) {
					await queryRunner.query(`CREATE UNIQUE INDEX \`${this.uniqueKey}\` ON \`deal\` (\`clientId\`)`);
				}
				if (await hasIndex(queryRunner, 'deal', this.index.name)) {
					await queryRunner.query(`DROP INDEX \`${this.index.name}\` ON \`deal\``);
				}
				break;
		}
	}

	/**
	 * Refuses to revert while a client has more than one deal, withdrawn deals included: the unique key counts them
	 * too. It deletes nothing: the operator decides which deal keeps the client.
	 */
	private async assertOneDealPerClient(queryRunner: QueryRunner): Promise<void> {
		const quote = migrationDialect(queryRunner) === 'mysql' ? '`' : '"';
		const q = (name: string) => `${quote}${name}${quote}`;
		const deals: Array<{ id: string; clientId: string }> = await queryRunner.query(
			`SELECT ${q('id')}, ${q('clientId')} FROM ${q('deal')} WHERE ${q('clientId')} IN (` +
				`SELECT ${q('clientId')} FROM ${q('deal')} WHERE ${q('clientId')} IS NOT NULL ` +
				`GROUP BY ${q('clientId')} HAVING COUNT(*) > 1) ORDER BY ${q('clientId')}, ${q('id')}`
		);
		if (!deals.length) {
			return;
		}

		const dealsByClient = new Map<string, string[]>();
		for (const { id, clientId } of deals) {
			const ids = dealsByClient.get(clientId);
			if (ids) {
				ids.push(id);
			} else {
				dealsByClient.set(clientId, [id]);
			}
		}
		const list = [...dealsByClient].map(([clientId, ids]) => `${clientId} (deals ${ids.join(', ')})`).join('; ');
		throw new Error(
			`${this.name}: cannot restore one deal per client, these clients have more than one: ${list}. ` +
				`Give all but one deal of each another client, or none, and revert again.`
		);
	}

	/** Names of the UNIQUE constraints of `deal` on exactly `clientId`. */
	private async postgresClientUniqueKeys(queryRunner: QueryRunner): Promise<string[]> {
		const rows: Array<{ name: string }> = await queryRunner.query(
			`SELECT c."conname" AS "name" FROM "pg_constraint" c
			WHERE c."conrelid" = '"deal"'::regclass AND c."contype" = 'u'
			AND c."conkey" = ARRAY[(SELECT a."attnum" FROM "pg_attribute" a WHERE a."attrelid" = c."conrelid" AND a."attname" = 'clientId')]`
		);
		return rows.map(({ name }) => name);
	}

	/**
	 * Gives up after 5 s instead of queueing every later query on `deal` behind a long transaction; the migration
	 * rolls back and runs again on the next start. `SET LOCAL` ends with this migration's transaction.
	 */
	private async postgresLimitLockWait(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
	}

	/**
	 * Names of the unique indexes of `deal` on exactly `clientId`. MySQL commits each DDL statement on its own, so a
	 * run that stopped half way is picked up from what it left.
	 */
	private async mysqlClientUniqueKeys(queryRunner: QueryRunner): Promise<string[]> {
		const rows: Array<{ indexName: string }> = await queryRunner.query(
			`SELECT \`INDEX_NAME\` AS \`indexName\` FROM \`information_schema\`.\`STATISTICS\`
			WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`TABLE_NAME\` = 'deal' AND \`NON_UNIQUE\` = 0
			GROUP BY \`INDEX_NAME\`
			HAVING GROUP_CONCAT(\`COLUMN_NAME\` ORDER BY \`SEQ_IN_INDEX\`) = 'clientId'`
		);
		return rows.map(({ indexName }) => indexName);
	}

	/**
	 * SQLite declares the unique key inside `CREATE TABLE` and cannot drop it from there, so the table is rebuilt:
	 * copy, drop, rename, then its indexes again. The new definition is the table's own current one with `change`
	 * applied, not one restated by hand, which could leave out a column added since.
	 *
	 * Nothing references `deal`, and TypeORM turns foreign keys off around migrations, so dropping the old table
	 * removes no other row.
	 */
	private async sqliteRebuildDeal(queryRunner: QueryRunner, change: (definition: string) => string): Promise<void> {
		const [table]: Array<{ sql: string }> = await queryRunner.query(
			`SELECT "sql" FROM "sqlite_master" WHERE "type" = 'table' AND "name" = 'deal'`
		);
		if (!table?.sql) {
			throw new Error(`${this.name}: table "deal" not found`);
		}
		const definition = change(table.sql);
		if (definition === table.sql) {
			return; // already in the requested shape
		}

		const indexes: Array<{ sql: string }> = await queryRunner.query(
			`SELECT "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = 'deal' AND "sql" IS NOT NULL`
		);
		const columns: Array<{ name: string }> = await queryRunner.query(`PRAGMA table_info("deal")`);
		const columnList = columns.map(({ name }) => `"${name}"`).join(', ');

		await queryRunner.query(
			definition.replace(/^CREATE TABLE\s+(?:"deal"|'deal'|`deal`|deal)/i, 'CREATE TABLE "temporary_deal"')
		);
		await queryRunner.query(`INSERT INTO "temporary_deal" (${columnList}) SELECT ${columnList} FROM "deal"`);
		await queryRunner.query(`DROP TABLE "deal"`);
		await queryRunner.query(`ALTER TABLE "temporary_deal" RENAME TO "deal"`);
		for (const { sql } of indexes) {
			await queryRunner.query(sql);
		}
	}
}
