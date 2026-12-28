/**
 * The entities of the HR record on a MySQL installation, against the indexes their migration creates there. A
 * development database takes its schema from the entities (`DB_SYNCHRONIZE`), so an entity that declares a unique rule
 * without the generated key column would have synchronization drop that column, and one that declares an index over the
 * whole reporting path would have it fail: the path does not fit an index key.
 *
 * No MySQL server runs here: the data source builds the metadata synchronization compares, and never connects.
 */
const previousType = process.env['DB_TYPE'];
process.env['DB_TYPE'] = 'mysql';

jest.mock('@gauzy/core', () => jest.requireActual('../testing/hr-core-stand-in').hrCoreStandIn());

import 'reflect-metadata';
import { DataSource, EntityMetadata } from 'typeorm';
import { Employee, OrganizationDepartment, OrganizationPosition, Skill } from '@gauzy/core';
import { createTableStatement, tableIndexes } from '../database/hr-lifecycle-tables';
import { HR_RECORD_TABLES } from '../database/migrations/1791000095100-CreateHrRecordTables';
import { HR_LIFECYCLE_ENTITIES } from './index';

const CORE_ENTITIES = [Employee, OrganizationDepartment, OrganizationPosition, Skill];

/** The indexes every table of the platform has, which the real base entity declares and its stand-in here does not. */
const BASE_INDEX = /_(tenant|organization|is_active|is_archived)$/;

describe('the entities of the HR record on MySQL', () => {
	let metadataOf: (table: string) => EntityMetadata;

	beforeAll(async () => {
		const entities = [...CORE_ENTITIES, ...HR_LIFECYCLE_ENTITIES];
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

	it.each(HR_RECORD_TABLES.map((table) => [table.name, table] as const))(
		'%s declares the whole-column indexes of its migration, the generated key among their columns',
		(name, table) => {
			const declared = metadataOf(name)
				.indices.filter((index) => index.synchronize)
				.map((index) => ({
					name: index.name,
					columns: index.columns.map((column) => column.databaseName),
					unique: index.isUnique
				}));
			const migrated = tableIndexes('mysql', table)
				.filter((index) => !BASE_INDEX.test(index.name) && index.mysqlPrefixLength === undefined)
				.map((index) => ({ name: index.name, columns: [...index.columns], unique: index.unique === true }));

			const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);
			expect(declared.sort(byName)).toEqual(migrated.sort(byName));
		}
	);

	it('declares the generated key as the migration writes it, never read or written, on the tables with a rule', () => {
		for (const table of HR_RECORD_TABLES) {
			const key = metadataOf(table.name).columns.find((column) => column.databaseName === 'deletedKey');
			const hasRule = (table.liveUniques ?? []).length > 0;
			expect({ table: table.name, declared: key !== undefined }).toEqual({
				table: table.name,
				declared: hasRule
			});
			if (key) {
				const definition = `\`deletedKey\` varchar(${key.length}) GENERATED ALWAYS AS (${key.asExpression}) ${key.generatedType}`;
				expect(createTableStatement('mysql', table)).toContain(definition);
				expect([key.isSelect, key.isInsert, key.isUpdate]).toEqual([false, false, false]);
			}
		}
	});

	it('leaves to its migration only the index that holds a prefix of its column', () => {
		const left = HR_RECORD_TABLES.flatMap((table) => metadataOf(table.name).indices)
			.filter((index) => !index.synchronize)
			.map((index) => index.name);
		const prefixed = HR_RECORD_TABLES.flatMap((table) => tableIndexes('mysql', table))
			.filter((index) => index.mysqlPrefixLength !== undefined)
			.map((index) => index.name);

		expect(left).toEqual(prefixed);
		expect(prefixed).toEqual(['IDX_employee_hr_profile_path']);
	});
});
