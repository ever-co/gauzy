import { MigrationInterface } from 'typeorm';
import {
	CreateManufacturingStructureTables1791000089100,
	MANUFACTURING_STRUCTURE_TABLES,
	SeedManufacturingFeature1791000089190,
	SeedManufacturingRolePermissions1791000089195
} from './migrations';
import { IManufacturingTable } from './manufacturing-tables';

/** The migrations of the plugin, in run order; one that has shipped is never edited or removed. */
export const MANUFACTURING_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreateManufacturingStructureTables1791000089100,
	SeedManufacturingFeature1791000089190,
	SeedManufacturingRolePermissions1791000089195
];

/** Every table the migrations create, in creation order. */
export const MANUFACTURING_TABLES: readonly IManufacturingTable[] = MANUFACTURING_STRUCTURE_TABLES;
