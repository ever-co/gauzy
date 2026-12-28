/**
 * The append-only rule of the valuation ledger on a real SQLite database: the database refuses to change or
 * delete a layer or a consumption, whatever wrote the statement, while what is left of a layer is updated in place;
 * and a later migration can still rebuild the platform's tables. On PostgreSQL and MySQL, the statements that install
 * the same rule.
 */
// The core barrel boots the whole application graph; the migration calls only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { CreateValuationLayerTables1791000086100 } from './migrations/1791000086100-CreateValuationLayerTables';
import {
	countRows,
	insertRow,
	openSqliteDatabase,
	ORGANIZATION_ID,
	rebuildSqliteTable,
	recordedDown,
	recordedUp,
	recordingRunner,
	runUp,
	softDelete,
	sqliteColumns,
	TENANT_ID,
	VARIANT_ID
} from './testing/migration-harness';

jest.setTimeout(60_000);

const LEDGER = ['stock_valuation_layer', 'stock_layer_consumption'];

describe('the append-only valuation ledger', () => {
	let dataSource: DataSource;
	/** The row of each table of the ledger, and of what is left of the incoming layer. */
	let ids: Record<string, string>;

	const layer = (values: Record<string, unknown>) =>
		insertRow(dataSource, 'stock_valuation_layer', {
			kind: 'MOVEMENT',
			keyHash: 'acme-main',
			variantId: VARIANT_ID,
			unitCost: 5,
			currency: 'EUR',
			keyUnitCostAfter: 5,
			...values
		});
	const contentOf = (table: string) => dataSource.query(`SELECT * FROM "${table}" ORDER BY "id"`);

	/** A receipt of 10 at 5.00 and an issue of 4 that consumed part of it. */
	beforeEach(async () => {
		dataSource = await openSqliteDatabase();
		await runUp(dataSource, [CreateValuationLayerTables1791000086100]);
		const inLayerId = await layer({
			occurredAt: '2026-01-05 10:00:00',
			sequence: 1,
			quantity: 10,
			value: 50,
			keyValueAfter: 50
		});
		const outLayerId = await layer({
			occurredAt: '2026-01-06 10:00:00',
			sequence: 2,
			quantity: -4,
			value: -20,
			keyValueAfter: 30
		});
		const consumption = await insertRow(dataSource, 'stock_layer_consumption', {
			outLayerId,
			inLayerId,
			quantity: 4,
			unitCost: 5,
			value: 20
		});
		const remaining = await insertRow(dataSource, 'stock_layer_remaining', {
			inLayerId,
			keyHash: 'acme-main',
			occurredAt: '2026-01-05 10:00:00',
			sequence: 1,
			remainingQuantity: 6,
			remainingValue: 30
		});
		ids = {
			stock_valuation_layer: inLayerId,
			stock_layer_consumption: consumption,
			stock_layer_remaining: remaining
		};
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	it.each(LEDGER)('refuses to update any column of %s', async (table) => {
		const before = await contentOf(table);
		for (const column of Object.keys(await sqliteColumns(dataSource, table))) {
			const update = dataSource.query(`UPDATE "${table}" SET "${column}" = "${column}" WHERE "id" = ?`, [
				ids[table]
			]);
			await expect(update).rejects.toThrow(`${table} is append-only`);
		}
		expect(await contentOf(table)).toEqual(before);
	});

	it.each(LEDGER)('refuses to delete a row of %s, marking it deleted included', async (table) => {
		const before = await contentOf(table);

		const hardDelete = dataSource.query(`DELETE FROM "${table}" WHERE "id" = ?`, [ids[table]]);
		await expect(hardDelete).rejects.toThrow(`${table} is append-only`);
		await expect(softDelete(dataSource, table, ids[table])).rejects.toThrow(`${table} is append-only`);

		expect(await contentOf(table)).toEqual(before);
	});

	it('refuses a delete of a row without a tenant or an organization too', async () => {
		const id = await layer({
			tenantId: null,
			organizationId: null,
			occurredAt: '2026-01-07 10:00:00',
			sequence: 3,
			quantity: 1,
			value: 5,
			keyValueAfter: 35
		});

		const hardDelete = dataSource.query(`DELETE FROM "stock_valuation_layer" WHERE "id" = ?`, [id]);

		await expect(hardDelete).rejects.toThrow('stock_valuation_layer is append-only');
	});

	it('takes a new layer after the others, and updates what is left of the first one', async () => {
		await layer({
			kind: 'CORRECTION',
			correctsLayerId: ids['stock_valuation_layer'],
			occurredAt: '2026-01-06 10:00:00',
			sequence: 3,
			quantity: 0,
			value: 2,
			keyValueAfter: 32
		});
		await dataSource.query(
			`UPDATE "stock_layer_remaining" SET "remainingQuantity" = 0, "remainingValue" = 0, "version" = "version" + 1 WHERE "id" = ?`,
			[ids['stock_layer_remaining']]
		);

		expect(await countRows(dataSource, 'stock_valuation_layer')).toBe(3);
		expect(
			await dataSource.query(
				`SELECT "remainingQuantity", "remainingValue", "version" FROM "stock_layer_remaining"`
			)
		).toEqual([{ remainingQuantity: 0, remainingValue: 0, version: 2 }]);
	});

	it.each([
		['tenant', TENANT_ID],
		['organization', ORGANIZATION_ID]
	])('keeps its %s from being removed on SQLite, as the stock movements do', async (owner, id) => {
		const removal = dataSource.query(`DELETE FROM "${owner}" WHERE "id" = ?`, [id]);

		await expect(removal).rejects.toThrow(/is append-only/);
		for (const table of Object.keys(ids)) {
			expect(await countRows(dataSource, table)).toBeGreaterThan(0);
		}
	});

	it.each(['tenant', 'organization'])('lets a later migration rebuild the %s table on SQLite', async (owner) => {
		const before = await contentOf(owner);

		await rebuildSqliteTable(dataSource, owner);

		expect(await contentOf(owner)).toEqual(before);
		for (const table of LEDGER) {
			const hardDelete = dataSource.query(`DELETE FROM "${table}" WHERE "id" = ?`, [ids[table]]);
			await expect(hardDelete).rejects.toThrow(`${table} is append-only`);
			await expect(softDelete(dataSource, table, ids[table])).rejects.toThrow(`${table} is append-only`);
		}
	});

	it('installs one trigger per table on PostgreSQL, over a function that lets an owner be removed', async () => {
		const statements = await recordedUp('postgres', CreateValuationLayerTables1791000086100);
		const functions = statements.filter((sql) => sql.startsWith('CREATE OR REPLACE FUNCTION'));
		const triggers = statements.filter((sql) => sql.startsWith('CREATE TRIGGER'));

		expect(functions).toHaveLength(1);
		expect(functions[0]).toContain(`RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;`);
		expect(functions[0]).toContain(
			`IF (OLD."tenantId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "tenant" WHERE "id" = OLD."tenantId")) OR (OLD."organizationId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "organization" WHERE "id" = OLD."organizationId")) THEN`
		);
		expect(triggers).toEqual(
			LEDGER.map(
				(table) =>
					`CREATE TRIGGER "TRG_${table}_append_only" BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE PROCEDURE "stock_valuation_append_only"()`
			)
		);
		expect(statements.indexOf(functions[0])).toBeLessThan(statements.indexOf(triggers[0]));

		const down = await recordedDown('postgres', CreateValuationLayerTables1791000086100);
		expect(down[down.length - 1]).toBe('DROP FUNCTION IF EXISTS "stock_valuation_append_only"()');
	});

	it('installs an update and a delete trigger per table on MySQL', async () => {
		const statements = await recordedUp('mysql', CreateValuationLayerTables1791000086100);
		const triggers = statements.filter((sql) => sql.startsWith('CREATE TRIGGER'));

		expect(triggers).toEqual(
			LEDGER.flatMap((table) => [
				`CREATE TRIGGER \`TRG_${table}_no_update\` BEFORE UPDATE ON \`${table}\` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${table} is append-only'`,
				`CREATE TRIGGER \`TRG_${table}_no_delete\` BEFORE DELETE ON \`${table}\` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${table} is append-only'`
			])
		);
	});

	it('looks for the triggers and creates them under one lock on MySQL, where two processes may start together', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new CreateValuationLayerTables1791000086100().up(queryRunner);

		const locked = statements.findIndex((sql) => sql.includes('GET_LOCK'));
		const released = statements.findIndex((sql) => sql.includes('RELEASE_LOCK'));
		const trigger = statements.flatMap((sql, index) => (/TRIGGER/.test(sql) ? [index] : []));
		expect(trigger).toHaveLength(8);
		expect(locked).toBeGreaterThan(-1);
		expect(locked).toBeLessThan(Math.min(...trigger));
		expect(released).toBeGreaterThan(Math.max(...trigger));
	});
});
