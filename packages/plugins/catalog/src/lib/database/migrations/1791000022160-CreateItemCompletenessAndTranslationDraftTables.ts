import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	migrationDialect,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

/**
 * A unique rule held among the rows that are not deleted. PostgreSQL and SQLite hold it as a partial index with
 * `predicate`. MySQL has no partial index: its index adds `mysqlKey`, a stored generated column that is null on
 * every row outside the rule, so only the rows the predicate names collide.
 */
interface IUniqueRule {
	readonly name: string;
	readonly columns: readonly string[];
	readonly predicate: string;
	readonly mysqlKey: string;
}

/** A table's keys; its columns are in the `CREATE TABLE` statements below. */
interface ITableKeys {
	readonly name: string;
	readonly indexes: readonly MigrationIndexSpec[];
	readonly unique: readonly IUniqueRule[];
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

const COMPLETENESS = 'item_completeness';
const TRANSLATION_DRAFT = 'item_translation_draft';

const LOCK_KEY = 'gauzy-catalog:migrations';

/**
 * One score per item, channel and language. A row without a channel is the score over every channel: no database
 * finds two nulls equal, so that row has a rule of its own.
 */
const COMPLETENESS_KEYS: ITableKeys = {
	name: COMPLETENESS,
	indexes: [
		...tenantOrganizationBaseIndexes(COMPLETENESS),
		{ name: 'IDX_item_completeness_product', columns: ['productId'] },
		{ name: 'IDX_item_completeness_channel', columns: ['channelId'] }
	],
	unique: [
		{
			name: 'UQ_item_completeness_channel',
			columns: ['productId', 'channelId', 'languageCode'],
			predicate: '"channelId" IS NOT NULL AND "deletedAt" IS NULL',
			mysqlKey: 'deletedKey'
		},
		{
			name: 'UQ_item_completeness_all_channels',
			columns: ['productId', 'languageCode'],
			predicate: '"channelId" IS NULL AND "deletedAt" IS NULL',
			mysqlKey: 'allChannelsKey'
		}
	],
	// A score is worth nothing once its item or its channel is gone.
	foreignKeys: [
		...tenantOrganizationForeignKeys(COMPLETENESS),
		{ name: 'FK_item_completeness_product', column: 'productId', references: 'product', onDelete: 'CASCADE' },
		{ name: 'FK_item_completeness_channel', column: 'channelId', references: 'channel', onDelete: 'CASCADE' }
	]
};

/**
 * One open draft per record, language and field: an approved or rejected draft stays as the record of what was
 * proposed, and a new draft may follow it.
 */
const TRANSLATION_DRAFT_KEYS: ITableKeys = {
	name: TRANSLATION_DRAFT,
	indexes: tenantOrganizationBaseIndexes(TRANSLATION_DRAFT),
	unique: [
		{
			name: 'UQ_item_translation_draft_open',
			columns: ['entityType', 'entityId', 'languageCode', 'field'],
			predicate: `"status" = 'DRAFT' AND "deletedAt" IS NULL`,
			mysqlKey: 'openDraftKey'
		}
	],
	foreignKeys: tenantOrganizationForeignKeys(TRANSLATION_DRAFT)
};

const TABLES: readonly ITableKeys[] = [COMPLETENESS_KEYS, TRANSLATION_DRAFT_KEYS];

function postgresTables(): Readonly<Record<string, string>> {
	const base = tenantOrganizationBaseColumns('postgres');
	return {
		[COMPLETENESS]: `CREATE TABLE IF NOT EXISTS "item_completeness" (${base}, "productId" uuid NOT NULL, "channelId" uuid, "languageCode" character varying(8) NOT NULL, "score" numeric(5,4) NOT NULL, "missing" text NOT NULL, "computedAt" TIMESTAMP NOT NULL, CONSTRAINT "PK_item_completeness_id" PRIMARY KEY ("id"))`,
		[TRANSLATION_DRAFT]: `CREATE TABLE IF NOT EXISTS "item_translation_draft" (${base}, "entityType" character varying(32) NOT NULL, "entityId" uuid NOT NULL, "languageCode" character varying(8) NOT NULL, "field" character varying(32) NOT NULL, "value" text NOT NULL, "status" character varying(12) NOT NULL DEFAULT 'DRAFT', "createdById" uuid, CONSTRAINT "PK_item_translation_draft_id" PRIMARY KEY ("id"))`
	};
}

function mysqlTables(): Readonly<Record<string, string>> {
	const base = tenantOrganizationBaseColumns('mysql');
	const deletedKey = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";
	// VIRTUAL, unlike the other keys: `FK_item_completeness_channel` cascades from `channelId`, and InnoDB refuses a
	// cascading action on a base column of a STORED generated column. A unique index on a VIRTUAL column holds the
	// same rule, as `noChannelKey` does on `sequence`.
	const allChannelsKey =
		'`allChannelsKey` tinyint GENERATED ALWAYS AS (IF(`channelId` IS NULL AND `deletedAt` IS NULL, 1, NULL)) VIRTUAL';
	const openDraftKey =
		"`openDraftKey` tinyint GENERATED ALWAYS AS (IF(`status` = 'DRAFT' AND `deletedAt` IS NULL, 1, NULL)) STORED";
	return {
		[COMPLETENESS]: `CREATE TABLE IF NOT EXISTS \`item_completeness\` (${base}, \`productId\` varchar(36) NOT NULL, \`channelId\` varchar(36) NULL, \`languageCode\` varchar(8) NOT NULL, \`score\` decimal(5,4) NOT NULL, \`missing\` text NOT NULL, \`computedAt\` datetime NOT NULL, ${deletedKey}, ${allChannelsKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		[TRANSLATION_DRAFT]: `CREATE TABLE IF NOT EXISTS \`item_translation_draft\` (${base}, \`entityType\` varchar(32) NOT NULL, \`entityId\` varchar(36) NOT NULL, \`languageCode\` varchar(8) NOT NULL, \`field\` varchar(32) NOT NULL, \`value\` text NOT NULL, \`status\` varchar(12) NOT NULL DEFAULT 'DRAFT', \`createdById\` varchar(36) NULL, ${openDraftKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`
	};
}

function sqliteTables(): Readonly<Record<string, string>> {
	const base = tenantOrganizationBaseColumns('sqlite');
	const completenessKeys = sqliteForeignKeys(COMPLETENESS_KEYS.foreignKeys);
	const draftKeys = sqliteForeignKeys(TRANSLATION_DRAFT_KEYS.foreignKeys);
	return {
		[COMPLETENESS]: `CREATE TABLE IF NOT EXISTS "item_completeness" (${base}, "productId" varchar NOT NULL, "channelId" varchar, "languageCode" varchar(8) NOT NULL, "score" numeric(5,4) NOT NULL, "missing" text NOT NULL, "computedAt" datetime NOT NULL, ${completenessKeys})`,
		[TRANSLATION_DRAFT]: `CREATE TABLE IF NOT EXISTS "item_translation_draft" (${base}, "entityType" varchar(32) NOT NULL, "entityId" varchar NOT NULL, "languageCode" varchar(8) NOT NULL, "field" varchar(32) NOT NULL, "value" text NOT NULL, "status" varchar(12) NOT NULL DEFAULT ('DRAFT'), "createdById" varchar, ${draftKeys})`
	};
}

function uniqueIndexOf(dialect: MigrationDialect, rule: IUniqueRule): MigrationIndexSpec {
	if (dialect === 'mysql') {
		return { name: rule.name, columns: [...rule.columns, rule.mysqlKey], unique: true };
	}
	const where = { postgres: rule.predicate, sqlite: rule.predicate };
	return { name: rule.name, columns: rule.columns, unique: true, where };
}

/**
 * The two catalogue tables of data quality: the completeness score of each item per channel and language, with
 * the required fields it lacks, and the machine drafts of missing translations, kept apart until a person
 * approves them.
 *
 * New tables only: no existing table, column or row is touched, so every existing route answers as before. Every
 * step checks first, so running `up` again issues no DDL; the PostgreSQL run holds the catalogue set's advisory
 * lock. `down` drops the two tables and nothing else.
 */
export class CreateItemCompletenessAndTranslationDraftTables1791000022160 implements MigrationInterface {
	name = 'CreateItemCompletenessAndTranslationDraftTables1791000022160';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		switch (migrationDialect(queryRunner)) {
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const table of [...TABLES].reverse()) {
			await dropTableIfExists(queryRunner, table.name);
		}
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.createTables(queryRunner, 'postgres', postgresTables());
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.createTables(queryRunner, 'mysql', mysqlTables());
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.createTables(queryRunner, 'sqlite', sqliteTables());
	}

	private async createTables(
		queryRunner: QueryRunner,
		dialect: MigrationDialect,
		statements: Readonly<Record<string, string>>
	): Promise<void> {
		for (const table of TABLES) {
			// `IF NOT EXISTS` as well: the API and the worker may both find the table missing when they start together.
			if (!(await queryRunner.hasTable(table.name))) {
				await queryRunner.query(statements[table.name]);
			}
			const uniqueIndexes = table.unique.map((rule) => uniqueIndexOf(dialect, rule));
			for (const index of [...table.indexes, ...uniqueIndexes]) {
				await createIndexIfMissing(queryRunner, table.name, index);
			}
			for (const foreignKey of table.foreignKeys) {
				await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
			}
		}
	}
}
