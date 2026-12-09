/**
 * The completeness and translation draft tables of the catalogue, created on a real better-sqlite3 database with
 * its foreign keys enforced, and on runners that record what PostgreSQL and MySQL would be sent.
 *
 * `@gauzy/core` is replaced by its migration helpers module, which is what the migration imports from it: the
 * barrel boots the whole application. The kernel tables the new tables reference carry only their ids.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { DataSource, QueryRunner } from 'typeorm';
import { CreateItemCompletenessAndTranslationDraftTables1791000022160 } from './migrations/1791000022160-CreateItemCompletenessAndTranslationDraftTables';

const TENANT = 'aa000000-0000-4000-8000-000000000001';
const ACME = 'bb000000-0000-4000-8000-000000000001';
const ESPRESSO = 'cc000000-0000-4000-8000-000000000001';
const FILTER_PAPERS = 'cc000000-0000-4000-8000-000000000002';
const WEB_SHOP = 'dd000000-0000-4000-8000-000000000001';
const MARKET = 'dd000000-0000-4000-8000-000000000002';

const KERNEL_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "product" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "channel" ("id" varchar PRIMARY KEY NOT NULL)`
];

interface IScore {
	productId?: string;
	channelId?: string | null;
	languageCode?: string;
	deletedAt?: string;
}

interface IDraft {
	field?: string;
	status?: string;
	deletedAt?: string;
}

describe('CreateItemCompletenessAndTranslationDraftTables1791000022160 (SQLite)', () => {
	let dataSource: DataSource;
	let sequence = 0;

	function nextId(): string {
		sequence += 1;
		return `ee000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
	}

	async function up(): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new CreateItemCompletenessAndTranslationDraftTables1791000022160().up(queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async function down(): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new CreateItemCompletenessAndTranslationDraftTables1791000022160().down(queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async function schema(): Promise<unknown[]> {
		return dataSource.query(`SELECT "type", "name", "sql" FROM sqlite_master ORDER BY "type", "name"`);
	}

	/** The web shop unless the case names another channel, or none. */
	function channelOf(score: IScore): string | null {
		if (score.channelId === undefined) {
			return WEB_SHOP;
		}
		return score.channelId;
	}

	async function insertScore(score: IScore = {}): Promise<void> {
		const channelId = channelOf(score);
		await dataSource.query(
			`INSERT INTO "item_completeness" ("id", "tenantId", "organizationId", "productId", "channelId", "languageCode", "score", "missing", "computedAt", "deletedAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				nextId(),
				TENANT,
				ACME,
				score.productId ?? ESPRESSO,
				channelId,
				score.languageCode ?? 'en',
				0.6667,
				'["IMAGE","BARCODE"]',
				'2026-11-01 02:00:00',
				score.deletedAt ?? null
			]
		);
	}

	async function insertDraft(draft: IDraft = {}): Promise<void> {
		const columns = [
			'id',
			'tenantId',
			'organizationId',
			'entityType',
			'entityId',
			'languageCode',
			'field',
			'value'
		];
		const values: unknown[] = [
			nextId(),
			TENANT,
			ACME,
			'Product',
			ESPRESSO,
			'fr',
			draft.field ?? 'name',
			'Expresso'
		];
		if (draft.status) {
			columns.push('status');
			values.push(draft.status);
		}
		if (draft.deletedAt) {
			columns.push('deletedAt');
			values.push(draft.deletedAt);
		}
		const placeholders = values.map(() => '?').join(', ');
		const columnList = columns.map((column) => `"${column}"`).join(', ');
		await dataSource.query(`INSERT INTO "item_translation_draft" (${columnList}) VALUES (${placeholders})`, values);
	}

	async function countRows(table: string): Promise<number> {
		const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${table}"`);
		return Number(row.count);
	}

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
		await dataSource.initialize();
		await dataSource.query(`PRAGMA foreign_keys = ON`);
		for (const ddl of KERNEL_TABLES) {
			await dataSource.query(ddl);
		}
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT]);
		await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [ACME]);
		await dataSource.query(`INSERT INTO "product" ("id") VALUES (?), (?)`, [ESPRESSO, FILTER_PAPERS]);
		await dataSource.query(`INSERT INTO "channel" ("id") VALUES (?), (?)`, [WEB_SHOP, MARKET]);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	it('creates the two tables with their columns', async () => {
		await up();

		const completeness: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("item_completeness")`);
		const drafts: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("item_translation_draft")`);
		expect(completeness.map((column) => column.name)).toEqual(
			expect.arrayContaining(['productId', 'channelId', 'languageCode', 'score', 'missing', 'computedAt'])
		);
		expect(drafts.map((column) => column.name)).toEqual(
			expect.arrayContaining([
				'entityType',
				'entityId',
				'languageCode',
				'field',
				'value',
				'status',
				'createdById'
			])
		);
	});

	it('issues no DDL and changes no schema when it runs again', async () => {
		await up();
		const before = await schema();
		const queryRunner = dataSource.createQueryRunner();
		const query = jest.spyOn(queryRunner, 'query');

		await new CreateItemCompletenessAndTranslationDraftTables1791000022160().up(queryRunner);
		await queryRunner.release();

		const statements = query.mock.calls.map(([sql]) => sql);
		expect(statements.filter((sql) => /^(CREATE|ALTER|DROP)\b/.test(sql))).toEqual([]);
		await expect(schema()).resolves.toEqual(before);
	});

	it('holds one live score per item, channel and language', async () => {
		await up();
		await insertScore({ deletedAt: '2026-10-01 00:00:00' });
		await insertScore();
		await insertScore({ channelId: MARKET });
		await insertScore({ languageCode: 'fr' });
		await insertScore({ productId: FILTER_PAPERS });

		await expect(insertScore()).rejects.toThrow(/UNIQUE constraint failed/);
	});

	it('holds one live score over every channel per item and language', async () => {
		await up();
		await insertScore({ channelId: null, deletedAt: '2026-10-01 00:00:00' });
		await insertScore({ channelId: null });
		await insertScore({ channelId: null, languageCode: 'fr' });
		await insertScore({ channelId: WEB_SHOP });

		await expect(insertScore({ channelId: null })).rejects.toThrow(/UNIQUE constraint failed/);
	});

	it('removes the scores of a deleted item and of a deleted channel', async () => {
		await up();
		await insertScore({ channelId: WEB_SHOP });
		await insertScore({ channelId: MARKET, productId: FILTER_PAPERS });
		await insertScore({ channelId: null, productId: FILTER_PAPERS });

		await dataSource.query(`DELETE FROM "product" WHERE "id" = ?`, [ESPRESSO]);
		await dataSource.query(`DELETE FROM "channel" WHERE "id" = ?`, [MARKET]);

		const rows: Array<{ productId: string; channelId: string | null }> = await dataSource.query(
			`SELECT "productId", "channelId" FROM "item_completeness"`
		);
		expect(rows).toEqual([{ productId: FILTER_PAPERS, channelId: null }]);
	});

	it('refuses a score of an item or a channel that does not exist', async () => {
		await up();

		await expect(insertScore({ productId: 'cc000000-0000-4000-8000-00000000ffff' })).rejects.toThrow(
			/FOREIGN KEY constraint failed/
		);
		await expect(insertScore({ channelId: 'dd000000-0000-4000-8000-00000000ffff' })).rejects.toThrow(
			/FOREIGN KEY constraint failed/
		);
	});

	it('stores a new translation as a draft', async () => {
		await up();
		await insertDraft();

		const [row] = await dataSource.query(`SELECT "status", "createdById" FROM "item_translation_draft"`);
		expect(row).toEqual({ status: 'DRAFT', createdById: null });
	});

	it('holds one open draft per entity, language and field, beside its approved and rejected ones', async () => {
		await up();
		await insertDraft({ status: 'APPROVED' });
		await insertDraft({ status: 'REJECTED' });
		await insertDraft({ deletedAt: '2026-10-01 00:00:00' });
		await insertDraft();
		await insertDraft({ field: 'description' });

		await expect(insertDraft()).rejects.toThrow(/UNIQUE constraint failed/);
		await expect(countRows('item_translation_draft')).resolves.toBe(5);
	});

	it('drops its two tables and nothing else on the way down', async () => {
		const before = await schema();
		await up();

		await down();

		await expect(schema()).resolves.toEqual(before);
		await expect(countRows('product')).resolves.toBe(2);
		await expect(countRows('channel')).resolves.toBe(2);
	});
});

