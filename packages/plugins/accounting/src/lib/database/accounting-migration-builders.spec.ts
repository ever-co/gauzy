/**
 * The table builders on a table made up for the spec: created on a real SQLite database, and spelled for PostgreSQL
 * and MySQL through a runner that records each statement.
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/core-stand-in').CORE_MIGRATION_HELPERS);

import { DataSource, QueryRunner } from 'typeorm';
import { AccountingDatabase } from '../testing/accounting-database';
import {
	BOOLEAN,
	createTablesIfMissing,
	dropTables,
	FALSE_DEFAULT,
	IAccountingTable,
	INTEGER,
	LIVE_PRIMARY_ROWS,
	LIVE_ROWS,
	LONG_JSON,
	numberDefault,
	textDefault,
	TREE_PATH,
	UUID,
	varchar
} from './accounting-migration-builders';

const SHELF_TABLE: IAccountingTable = {
	name: 'shelf',
	columns: [
		{ name: 'name', type: varchar(40) },
		{ name: 'state', type: varchar(8), default: textDefault('OPEN') },
		{ name: 'position', type: INTEGER, default: numberDefault(1) },
		{ name: 'isPrimary', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'note', type: varchar(80), nullable: true }
	],
	indexes: [{ name: 'IDX_shelf_organization_position', columns: ['organizationId', 'position'] }],
	partialUniques: [
		{ name: 'UQ_shelf_organization_name', columns: ['organizationId', 'name'], among: LIVE_ROWS },
		{ name: 'UQ_shelf_organization_state', columns: ['organizationId', 'state', 'position'], among: LIVE_ROWS },
		{ name: 'UQ_shelf_organization_primary', columns: ['organizationId'], among: LIVE_PRIMARY_ROWS }
	]
};

const BOX_TABLE: IAccountingTable = {
	name: 'box',
	columns: [
		{ name: 'path', type: TREE_PATH },
		{ name: 'content', type: LONG_JSON },
		{ name: 'shelfId', type: UUID }
	],
	foreignKeys: [{ name: 'FK_box_shelf', column: 'shelfId', references: 'shelf', onDelete: 'RESTRICT' }]
};

const TABLES = [SHELF_TABLE, BOX_TABLE];

/** A PostgreSQL or MySQL runner that records each statement and answers every probe "not there yet". */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

/** The statements that change the schema, in order. */
async function ddlOn(type: 'postgres' | 'mysql', build: (queryRunner: QueryRunner) => Promise<void>) {
	const { queryRunner, statements } = recordingRunner(type);
	await build(queryRunner);
	return statements.filter((sql) => /^(CREATE|ALTER|DROP)/.test(sql));
}

