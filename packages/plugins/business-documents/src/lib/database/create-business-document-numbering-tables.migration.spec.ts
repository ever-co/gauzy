/**
 * `CreateBusinessDocumentNumberingTables1791000070110`, run on a real SQLite file database: the series and number
 * tables with their indexes, unique rules and foreign key; a second run changes nothing; `down` removes the two
 * tables. On PostgreSQL and MySQL, which this machine has no server for, the spec checks the statements the
 * migration sends.
 */
// The core barrel boots the whole application graph; the migration calls only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import {
	BUSINESS_DOCUMENT_NUMBERING_TABLES,
	CreateBusinessDocumentNumberingTables1791000070110
} from './migrations/1791000070110-CreateBusinessDocumentNumberingTables';
import {
	insertRow,
	isRefused,
	openSqliteDatabase,
	recordingRunner,
	runDown,
	runUp,
	schemaChanges,
	sqliteColumns,
	sqliteForeignKeyRules,
	sqliteIndexes,
	sqliteTables
} from './testing/migration-harness';

jest.setTimeout(60_000);

const MIGRATION = [CreateBusinessDocumentNumberingTables1791000070110];
const TABLES = ['business_document_series', 'business_document_number'];

function baseIndexes(table: string): string[] {
	return [`IDX_${table}_tenant`, `IDX_${table}_organization`, `IDX_${table}_is_active`, `IDX_${table}_is_archived`];
}

describe('CreateBusinessDocumentNumberingTables1791000070110', () => {
	let dir: string;
	let dataSource: DataSource;

	const insertSeries = (values: Record<string, unknown> = {}) =>
		insertRow(dataSource, 'business_document_series', {
			documentType: 'customer_invoice',
			name: 'Invoices',
			pattern: 'INV-{YYYY}-{#####}',
			sequenceKeyBase: 'BD_CUSTOMER_INVOICE',
			...values
		});

	const insertNumber = (seriesId: string, number: string) =>
		insertRow(dataSource, 'business_document_number', {
			seriesId,
			sequenceKey: 'BD_CUSTOMER_INVOICE@INV-2026-',
			value: 1,
			number,
			allocatedAt: '2026-11-29 09:00:00'
		});

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'business-document-numbering-tables-'));
	});

	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = await openSqliteDatabase(dir);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	describe('on SQLite', () => {
		it('creates the two tables with their indexes, the series name unique among live series', async () => {
			await runUp(dataSource, MIGRATION);

			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
			for (const table of BUSINESS_DOCUMENT_NUMBERING_TABLES) {
				const columns = await sqliteColumns(dataSource, table.name);
				expect(columns).toEqual(expect.arrayContaining(table.columns.map((column) => column.name)));
			}
			const seriesIndexes = await sqliteIndexes(dataSource, 'business_document_series');
			expect(Object.keys(seriesIndexes).sort()).toEqual(
				[
					...baseIndexes('business_document_series'),
					'IDX_business_document_series_org_type_position',
					'UQ_business_document_series_org_type_name'
				].sort()
			);
			expect(seriesIndexes['UQ_business_document_series_org_type_name']).toBe(
				'CREATE UNIQUE INDEX "UQ_business_document_series_org_type_name" ON "business_document_series" ("organizationId", "documentType", "name") WHERE "deletedAt" IS NULL'
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_number')).sort()).toEqual(
				[
					...baseIndexes('business_document_number'),
					'UQ_business_document_number_org_series_number',
					'IDX_business_document_number_series_value',
					'IDX_business_document_number_org_state'
				].sort()
			);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_number')).toEqual([
				'organizationId -> organization CASCADE',
				'seriesId -> business_document_series RESTRICT',
				'tenantId -> tenant CASCADE'
			]);
		});

		it('changes nothing when it runs again, and down drops the two tables', async () => {
			await runUp(dataSource, MIGRATION);
			expect(schemaChanges(await runUp(dataSource, MIGRATION))).toEqual([]);

			await runDown(dataSource, MIGRATION);
			expect((await sqliteTables(dataSource)).filter((table) => TABLES.includes(table))).toEqual([]);

			await runUp(dataSource, MIGRATION);
			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
		});

		it('keeps one live series of a name per type in an organization', async () => {
			await runUp(dataSource, MIGRATION);
			const first = await insertSeries();

			expect(await isRefused(insertSeries())).toBe(true);
			expect(await isRefused(insertSeries({ documentType: 'supplier_bill' }))).toBe(false);

			await dataSource.query(
				`UPDATE "business_document_series" SET "deletedAt" = datetime('now') WHERE "id" = ?`,
				[first]
			);
			expect(await isRefused(insertSeries())).toBe(false);
		});

		it('never records one number twice in a series, deleted records included, and keeps a used series', async () => {
			await runUp(dataSource, MIGRATION);
			const invoices = await insertSeries();
			const credits = await insertSeries({ name: 'Credit notes' });
			const first = await insertNumber(invoices, 'INV-2026-00001');

			expect(await isRefused(insertNumber(invoices, 'INV-2026-00001'))).toBe(true);
			expect(await isRefused(insertNumber(credits, 'INV-2026-00001'))).toBe(false);

			await dataSource.query(
				`UPDATE "business_document_number" SET "deletedAt" = datetime('now') WHERE "id" = ?`,
				[first]
			);
			expect(await isRefused(insertNumber(invoices, 'INV-2026-00001'))).toBe(true);

			const deleteUsed = dataSource.query(`DELETE FROM "business_document_series" WHERE "id" = ?`, [invoices]);
			expect(await isRefused(deleteUsed)).toBe(true);
			const unused = await insertSeries({ name: 'Unused' });
			const deleteUnused = dataSource.query(`DELETE FROM "business_document_series" WHERE "id" = ?`, [unused]);
			expect(await isRefused(deleteUnused)).toBe(false);
		});
	});

	describe('on PostgreSQL and MySQL (statements recorded)', () => {
		it('waits for the set lock on PostgreSQL and writes the live name rule as a partial index', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');
			await new CreateBusinessDocumentNumberingTables1791000070110().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created.map((sql) => sql.split(' ')[5])).toEqual(TABLES.map((table) => `"${table}"`));
			expect(created[1]).toContain('"value" bigint NOT NULL');
			expect(created[1]).toContain('"allocatedAt" TIMESTAMP NOT NULL');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_series_org_type_name" ON "business_document_series" ("organizationId", "documentType", "name") WHERE "deletedAt" IS NULL'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_number_org_series_number" ON "business_document_number" ("organizationId", "seriesId", "number")'
			);
			expect(statements).toContain(
				'ALTER TABLE "business_document_number" ADD CONSTRAINT "FK_business_document_number_series" FOREIGN KEY ("seriesId") REFERENCES "business_document_series"("id") ON DELETE RESTRICT ON UPDATE NO ACTION'
			);
		});

		it('keeps the live name rule on MySQL through the generated deleted key of the series table only', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');
			await new CreateBusinessDocumentNumberingTables1791000070110().up(queryRunner);

			expect(statements.filter((sql) => /pg_advisory|GET_LOCK/.test(sql))).toEqual([]);
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created[0]).toContain('`deletedKey` varchar(36) GENERATED ALWAYS AS');
			expect(created[1]).not.toContain('deletedKey');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_business_document_series_org_type_name` ON `business_document_series` (`organizationId`, `documentType`, `name`, `deletedKey`)'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_business_document_number_org_series_number` ON `business_document_number` (`organizationId`, `seriesId`, `number`)'
			);
		});
	});
});
