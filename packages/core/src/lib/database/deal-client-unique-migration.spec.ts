// cspell:ignore dflt
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { AddCrmColumnsToContactsAndDeals1791000051100 } from './migrations/1791000051100-AddCrmColumnsToContactsAndDeals';
import { DropDealClientUniqueConstraint1791000094600 } from './migrations/1791000094600-DropDealClientUniqueConstraint';

/**
 * `deal.clientId` was unique, so a client could have one deal only. The migration makes the key a plain index.
 *
 * The SQLite branch runs for real, against the `deal` table the migration chain leaves behind: its last rebuild, read
 * from that migration's source, so the fixture cannot drift from the shape an installation has. The PostgreSQL and
 * MySQL branches are checked by the statements they issue, against a stub that answers their catalogue reads.
 */
const LAST_SQLITE_DEAL_MIGRATION = '1740811220961-AlterBaseEntityAddDeletedByUserIdColumn.ts';

const UNIQUE_KEY = 'REL_1ae3abc0ae1dcf6c13f49b62b5';
const INDEX = 'IDX_1ae3abc0ae1dcf6c13f49b62b5';

const STUB_ID = '11111111-1111-4111-8111-111111111111';
const ACME = 'c0000000-0000-4000-8000-000000000001';
const GLOBEX = 'c0000000-0000-4000-8000-000000000002';

