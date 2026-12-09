/**
 * `CreateBusinessDocumentIndexTables1791000070100`, run on a real SQLite file database: the document, line, roll-up
 * and link tables with their indexes, unique rules and foreign keys; a second run changes nothing; `down` removes
 * the four tables. On PostgreSQL and MySQL, which this machine has no server for, the spec checks the statements
 * the migration sends.
 */
// The core barrel boots the whole application graph; the migration calls only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { NIL_ID } from '../entities/nil-id';
import {
	BUSINESS_DOCUMENT_INDEX_TABLES,
	CreateBusinessDocumentIndexTables1791000070100
} from './migrations/1791000070100-CreateBusinessDocumentIndexTables';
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

const MIGRATION = [CreateBusinessDocumentIndexTables1791000070100];
const TABLES = [
	'business_document',
	'business_document_line',
	'business_document_line_rollup',
	'business_document_link'
];
const BASE_COLUMNS = [
	'deletedAt',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId',
	'id',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId'
];

function baseIndexes(table: string): string[] {
	return [`IDX_${table}_tenant`, `IDX_${table}_organization`, `IDX_${table}_is_active`, `IDX_${table}_is_archived`];
}

describe('CreateBusinessDocumentIndexTables1791000070100', () => {
	let dir: string;
	let dataSource: DataSource;

	const insertDocument = (values: Record<string, unknown> = {}) =>
		insertRow(dataSource, 'business_document', {
			type: 'sales_order',
			sourceId: randomUUID(),
			rootId: NIL_ID,
			documentDate: '2026-11-29',
			...values
		});

	const count = async (table: string): Promise<number> => {
		const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${table}"`);
		return Number(row.count);
	};

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'business-document-index-tables-'));
	});

	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = await openSqliteDatabase(dir);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	describe('on SQLite', () => {
		it('creates the four tables with the base entity columns and their own', async () => {
			await runUp(dataSource, MIGRATION);

			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
			for (const table of BUSINESS_DOCUMENT_INDEX_TABLES) {
				const own = table.columns.map((column) => column.name);
				expect({ table: table.name, columns: await sqliteColumns(dataSource, table.name) }).toEqual({
					table: table.name,
					columns: [...BASE_COLUMNS, ...own]
				});
			}
		});

		it('creates the indexes and unique rules, the number rule among live numbered documents only', async () => {
			await runUp(dataSource, MIGRATION);

			const documentIndexes = await sqliteIndexes(dataSource, 'business_document');
			expect(Object.keys(documentIndexes).sort()).toEqual(
				[
					...baseIndexes('business_document'),
					'UQ_business_document_tenant_type_source',
					'IDX_business_document_org_type_state_date',
					'IDX_business_document_org_party_date',
					'IDX_business_document_root',
					'UQ_business_document_org_type_number'
				].sort()
			);
			expect(documentIndexes['UQ_business_document_org_type_number']).toBe(
				'CREATE UNIQUE INDEX "UQ_business_document_org_type_number" ON "business_document" ("organizationId", "type", "number") WHERE "deletedAt" IS NULL AND "number" IS NOT NULL'
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_line')).sort()).toEqual(
				[
					...baseIndexes('business_document_line'),
					'UQ_business_document_line_document_source_line',
					'IDX_business_document_line_org_item'
				].sort()
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_line_rollup')).sort()).toEqual(
				[
					...baseIndexes('business_document_line_rollup'),
					'UQ_business_document_line_rollup_line_roll_up'
				].sort()
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_link')).sort()).toEqual(
				[
					...baseIndexes('business_document_link'),
					'UQ_business_document_link_source_target_kind',
					'IDX_business_document_link_target',
					'IDX_business_document_link_source_line_state'
				].sort()
			);
		});

		it('declares the foreign keys with their delete rules', async () => {
			await runUp(dataSource, MIGRATION);

			const tenantAndOrganization = ['organizationId -> organization CASCADE', 'tenantId -> tenant CASCADE'];
			expect(await sqliteForeignKeyRules(dataSource, 'business_document')).toEqual(tenantAndOrganization);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_line')).toEqual(
				['documentId -> business_document CASCADE', ...tenantAndOrganization].sort()
			);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_line_rollup')).toEqual(
				['lineId -> business_document_line CASCADE', ...tenantAndOrganization].sort()
			);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_link')).toEqual(
				[
					'sourceDocumentId -> business_document RESTRICT',
					'targetDocumentId -> business_document CASCADE',
					...tenantAndOrganization
				].sort()
			);
		});

		it('changes nothing when it runs again', async () => {
			await runUp(dataSource, MIGRATION);
			const second = await runUp(dataSource, MIGRATION);

			expect(schemaChanges(second)).toEqual([]);
			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
		});

		it('drops the four tables on down, and creates them again on the next up', async () => {
			await runUp(dataSource, MIGRATION);
			await runDown(dataSource, MIGRATION);

			const left = await sqliteTables(dataSource);
			expect(left.filter((table) => TABLES.includes(table))).toEqual([]);

			await runUp(dataSource, MIGRATION);
			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
		});

		it('keeps one entry per owner document, and one live number per type in an organization', async () => {
			await runUp(dataSource, MIGRATION);
			const sourceId = '5b000000-0000-4000-8000-000000000001';
			await insertDocument({ sourceId });
			expect(await isRefused(insertDocument({ sourceId }))).toBe(true);
			expect(await isRefused(insertDocument({ sourceId, type: 'purchase_order' }))).toBe(false);

			const first = await insertDocument({ number: 'SO-00042' });
			expect(await isRefused(insertDocument({ number: 'SO-00042' }))).toBe(true);
			expect(await isRefused(insertDocument({ number: 'SO-00042', type: 'customer_invoice' }))).toBe(false);

			await dataSource.query(`UPDATE "business_document" SET "deletedAt" = datetime('now') WHERE "id" = ?`, [
				first
			]);
			expect(await isRefused(insertDocument({ number: 'SO-00042' }))).toBe(false);

			expect(await isRefused(insertDocument({ number: null }))).toBe(false);
			expect(await isRefused(insertDocument({ number: null }))).toBe(false);
		});

		it('keeps one line per owner line, one roll-up per kind, and one link per pair of lines and kind', async () => {
			await runUp(dataSource, MIGRATION);
			const order = await insertDocument();
			const delivery = await insertDocument({ type: 'delivery' });
			const sourceLineId = '5c000000-0000-4000-8000-000000000001';

			const line = await insertRow(dataSource, 'business_document_line', {
				documentId: order,
				sourceLineId,
				lineNo: 1
			});
			const duplicateLine = { documentId: order, sourceLineId, lineNo: 2 };
			expect(await isRefused(insertRow(dataSource, 'business_document_line', duplicateLine))).toBe(true);

			await insertRow(dataSource, 'business_document_line_rollup', { lineId: line, rollUp: 'DELIVERED' });
			const duplicateRollup = { lineId: line, rollUp: 'DELIVERED' };
			expect(await isRefused(insertRow(dataSource, 'business_document_line_rollup', duplicateRollup))).toBe(true);
			const billed = { lineId: line, rollUp: 'BILLED' };
			expect(await isRefused(insertRow(dataSource, 'business_document_line_rollup', billed))).toBe(false);

			const headerLink = {
				kind: 'FULFILS',
				sourceDocumentId: order,
				targetDocumentId: delivery,
				sourceLineKey: NIL_ID,
				targetLineKey: NIL_ID
			};
			await insertRow(dataSource, 'business_document_link', headerLink);
			expect(await isRefused(insertRow(dataSource, 'business_document_link', headerLink))).toBe(true);
			const copies = { ...headerLink, kind: 'COPIES' };
			expect(await isRefused(insertRow(dataSource, 'business_document_link', copies))).toBe(false);
		});

		it('refuses deleting a document a link starts from; lines, roll-ups and links go with their document', async () => {
			await runUp(dataSource, MIGRATION);
			const order = await insertDocument();
			const delivery = await insertDocument({ type: 'delivery' });
			const line = await insertRow(dataSource, 'business_document_line', {
				documentId: order,
				sourceLineId: '5c000000-0000-4000-8000-000000000002',
				lineNo: 1
			});
			await insertRow(dataSource, 'business_document_line_rollup', { lineId: line, rollUp: 'DELIVERED' });
			await insertRow(dataSource, 'business_document_link', {
				kind: 'FULFILS',
				sourceDocumentId: order,
				targetDocumentId: delivery,
				sourceLineKey: NIL_ID,
				targetLineKey: NIL_ID
			});

			const deleteOrder = dataSource.query(`DELETE FROM "business_document" WHERE "id" = ?`, [order]);
			expect(await isRefused(deleteOrder)).toBe(true);

			await dataSource.query(`DELETE FROM "business_document" WHERE "id" = ?`, [delivery]);
			expect(await count('business_document_link')).toBe(0);

			await dataSource.query(`DELETE FROM "business_document" WHERE "id" = ?`, [order]);
			expect(await count('business_document_line')).toBe(0);
			expect(await count('business_document_line_rollup')).toBe(0);
		});
	});

	describe('on PostgreSQL and MySQL (statements recorded)', () => {
		it('waits for the set lock on PostgreSQL, then creates the tables in order with the partial number rule', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');
			await new CreateBusinessDocumentIndexTables1791000070100().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created.map((sql) => sql.split(' ')[5])).toEqual(TABLES.map((table) => `"${table}"`));
			expect(created[0]).toContain('"sourceId" uuid NOT NULL');
			expect(created[0]).toContain(`"state" character varying(12) NOT NULL DEFAULT 'DRAFT'`);
			expect(created[0]).toContain('"rate" numeric(20,10)');
			expect(created[0]).toContain('CONSTRAINT "PK_business_document_id" PRIMARY KEY ("id")');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_org_type_number" ON "business_document" ("organizationId", "type", "number") WHERE "deletedAt" IS NULL AND "number" IS NOT NULL'
			);
			expect(statements).toContain(
				'ALTER TABLE "business_document_link" ADD CONSTRAINT "FK_business_document_link_source_document" FOREIGN KEY ("sourceDocumentId") REFERENCES "business_document"("id") ON DELETE RESTRICT ON UPDATE NO ACTION'
			);
			expect(statements).toContain(
				'ALTER TABLE "business_document_link" ADD CONSTRAINT "FK_business_document_link_target_document" FOREIGN KEY ("targetDocumentId") REFERENCES "business_document"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
			);
			expect(statements).toContain(
				'ALTER TABLE "business_document" ADD CONSTRAINT "FK_business_document_organization" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
			);
		});

		it('takes no lock on MySQL and keeps the live number rule through the generated deleted key', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');
			await new CreateBusinessDocumentIndexTables1791000070100().up(queryRunner);

			expect(statements.filter((sql) => /pg_advisory|GET_LOCK/.test(sql))).toEqual([]);
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			const deletedKey =
				"`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";
			expect(created[0]).toContain(deletedKey);
			expect(created[0]).toContain('`isOnHold` tinyint NOT NULL DEFAULT 0');
			expect(created[0]).toContain('`title` varchar(255) NULL');
			expect(created[0]).toContain('ENGINE=InnoDB');
			expect(created.slice(1).filter((sql) => sql.includes('deletedKey'))).toEqual([]);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_business_document_org_type_number` ON `business_document` (`organizationId`, `type`, `number`, `deletedKey`)'
			);
			expect(statements).toContain(
				'ALTER TABLE `business_document_link` ADD CONSTRAINT `FK_business_document_link_source_document` FOREIGN KEY (`sourceDocumentId`) REFERENCES `business_document`(`id`) ON DELETE RESTRICT ON UPDATE NO ACTION'
			);
		});

		it('drops the tables that name the others first', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');
			await new CreateBusinessDocumentIndexTables1791000070100().down(queryRunner);

			const dropped = statements.filter((sql) => sql.startsWith('DROP TABLE'));
			expect(dropped).toEqual([...TABLES].reverse().map((table) => `DROP TABLE IF EXISTS "${table}"`));
		});
	});
});
