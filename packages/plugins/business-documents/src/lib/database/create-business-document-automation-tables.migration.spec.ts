/**
 * `CreateBusinessDocumentAutomationTables1791000070130`, run on a real SQLite file database after the index tables:
 * recurrences, their runs and bulk items with their indexes, unique rules, foreign keys and defaults; a second run
 * changes nothing; `down` removes the three tables. On PostgreSQL and MySQL, which this machine has no server for,
 * the spec checks the statements the migration sends.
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
	BUSINESS_DOCUMENT_AUTOMATION_TABLES,
	CreateBusinessDocumentAutomationTables1791000070130
} from './migrations/1791000070130-CreateBusinessDocumentAutomationTables';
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
const MIGRATION = [CreateBusinessDocumentAutomationTables1791000070130];
const TABLES = ['business_document_recurrence', 'business_document_recurrence_run', 'business_document_bulk_item'];
const OWNER = '70000000-0000-4000-8000-000000000001';

function baseIndexes(table: string): string[] {
	return [`IDX_${table}_tenant`, `IDX_${table}_organization`, `IDX_${table}_is_active`, `IDX_${table}_is_archived`];
}

describe('CreateBusinessDocumentAutomationTables1791000070130', () => {
	let dir: string;
	let dataSource: DataSource;

	const insertDocument = () =>
		insertRow(dataSource, 'business_document', {
			type: 'customer_invoice',
			sourceId: randomUUID(),
			rootId: NIL_ID,
			documentDate: '2026-11-30'
		});

	const insertRecurrence = (originDocumentId: string) =>
		insertRow(dataSource, 'business_document_recurrence', {
			originDocumentId,
			documentType: 'customer_invoice',
			frequency: 'MONTHLY',
			startOn: '2026-11-30',
			timeZone: 'Europe/Paris',
			ownerUserId: OWNER
		});

	const insertRun = (recurrenceId: string, occurrenceOn: string) =>
		insertRow(dataSource, 'business_document_recurrence_run', { recurrenceId, occurrenceOn, outcome: 'CREATED' });

	const insertBulkItem = (operationId: string, sourceDocumentId: string, position: number) =>
		insertRow(dataSource, 'business_document_bulk_item', { operationId, sourceDocumentId, position });

	const count = async (table: string): Promise<number> => {
		const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${table}"`);
		return Number(row.count);
	};

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'business-document-automation-tables-'));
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
		it('creates the three tables with their indexes and foreign keys, and no weekday or month column', async () => {
			await runUp(dataSource, MIGRATION);

			expect(await sqliteTables(dataSource)).toEqual(expect.arrayContaining(TABLES));
			for (const table of BUSINESS_DOCUMENT_AUTOMATION_TABLES) {
				const columns = await sqliteColumns(dataSource, table.name);
				expect(columns).toEqual(expect.arrayContaining(table.columns.map((column) => column.name)));
			}
			const recurrenceColumns = await sqliteColumns(dataSource, 'business_document_recurrence');
			expect(recurrenceColumns).not.toContain('weekday');
			expect(recurrenceColumns).not.toContain('month');
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_recurrence')).sort()).toEqual(
				[
					...baseIndexes('business_document_recurrence'),
					'IDX_business_document_recurrence_state_next',
					'IDX_business_document_recurrence_org_type',
					'IDX_business_document_recurrence_origin'
				].sort()
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_recurrence_run')).sort()).toEqual(
				[
					...baseIndexes('business_document_recurrence_run'),
					'UQ_business_document_recurrence_run_occurrence'
				].sort()
			);
			expect(Object.keys(await sqliteIndexes(dataSource, 'business_document_bulk_item')).sort()).toEqual(
				[
					...baseIndexes('business_document_bulk_item'),
					'UQ_business_document_bulk_item_operation_source',
					'IDX_business_document_bulk_item_operation_status'
				].sort()
			);
			const tenantAndOrganization = ['organizationId -> organization CASCADE', 'tenantId -> tenant CASCADE'];
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_recurrence')).toEqual(
				['originDocumentId -> business_document RESTRICT', ...tenantAndOrganization].sort()
			);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_recurrence_run')).toEqual(
				['recurrenceId -> business_document_recurrence CASCADE', ...tenantAndOrganization].sort()
			);
			expect(await sqliteForeignKeyRules(dataSource, 'business_document_bulk_item')).toEqual(
				tenantAndOrganization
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

		it('gives a new recurrence its defaults: an interval of one, latest only on catch-up, drafts, active', async () => {
			await runUp(dataSource, MIGRATION);
			const recurrence = await insertRecurrence(await insertDocument());

			const [row] = await dataSource.query(
				`SELECT "interval", "holidayPolicy", "catchUp", "occurrenceCount", "mode", "state", "failureCount" FROM "business_document_recurrence" WHERE "id" = ?`,
				[recurrence]
			);
			expect(row).toEqual({
				interval: 1,
				holidayPolicy: 'NONE',
				catchUp: 'LATEST',
				occurrenceCount: 0,
				mode: 'DRAFT',
				state: 'ACTIVE',
				failureCount: 0
			});
		});

		it('claims each occurrence of a recurrence once; runs go with their recurrence', async () => {
			await runUp(dataSource, MIGRATION);
			const invoice = await insertDocument();
			const recurrence = await insertRecurrence(invoice);
			await insertRun(recurrence, '2026-12-31');

			expect(await isRefused(insertRun(recurrence, '2026-12-31'))).toBe(true);
			expect(await isRefused(insertRun(recurrence, '2027-01-31'))).toBe(false);

			const deleteOrigin = dataSource.query(`DELETE FROM "business_document" WHERE "id" = ?`, [invoice]);
			expect(await isRefused(deleteOrigin)).toBe(true);

			await dataSource.query(`DELETE FROM "business_document_recurrence" WHERE "id" = ?`, [recurrence]);
			expect(await count('business_document_recurrence_run')).toBe(0);
			const deleteFreedOrigin = dataSource.query(`DELETE FROM "business_document" WHERE "id" = ?`, [invoice]);
			expect(await isRefused(deleteFreedOrigin)).toBe(false);
		});

		it('records one item per source of a bulk run', async () => {
			await runUp(dataSource, MIGRATION);
			const operation = randomUUID();
			const source = randomUUID();
			await insertBulkItem(operation, source, 0);

			expect(await isRefused(insertBulkItem(operation, source, 1))).toBe(true);
			expect(await isRefused(insertBulkItem(operation, randomUUID(), 1))).toBe(false);
			expect(await isRefused(insertBulkItem(randomUUID(), source, 0))).toBe(false);
		});
	});

	describe('on PostgreSQL and MySQL (statements recorded)', () => {
		it('waits for the set lock on PostgreSQL and refuses deleting a document that recurs', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');
			await new CreateBusinessDocumentAutomationTables1791000070130().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created.map((sql) => sql.split(' ')[5])).toEqual(TABLES.map((table) => `"${table}"`));
			expect(created[0]).toContain('"interval" integer NOT NULL DEFAULT 1');
			expect(created[0]).toContain(`"catchUp" character varying(8) NOT NULL DEFAULT 'LATEST'`);
			expect(statements).toContain(
				'ALTER TABLE "business_document_recurrence" ADD CONSTRAINT "FK_business_document_recurrence_origin_document" FOREIGN KEY ("originDocumentId") REFERENCES "business_document"("id") ON DELETE RESTRICT ON UPDATE NO ACTION'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_recurrence_run_occurrence" ON "business_document_recurrence_run" ("recurrenceId", "occurrenceOn")'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_business_document_bulk_item_operation_source" ON "business_document_bulk_item" ("operationId", "sourceDocumentId")'
			);
		});

		it('takes no lock on MySQL and needs no generated key', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');
			await new CreateBusinessDocumentAutomationTables1791000070130().up(queryRunner);

			expect(statements.filter((sql) => /pg_advisory|GET_LOCK/.test(sql))).toEqual([]);
			const created = statements.filter((sql) => sql.startsWith('CREATE TABLE'));
			expect(created[0]).toContain('`interval` int NOT NULL DEFAULT 1');
			expect(created.filter((sql) => sql.includes('deletedKey'))).toEqual([]);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_business_document_recurrence_run_occurrence` ON `business_document_recurrence_run` (`recurrenceId`, `occurrenceOn`)'
			);
		});
	});
});
