/**
 * Which valuation tables schema synchronization builds on MySQL. A table with a generated key column is left to its
 * migration there, and a synchronized table must not refer to one that is left out: synchronization creates each
 * foreign key it finds, and MySQL refuses one to a table that does not exist, which stops the API at boot.
 */
jest.mock('@gauzy/config', () => ({ ...jest.requireActual('@gauzy/config'), isMySQL: () => true }));
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').coreStandIn());

import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { VALUATION_LAYER_TABLES } from './database/migrations/1791000086100-CreateValuationLayerTables';
import { LANDED_COST_TABLES } from './database/migrations/1791000086110-CreateLandedCostTables';
import { STOCK_CLOSING_TABLES } from './database/migrations/1791000086120-CreateStockClosingTables';
import { STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES } from './database/migrations/1791000086130-CreateStockIntegrityAndCountPlanTables';
import { IValuationTable } from './database/valuation-tables';
import { INVENTORY_VALUATION_ENTITIES } from './inventory-valuation.entities';

const TABLES: IValuationTable[] = [
	...VALUATION_LAYER_TABLES,
	...LANDED_COST_TABLES,
	...STOCK_CLOSING_TABLES,
	...STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES
];

describe('the valuation tables under schema synchronization on MySQL', () => {
	const entities: readonly unknown[] = INVENTORY_VALUATION_ENTITIES;
	const declared = getMetadataArgsStorage().tables.filter((table) => entities.includes(table.target));
	const leftOut = declared.filter((table) => table.synchronize === false).map((table) => String(table.name));

	it('leave each table with a generated key column to its migration', () => {
		const generated = TABLES.filter((table) => table.partialUniques?.length).map((table) => table.name);

		expect(declared).toHaveLength(TABLES.length);
		expect(generated.length).toBeGreaterThan(0);
		expect(leftOut).toEqual(expect.arrayContaining(generated));
	});

	it('synchronize no table that refers to one left out', () => {
		const dangling = TABLES.filter((table) => !leftOut.includes(table.name)).flatMap((table) =>
			(table.foreignKeys ?? [])
				.filter((key) => leftOut.includes(key.references))
				.map((key) => `${table.name}.${key.column} -> ${key.references}`)
		);

		expect(dangling).toEqual([]);
	});
});
