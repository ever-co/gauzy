/**
 * `CreateBusinessDocumentControlTables1791000070120`, run on a real SQLite file database after the index tables:
 * tolerances, change sets and totals with their indexes, unique rules and foreign keys; a second run changes
 * nothing; `down` removes the three tables. One open change set per document is a plain unique index on `openKey`
 * on every dialect: the spec runs it on SQLite, and on PostgreSQL and MySQL, which this machine has no server for,
 * it checks that the migration sends the same index, with no predicate and no generated key.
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
import { CreateBusinessDocumentIndexTables1791000070100 } from './migrations/1791000070100-CreateBusinessDocumentIndexTables';
import {
	BUSINESS_DOCUMENT_CONTROL_TABLES,
	CreateBusinessDocumentControlTables1791000070120
} from './migrations/1791000070120-CreateBusinessDocumentControlTables';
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

const INDEX_TABLES = [CreateBusinessDocumentIndexTables1791000070100];
const MIGRATION = [CreateBusinessDocumentControlTables1791000070120];
const TABLES = ['business_document_tolerance', 'business_document_change_set', 'business_document_totals'];
const OPEN_RULE = 'UQ_business_document_change_set_open';
const REQUESTED_BY = '6e000000-0000-4000-8000-000000000001';

function baseIndexes(table: string): string[] {
	return [`IDX_${table}_tenant`, `IDX_${table}_organization`, `IDX_${table}_is_active`, `IDX_${table}_is_archived`];
}

describe('CreateBusinessDocumentControlTables1791000070120', () => {
	let dir: string;
	let dataSource: DataSource;

	const insertDocument = () =>
		insertRow(dataSource, 'business_document', {
			type: 'purchase_order',
			sourceId: randomUUID(),
			rootId: NIL_ID,
			documentDate: '2026-11-29'
		});

	const insertChangeSet = (documentId: string, values: Record<string, unknown> = {}) =>
		insertRow(dataSource, 'business_document_change_set', {
			documentId,
			fromVersion: 1,
			state: 'SUBMITTED',
			openKey: documentId,
			reason: 'Supplier offer',
			changes: '{"fields":{}}',
			requestedByUserId: REQUESTED_BY,
			...values
		});

	const insertTolerance = (values: Record<string, unknown> = {}) =>
		insertRow(dataSource, 'business_document_tolerance', {
			rollUp: 'DELIVERED',
			subjectType: 'ORGANIZATION',
			subjectKey: NIL_ID,
			overPercent: 5,
			...values
		});

	const insertTotals = (documentId: string, version: number) =>
		insertRow(dataSource, 'business_document_totals', {
			documentId,
			version,
			currency: 'EUR',
			stages: '[]',
			netAmount: 100,
			discountAmount: 0,
			taxAmount: 20,
			chargesAmount: 0,
			roundingAdjustment: 0,
			grandTotal: 120,
			advanceAmount: 0,
			amountDue: 120
		});

	const count = async (table: string): Promise<number> => {
		const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${table}"`);
		return Number(row.count);
	};

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'business-document-control-tables-'));
	});

	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = await openSqliteDatabase(dir);
		await runUp(dataSource, INDEX_TABLES);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	describe('on SQLite', () => {
		it('creates the three tables with their indexes and foreign keys', async () => {
			await runUp(dataSource, MIGRATION);

			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
			for (const table of BUSINESS_DOCUMENT_CONTROL_TABLES) {
				const columns = await sqliteColumns(dataSource, table.name);
				expect(columns).toEqual(expect.arrayContaining(table.columns.map((column) => column.name)));
			}
			const toleranceIndexes = await sqliteIndexes(dataSource, 'business_document_tolerance');
			expect(Object.keys(toleranceIndexes).sort()).toEqual(
				[...baseIndexes('business_document_tolerance'), 'UQ_business_document_tolerance_subject'].sort()
			);
			expect(toleranceIndexes['UQ_business_document_tolerance_subject']).toContain('WHERE "deletedAt" IS NULL');
			const changeSetIndexes = await sqliteIndexes(dataSource, 'business_document_change_set');
			expect(Object.keys(changeSetIndexes).sort()).toEqual(
				[
					...baseIndexes('business_document_change_set'),
					OPEN_RULE,
					'IDX_business_document_change_set_document',
					'IDX_business_document_change_set_org_state'
				].sort()
			);
			expect(changeSetIndexes[OPEN_RULE]).toBe(
				'CREATE UNIQUE INDEX "UQ_business_document_change_set_open" ON "business_document_change_set" ("openKey")'
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_totals')).sort()).toEqual(
				[...baseIndexes('business_document_totals'), 'UQ_business_document_totals_document_version'].sort()
			);
			const tenantAndOrganization = ['organizationId -> organization CASCADE', 'tenantId -> tenant CASCADE'];
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_change_set')).toEqual(
				['documentId -> business_document CASCADE', ...tenantAndOrganization].sort()
			);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_totals')).toEqual(
				['documentId -> business_document CASCADE', ...tenantAndOrganization].sort()
			);
		});

		it('changes nothing when it runs again, and down drops the three tables only', async () => {
			await runUp(dataSource, MIGRATION);
			expect(schemaChanges(await runUp(dataSource, MIGRATION))).toEqual([]);

			await runDown(dataSource, MIGRATION);
			const left = await sqliteTables(dataSource);
			expect(left.filter((table) => TABLES.includes(table))).toEqual([]);
			expect(left).toContain('business_document');

			await runUp(dataSource, MIGRATION);
			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
		});

		it('keeps one open change set per document, and any number of closed ones', async () => {
			await runUp(dataSource, MIGRATION);
			const order = await insertDocument();
			const other = await insertDocument();
			const open = await insertChangeSet(order);

			expect(await isRefused(insertChangeSet(order, { state: 'DRAFT' }))).toBe(true);
			expect(await isRefused(insertChangeSet(other))).toBe(false);

			await dataSource.query(
				`UPDATE "business_document_change_set" SET "state" = 'APPLIED', "openKey" = NULL WHERE "id" = ?`,
				[open]
			);
			expect(await isRefused(insertChangeSet(order))).toBe(false);
			const closed = { state: 'WITHDRAWN', openKey: null };
			expect(await isRefused(insertChangeSet(order, closed))).toBe(false);
			expect(await isRefused(insertChangeSet(order, closed))).toBe(false);
		});

		it('keeps one live tolerance per roll-up and subject, the organization included', async () => {
			await runUp(dataSource, MIGRATION);
			const first = await insertTolerance();

			expect(await isRefused(insertTolerance())).toBe(true);
			expect(await isRefused(insertTolerance({ rollUp: 'BILLED' }))).toBe(false);
			const item = '6f000000-0000-4000-8000-000000000001';
			await insertTolerance({ subjectType: 'ITEM', subjectId: item, subjectKey: item });
			const sameItem = { subjectType: 'ITEM', subjectId: item, subjectKey: item };
			expect(await isRefused(insertTolerance(sameItem))).toBe(true);

			await dataSource.query(
				`UPDATE "business_document_tolerance" SET "deletedAt" = datetime('now') WHERE "id" = ?`,
				[first]
			);
			expect(await isRefused(insertTolerance())).toBe(false);
		});

		it('keeps one totals snapshot per version; totals and change sets go with their document', async () => {
			await runUp(dataSource, MIGRATION);
			const order = await insertDocument();
			await insertTotals(order, 1);

			expect(await isRefused(insertTotals(order, 1))).toBe(true);
			expect(await isRefused(insertTotals(order, 2))).toBe(false);
			await insertChangeSet(order);

			await dataSource.query(`DELETE FROM "business_document" WHERE "id" = ?`, [order]);
			expect(await count('business_document_totals')).toBe(0);
			expect(await count('business_document_change_set')).toBe(0);
		});
	});

	describe('on PostgreSQL and MySQL (statements recorded)', () => {
		it('keeps one open change set per document on PostgreSQL with the same plain unique index', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');
			await new CreateBusinessDocumentControlTables1791000070120().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created.map((sql) => sql.split(' ')[5])).toEqual(TABLES.map((table) => `"${table}"`));
			expect(created[1]).toContain('"openKey" uuid,');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_change_set_open" ON "business_document_change_set" ("openKey")'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_tolerance_subject" ON "business_document_tolerance" ("organizationId", "rollUp", "subjectType", "subjectKey") WHERE "deletedAt" IS NULL'
			);
			expect(statements).toContain(
				'ALTER TABLE "business_document_change_set" ADD CONSTRAINT "FK_business_document_change_set_document" FOREIGN KEY ("documentId") REFERENCES "business_document"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
			);
		});

		it('keeps one open change set per document on MySQL with the same index, and no generated key for it', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');
			await new CreateBusinessDocumentControlTables1791000070120().up(queryRunner);

			expect(statements.filter((sql) => /pg_advisory|GET_LOCK/.test(sql))).toEqual([]);
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created[0]).toContain('`deletedKey` varchar(36) GENERATED ALWAYS AS');
			expect(created[1]).toContain('`openKey` varchar(36) NULL');
			expect(created[1]).not.toContain('deletedKey');
			expect(created[2]).not.toContain('deletedKey');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_business_document_change_set_open` ON `business_document_change_set` (`openKey`)'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_business_document_tolerance_subject` ON `business_document_tolerance` (`organizationId`, `rollUp`, `subjectType`, `subjectKey`, `deletedKey`)'
			);
		});
	});
});
