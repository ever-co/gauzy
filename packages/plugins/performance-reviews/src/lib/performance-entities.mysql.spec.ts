/**
 * The entities of the plugin on a MySQL installation, against the indexes their migrations create there. A
 * development database takes its schema from the entities (`DB_SYNCHRONIZE`), so an entity that declares a unique rule
 * without the generated key column would have synchronization drop that column.
 *
 * No MySQL server runs here: the data source builds the metadata synchronization compares, and never connects.
 */
const previousType = process.env['DB_TYPE'];
process.env['DB_TYPE'] = 'mysql';

jest.mock('@gauzy/core', () => jest.requireActual('./testing/performance-core-stand-in').entityCore());

import 'reflect-metadata';
import { DataSource, EntityMetadata } from 'typeorm';
import {
	EmployeeLevel,
	Goal,
	GoalKPI,
	KeyResult,
	Organization,
	OrganizationPosition,
	Skill,
	Tenant
} from '@gauzy/core';
import { GOAL_PERFORMANCE_TABLES } from './database/migrations/1791000027110-CreateGoalPerformanceTables';
import { PERFORMANCE_SETUP_TABLES } from './database/migrations/1791000027100-CreatePerformanceSetupTables';
import { createTableStatement, tableIndexes } from './database/performance-reviews-tables';
import { PERFORMANCE_REVIEWS_ENTITIES } from './performance-reviews.entities';

const CORE_ENTITIES = [Tenant, Organization, Skill, OrganizationPosition, EmployeeLevel, Goal, KeyResult, GoalKPI];
const TABLES = [...PERFORMANCE_SETUP_TABLES, ...GOAL_PERFORMANCE_TABLES];

/** The indexes every table of the platform has, which the real base entity declares and its stand-in here does not. */
const BASE_INDEX = /_(tenant|organization|is_active|is_archived)$/;

describe('the entities of performance reviews on MySQL', () => {
	let metadataOf: (table: string) => EntityMetadata;

	beforeAll(async () => {
		const entities = [...CORE_ENTITIES, ...PERFORMANCE_REVIEWS_ENTITIES];
		const dataSource = new DataSource({ type: 'mysql', database: 'gauzy', entities });
		await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
		metadataOf = (table) => dataSource.getMetadata(table);
	});

	afterAll(() => {
		if (previousType === undefined) {
			delete process.env['DB_TYPE'];
		} else {
			process.env['DB_TYPE'] = previousType;
		}
	});

	it.each(TABLES.map((table) => [table.name, table] as const))(
		'%s declares the indexes of its migration, the generated key among their columns',
		(name, table) => {
			const declared = metadataOf(name)
				.indices.filter((index) => index.synchronize)
				.map((index) => ({
					name: index.name,
					columns: index.columns.map((column) => column.databaseName),
					unique: index.isUnique
				}));
			const migrated = tableIndexes('mysql', table)
				.filter((index) => !BASE_INDEX.test(index.name))
				.map((index) => ({ name: index.name, columns: [...index.columns], unique: index.unique === true }));

			const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);
			expect(declared.sort(byName)).toEqual(migrated.sort(byName));
		}
	);

	it('declares the generated keys as the migrations write them, never read or written, on the tables with a rule', () => {
		for (const table of TABLES) {
			const keys = metadataOf(table.name).columns.filter((column) => column.asExpression);
			const expected = [
				...(table.liveUniques ? ['deletedKey'] : []),
				...(table.liveDefault ? ['isDefaultKey'] : [])
			];
			expect({ table: table.name, keys: keys.map((key) => key.databaseName) }).toEqual({
				table: table.name,
				keys: expected
			});
			for (const key of keys) {
				const length = key.length ? `(${key.length})` : '';
				const definition = `\`${key.databaseName}\` ${key.type}${length} GENERATED ALWAYS AS (${key.asExpression}) ${key.generatedType}`;
				expect(createTableStatement('mysql', table)).toContain(definition);
				expect([key.isSelect, key.isInsert, key.isUpdate]).toEqual([false, false, false]);
			}
		}
	});
});