/** The `deal` CREATE TABLE and its indexes exactly as the migration chain leaves them. */
function currentSqliteDealSchema(): { table: string; indexes: string[] } {
	const source = fs.readFileSync(path.join(__dirname, 'migrations', LAST_SQLITE_DEAL_MIGRATION), 'utf8');
	const up = source.slice(
		source.indexOf('public async sqliteUpQueryRunner'),
		source.indexOf('public async sqliteDownQueryRunner')
	);
	const tables = up.match(/CREATE TABLE "temporary_deal" \([^`]*\)/g) ?? [];
	const indexes = up.match(/CREATE INDEX "[^"]+" ON "deal" \([^)]*\)/g) ?? [];

	return {
		table: tables[tables.length - 1].replace('"temporary_deal"', '"deal"'),
		indexes: [...new Set(indexes)]
	};
}

describe('DropDealClientUniqueConstraint on SQLite', () => {
	let dbPath: string;
	let dataSource: DataSource;

	const insertDeal = (id: string, clientId: string | null, deletedAt: string | null = null) =>
		dataSource.query(
			`INSERT INTO "deal" ("id", "title", "probability", "stageId", "clientId", "deletedAt") VALUES (?, ?, 3, ?, ?, ?)`,
			[id, `Deal ${id}`, STUB_ID, clientId, deletedAt]
		);

	const deals = () => dataSource.query(`SELECT * FROM "deal" ORDER BY "id"`);

	const tableSql = async (): Promise<string> => {
		const [row] = await dataSource.query(
			`SELECT "sql" FROM "sqlite_master" WHERE "type" = 'table' AND "name" = 'deal'`
		);
		return row.sql;
	};

	const columns = () => dataSource.query(`PRAGMA table_info("deal")`);
	const foreignKeys = () => dataSource.query(`PRAGMA foreign_key_list("deal")`);
	const indexNames = async (): Promise<string[]> =>
		(
			await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = 'deal' AND "sql" IS NOT NULL ORDER BY "name"`
			)
		).map((index: { name: string }) => index.name);

	const up = () => dataSource.runMigrations({ transaction: 'each' });
	const down = () => dataSource.undoLastMigration({ transaction: 'each' });

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-deal-client-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			migrations: [DropDealClientUniqueConstraint1791000094600],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();

		const { table, indexes } = currentSqliteDealSchema();
		const referenced = new Set([...table.matchAll(/REFERENCES "([^"]+)"/g)].map(([, name]) => name));
		for (const name of referenced) {
			await dataSource.query(`CREATE TABLE "${name}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
		await dataSource.query(`INSERT INTO "pipeline_stage" ("id") VALUES (?)`, [STUB_ID]);
		await dataSource.query(`INSERT INTO "organization_contact" ("id") VALUES (?), (?)`, [ACME, GLOBEX]);
		await dataSource.query(table);
		for (const index of indexes) {
			await dataSource.query(index);
		}
		await insertDeal('d-1', ACME);
		await insertDeal('d-2', null);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it('control: before the migration a client has one deal at most, a withdrawn one included', async () => {
		await insertDeal('d-3', GLOBEX, '2026-01-01 00:00:00');

		await expect(insertDeal('d-4', ACME)).rejects.toThrow(/UNIQUE constraint failed: deal\.clientId/);
		await expect(insertDeal('d-5', GLOBEX)).rejects.toThrow(/UNIQUE constraint failed: deal\.clientId/);
	});

	it('lets a client have several deals', async () => {
		await up();

		await expect(insertDeal('d-3', ACME)).resolves.toBeDefined();
		await expect(insertDeal('d-4', ACME)).resolves.toBeDefined();
	});

	it('keeps every row, column, foreign key and index, and adds the plain index', async () => {
		const before = {
			deals: await deals(),
			columns: await columns(),
			foreignKeys: await foreignKeys(),
			indexes: await indexNames()
		};
		expect(before.deals).toHaveLength(2);
		expect(before.foreignKeys.length).toBeGreaterThan(0);
		expect(before.indexes.length).toBeGreaterThan(0);

		await up();

		expect(await tableSql()).not.toContain('UNIQUE');
		expect(await deals()).toEqual(before.deals);
		expect(await columns()).toEqual(before.columns);
		expect(await foreignKeys()).toEqual(before.foreignKeys);
		expect(await indexNames()).toEqual([...before.indexes, INDEX].sort());
	});

	it('keeps a column added to the table since its last rebuild', async () => {
		await dataSource.query(`ALTER TABLE "deal" ADD COLUMN "amount" numeric`);
		await dataSource.query(`UPDATE "deal" SET "amount" = 1250.5 WHERE "id" = 'd-1'`);

		await up();

		expect((await deals()).map((deal: { amount: number }) => deal.amount)).toEqual([1250.5, null]);
	});

	it.each([
		['before', true],
		['after', false]
	])('keeps the columns, values and indexes of the CRM added %s it', async (_order, crmFirst) => {
		// The other tables that migration writes, as far as it reads them.
		for (const table of ['contact', 'pipeline', 'contact_buyer']) {
			await dataSource.query(`CREATE TABLE IF NOT EXISTS "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
		const scopeColumns = ['tenantId', 'organizationId'];
		for (const [table, columnNames] of Object.entries({
			organization_contact: [...scopeColumns, 'contactType', 'acquiredChannel'],
			pipeline: scopeColumns,
			pipeline_stage: ['pipelineId'],
			contact_buyer: ['companyCustomerId']
		})) {
			for (const column of columnNames) {
				await dataSource.query(`ALTER TABLE "${table}" ADD COLUMN "${column}" varchar`);
			}
		}
		await dataSource.query(`UPDATE "pipeline_stage" SET "pipelineId" = 'sales'`);
		const addCrmColumns = async () => {
			const queryRunner = dataSource.createQueryRunner();
			await new AddCrmColumnsToContactsAndDeals1791000051100().up(queryRunner);
			await queryRunner.release();
		};

		if (crmFirst) {
			await addCrmColumns();
			await up();
		} else {
			await up();
			await addCrmColumns();
		}

		await insertDeal('d-3', ACME);
		expect(
			(await deals()).map((deal: Record<string, unknown>) => [
				deal['id'],
				deal['clientId'],
				deal['outcome'],
				deal['pipelineId'],
				deal['probabilityPercent']
			])
		).toEqual([
			['d-1', ACME, 'OPEN', 'sales', 60],
			['d-2', null, 'OPEN', 'sales', 60],
			['d-3', ACME, 'OPEN', null, null]
		]);
		expect(await indexNames()).toEqual(
			expect.arrayContaining([INDEX, 'IDX_deal_org_pipeline', 'UQ_deal_org_reference'])
		);
	});

	it('converts a unique key of another name, and does nothing on a second run', async () => {
		const renamed = (await tableSql()).replace(UNIQUE_KEY, 'deal_client_key');
		await dataSource.query(`DROP TABLE "deal"`);
		await dataSource.query(renamed);

		await up();
		const converted = await tableSql();
		expect(converted).not.toContain('UNIQUE');

		const queryRunner = dataSource.createQueryRunner();
		await new DropDealClientUniqueConstraint1791000094600().up(queryRunner);
		await queryRunner.release();
		expect(await tableSql()).toBe(converted);
	});

	it('reverts to the unique key while every client has one deal, and runs again', async () => {
		const indexesBefore = await indexNames();
		const dealsBefore = await deals();
		await up();
		await down();

		expect(await tableSql()).toContain(`CONSTRAINT "${UNIQUE_KEY}" UNIQUE ("clientId")`);
		expect(await indexNames()).toEqual(indexesBefore);
		expect(await deals()).toEqual(dealsBefore);
		await expect(insertDeal('d-3', ACME)).rejects.toThrow(/UNIQUE constraint failed/);

		await up();
		await expect(insertDeal('d-3', ACME)).resolves.toBeDefined();
	});

	it('refuses to revert once a client has two deals, names them and changes nothing', async () => {
		await up();
		await insertDeal('d-3', ACME, '2026-01-01 00:00:00');
		const before = { sql: await tableSql(), indexes: await indexNames(), deals: await deals() };

		await expect(down()).rejects.toThrow(`${ACME} (deals d-1, d-3)`);

		expect({ sql: await tableSql(), indexes: await indexNames(), deals: await deals() }).toEqual(before);
	});
});

/**
 * A query runner that records the DDL it is given and keeps the indexes and unique keys of `deal` by name, so the
 * catalogue reads answer what the statements before them left.
 */
function scriptedRunner(type: 'postgres' | 'mysql', initial: { unique: string[]; plain: string[] }) {
	const statements: string[] = [];
	const unique = new Set(initial.unique);
	const plain = new Set(initial.plain);

	const query = async (sql: string, parameters: unknown[] = []) => {
		if (/pg_constraint|GROUP_CONCAT/.test(sql)) {
			return [...unique].map((name) => ({ name, indexName: name }));
		}
		if (/pg_indexes|pg_class|information_schema/i.test(sql)) {
			return parameters.some((it) => plain.has(String(it))) ? [{ found: 1 }] : [];
		}
		if (!/^(CREATE|DROP|ALTER) /.test(sql)) {
			return [];
		}
		statements.push(sql);
		const [, created] = /CREATE INDEX ["`](\w+)/.exec(sql) ?? [];
		const [, createdUnique] = /(?:CREATE UNIQUE INDEX|ADD CONSTRAINT) ["`](\w+)/.exec(sql) ?? [];
		const [, dropped] = /(?:DROP INDEX(?: IF EXISTS)?|DROP CONSTRAINT) ["`](\w+)/.exec(sql) ?? [];
		if (created) plain.add(created);
		if (createdUnique) unique.add(createdUnique);
		if (dropped) {
			plain.delete(dropped);
			unique.delete(dropped);
		}
		return [];
	};

	const queryRunner = { connection: { options: { type } }, isTransactionActive: true, query };
	return { queryRunner: queryRunner as unknown as QueryRunner, statements };
}

describe('DropDealClientUniqueConstraint on PostgreSQL and MySQL, by its statements', () => {
	const migration = new DropDealClientUniqueConstraint1791000094600();

	it.each([
		[
			'postgres' as const,
			[`CREATE INDEX "${INDEX}" ON "deal" ("clientId")`, `ALTER TABLE "deal" DROP CONSTRAINT "${UNIQUE_KEY}"`],
			[`ALTER TABLE "deal" ADD CONSTRAINT "${UNIQUE_KEY}" UNIQUE ("clientId")`, `DROP INDEX IF EXISTS "${INDEX}"`]
		],
		[
			// The foreign key on `clientId` needs an index at every moment, so the new one is created first.
			'mysql' as const,
			[`CREATE INDEX \`${INDEX}\` ON \`deal\` (\`clientId\`)`, `DROP INDEX \`${UNIQUE_KEY}\` ON \`deal\``],
			[`CREATE UNIQUE INDEX \`${UNIQUE_KEY}\` ON \`deal\` (\`clientId\`)`, `DROP INDEX \`${INDEX}\` ON \`deal\``]
		]
	])('swaps the keys on %s and back, creating the new one before it drops the old one', async (type, up, down) => {
		const { queryRunner, statements } = scriptedRunner(type, { unique: [UNIQUE_KEY], plain: [] });

		await migration.up(queryRunner);
		expect(statements.splice(0)).toEqual(up);

		await migration.up(queryRunner);
		expect(statements.splice(0)).toEqual([]);

		await migration.down(queryRunner);
		expect(statements).toEqual(down);
	});

	it('limits the lock wait on PostgreSQL before it reads deal, in both directions', async () => {
		for (const direction of ['up', 'down'] as const) {
			const { queryRunner } = scriptedRunner('postgres', { unique: [UNIQUE_KEY], plain: [] });
			const query = jest.spyOn(queryRunner, 'query');

			await migration[direction](queryRunner);

			expect(query.mock.calls[0][0]).toMatch(/lock_timeout/);
		}
	});

	it('finishes on MySQL a run that stopped after it created the plain index', async () => {
		const { queryRunner, statements } = scriptedRunner('mysql', { unique: [UNIQUE_KEY], plain: [INDEX] });

		await migration.up(queryRunner);

		expect(statements).toEqual([`DROP INDEX \`${UNIQUE_KEY}\` ON \`deal\``]);
	});
});