describe('the accounting table builders', () => {
	describe('on SQLite', () => {
		let database: AccountingDatabase;
		let queryRunner: QueryRunner;

		beforeEach(async () => {
			database = await AccountingDatabase.onSqlite();
			queryRunner = database.dataSource.createQueryRunner();
			await createTablesIfMissing(queryRunner, TABLES);
		});

		afterEach(async () => {
			await database.close(TABLES.map(({ name }) => name));
		});

		it('creates a column as described: its type, its default and whether it may be empty', async () => {
			const table = await queryRunner.getTable('shelf');
			const own = table?.columns.slice(12).map(({ name, type, length, isNullable, default: value }) => ({
				name,
				type: length ? `${type}(${length})` : type,
				isNullable,
				default: value
			}));

			expect(own).toEqual([
				{ name: 'name', type: 'varchar(40)', isNullable: false, default: undefined },
				{ name: 'state', type: 'varchar(8)', isNullable: false, default: `'OPEN'` },
				{ name: 'position', type: 'integer', isNullable: false, default: '1' },
				{ name: 'isPrimary', type: 'boolean', isNullable: false, default: '0' },
				{ name: 'note', type: 'varchar(80)', isNullable: true, default: undefined }
			]);
		});

		it('gives every table the tenant and organization indexes and keys, and its own', async () => {
			const shelf = await queryRunner.getTable('shelf');
			const box = await queryRunner.getTable('box');

			expect(shelf?.indices.map(({ name }) => name).sort()).toEqual([
				'IDX_shelf_is_active',
				'IDX_shelf_is_archived',
				'IDX_shelf_organization',
				'IDX_shelf_organization_position',
				'IDX_shelf_tenant',
				'UQ_shelf_organization_name',
				'UQ_shelf_organization_primary',
				'UQ_shelf_organization_state'
			]);
			expect(
				box?.foreignKeys
					.map(
						({ columnNames, referencedTableName, onDelete }) =>
							`${columnNames} -> ${referencedTableName} ${onDelete}`
					)
					.sort()
			).toEqual([
				'organizationId -> organization CASCADE',
				'shelfId -> shelf RESTRICT',
				'tenantId -> tenant CASCADE'
			]);
		});

		it('counts only the rows a partial rule is about', async () => {
			const first = await database.insert('shelf', { name: 'Left', position: 1, isPrimary: true });
			await expect(database.insert('shelf', { name: 'Left', position: 2 })).rejects.toThrow(/UNIQUE/);
			await expect(database.insert('shelf', { name: 'Right', position: 2, isPrimary: true })).rejects.toThrow(
				/UNIQUE/
			);
			await database.insert('shelf', { name: 'Right', position: 2 });
			await database.insert('shelf', { name: 'Top', position: 3 });

			await database.softDelete('shelf', first);

			await expect(
				database.insert('shelf', { name: 'Left', position: 1, isPrimary: true })
			).resolves.toBeDefined();
		});

		it('refuses to delete a row a RESTRICT key names', async () => {
			const shelfId = await database.insert('shelf', { name: 'Left' });
			const box = await database.insert('box', { shelfId, path: 'a', content: '{}' });

			await expect(database.remove('shelf', shelfId)).rejects.toThrow(/FOREIGN KEY/);

			await database.remove('box', box);
			await expect(database.remove('shelf', shelfId)).resolves.toBeUndefined();
		});

		it('creates only what is missing', async () => {
			await database.insert('shelf', { name: 'Left' });
			const before = [await database.definitionOf('shelf'), await database.definitionOf('box')];
			await queryRunner.query('DROP INDEX "IDX_shelf_organization_position"');

			await createTablesIfMissing(queryRunner, TABLES);

			expect(await rowCount(database.dataSource, 'shelf')).toBe(1);
			const shelf = await queryRunner.getTable('shelf');
			expect(shelf?.indices.map(({ name }) => name)).toContain('IDX_shelf_organization_position');
			expect(await database.definitionOf('box')).toBe(before[1]);
		});

		it('drops a table before the one it names', async () => {
			await dropTables(queryRunner, TABLES);

			expect(await queryRunner.hasTable('shelf')).toBe(false);
			expect(await queryRunner.hasTable('box')).toBe(false);
			await expect(dropTables(queryRunner, TABLES)).resolves.toBeUndefined();
		});
	});

	describe('on PostgreSQL', () => {
		it('writes a partial rule as a partial index', async () => {
			const ddl = await ddlOn('postgres', (queryRunner) => createTablesIfMissing(queryRunner, TABLES));

			expect(ddl).toContain(
				'CREATE UNIQUE INDEX "UQ_shelf_organization_name" ON "shelf" ("organizationId", "name") WHERE "deletedAt" IS NULL'
			);
			expect(ddl).toContain(
				'CREATE UNIQUE INDEX "UQ_shelf_organization_primary" ON "shelf" ("organizationId") WHERE "isPrimary" = true AND "deletedAt" IS NULL'
			);
			expect(ddl[0]).toContain(
				`"name" character varying(40) NOT NULL, "state" character varying(8) NOT NULL DEFAULT 'OPEN', "position" integer NOT NULL DEFAULT 1, "isPrimary" boolean NOT NULL DEFAULT false, "note" character varying(80), CONSTRAINT "PK_shelf_id" PRIMARY KEY ("id")`
			);
		});
	});

	describe('on MySQL', () => {
		it('adds each generated column its partial rules need once, and joins it to them', async () => {
			const ddl = await ddlOn('mysql', (queryRunner) => createTablesIfMissing(queryRunner, TABLES));

			expect(ddl[0]).toContain(
				"`note` varchar(80) NULL, `deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED, `isPrimaryKey` tinyint GENERATED ALWAYS AS (IF(`isPrimary` = 1 AND `deletedAt` IS NULL, 1, NULL)) STORED, PRIMARY KEY (`id`)) ENGINE=InnoDB"
			);
			expect(ddl).toContain(
				'CREATE UNIQUE INDEX `UQ_shelf_organization_name` ON `shelf` (`organizationId`, `name`, `deletedKey`)'
			);
			expect(ddl).toContain(
				'CREATE UNIQUE INDEX `UQ_shelf_organization_primary` ON `shelf` (`organizationId`, `isPrimaryKey`)'
			);
		});

		it('adds no generated column to a table without a partial rule', async () => {
			const ddl = await ddlOn('mysql', (queryRunner) => createTablesIfMissing(queryRunner, TABLES));
			const box = ddl.find((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS `box`'));

			expect(box).toContain(
				'`path` varchar(1024) CHARACTER SET ascii NOT NULL, `content` json NOT NULL, `shelfId` varchar(36) NOT NULL, PRIMARY KEY'
			);
		});
	});
});

async function rowCount(dataSource: DataSource, table: string): Promise<number> {
	const rows: unknown[] = await dataSource.query(`SELECT 1 FROM "${table}"`);
	return rows.length;
}