/**
 * A runner for a database this machine has no server for: it records each statement, finds no table, index or
 * constraint, and reads no rows.
 */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: string[] } {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;

	return { queryRunner, statements };
}

describe('CreateItemCompletenessAndTranslationDraftTables1791000022160 on PostgreSQL and MySQL', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	async function statementsOf(type: string): Promise<string[]> {
		const { queryRunner, statements } = recordingRunner(type);
		await new CreateItemCompletenessAndTranslationDraftTables1791000022160().up(queryRunner);
		return statements;
	}

	it('holds the rules as partial unique indexes on PostgreSQL, under the catalogue lock', async () => {
		const statements = await statementsOf('postgres');

		expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(statements).toContain(
			'CREATE UNIQUE INDEX "UQ_item_completeness_channel" ON "item_completeness" ("productId", "channelId", "languageCode") WHERE "channelId" IS NOT NULL AND "deletedAt" IS NULL'
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX "UQ_item_completeness_all_channels" ON "item_completeness" ("productId", "languageCode") WHERE "channelId" IS NULL AND "deletedAt" IS NULL'
		);
		expect(statements).toContain(
			`CREATE UNIQUE INDEX "UQ_item_translation_draft_open" ON "item_translation_draft" ("entityType", "entityId", "languageCode", "field") WHERE "status" = 'DRAFT' AND "deletedAt" IS NULL`
		);
		expect(statements).toContain(
			'ALTER TABLE "item_completeness" ADD CONSTRAINT "FK_item_completeness_channel" FOREIGN KEY ("channelId") REFERENCES "channel"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
		);
		expect(statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'))).toHaveLength(2);
	});

	it('holds the rules through stored keys on MySQL, which has no partial index', async () => {
		const statements = await statementsOf('mysql');
		const completeness = statements.find((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS `item_completeness`'));
		const drafts = statements.find((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS `item_translation_draft`'));

		expect(completeness).toContain(
			'`allChannelsKey` tinyint GENERATED ALWAYS AS (IF(`channelId` IS NULL AND `deletedAt` IS NULL, 1, NULL)) VIRTUAL'
		);
		expect(drafts).toContain(
			"`openDraftKey` tinyint GENERATED ALWAYS AS (IF(`status` = 'DRAFT' AND `deletedAt` IS NULL, 1, NULL)) STORED"
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_item_completeness_channel` ON `item_completeness` (`productId`, `channelId`, `languageCode`, `deletedKey`)'
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_item_completeness_all_channels` ON `item_completeness` (`productId`, `languageCode`, `allChannelsKey`)'
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_item_translation_draft_open` ON `item_translation_draft` (`entityType`, `entityId`, `languageCode`, `field`, `openDraftKey`)'
		);
		const created = statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'));
		expect(created.every((sql) => sql.endsWith('ENGINE=InnoDB'))).toBe(true);
	});

	it('creates every column a MySQL unique index names, its stored keys included', async () => {
		const statements = await statementsOf('mysql');
		const uniqueIndexes = statements.filter((sql) => sql.startsWith('CREATE UNIQUE INDEX'));

		expect(uniqueIndexes).toHaveLength(3);
		for (const index of uniqueIndexes) {
			const [, tableName, tuple] = /ON `([a-z_]+)` \((.*)\)$/.exec(index) ?? [];
			const tableDdl = statements.find((sql) => sql.startsWith(`CREATE TABLE IF NOT EXISTS \`${tableName}\``));
			const missing = tuple.split(', ').filter((name) => !tableDdl?.includes(`${name} `));
			expect({ index, missing }).toEqual({ index, missing: [] });
		}
	});

	it('gives no column a STORED generated key reads a foreign key that cascades or sets null, which MySQL refuses', async () => {
		const statements = await statementsOf('mysql');
		const storedBases = storedGeneratedBaseColumns(statements);
		const actingKeys = statements.flatMap(foreignKeyWithAction);

		expect(actingKeys.map((key) => key.column)).toEqual(
			expect.arrayContaining(['tenantId', 'organizationId', 'productId', 'channelId'])
		);
		const refused = actingKeys.filter((key) => storedBases.get(key.table)?.has(key.column));
		expect(refused).toEqual([]);
	});
});

/** The columns each table's STORED generated columns read, from the MySQL `CREATE TABLE` statements. */
function storedGeneratedBaseColumns(statements: string[]): Map<string, Set<string>> {
	const bases = new Map<string, Set<string>>();
	for (const sql of statements) {
		const table = /^CREATE TABLE IF NOT EXISTS `([a-z_]+)`/.exec(sql)?.[1];
		if (!table) {
			continue;
		}
		const columns = new Set<string>();
		for (const [, expression] of sql.matchAll(/GENERATED ALWAYS AS \((.+?)\) STORED/g)) {
			for (const [, column] of expression.matchAll(/`([A-Za-z]+)`/g)) {
				columns.add(column);
			}
		}
		bases.set(table, columns);
	}
	return bases;
}

/** A foreign key whose delete or update rule writes the child row: the actions MySQL refuses on a stored key's base. */
function foreignKeyWithAction(sql: string): Array<{ table: string; column: string }> {
	const match =
		/^ALTER TABLE `([a-z_]+)` ADD CONSTRAINT `\w+` FOREIGN KEY \(`(\w+)`\).* ON DELETE (.+) ON UPDATE (.+)$/.exec(
			sql
		);
	if (!match) {
		return [];
	}
	const [, table, column, onDelete, onUpdate] = match;
	const writesChild = (rule: string) => ['CASCADE', 'SET NULL', 'SET DEFAULT'].includes(rule);
	if (!writesChild(onDelete) && !writesChild(onUpdate)) {
		return [];
	}
	return [{ table, column }];
}
