// cspell:ignore conname connamespace constraintdef indexdef regnamespace schemaname
/**
 * The manufacturing table migration on a real SQLite database (up, up again, down, up again, the unique rules and what
 * a deletion takes with it or is refused by), and spelled for PostgreSQL and MySQL through a runner that records each
 * statement.
 *
 * With GAUZY_MIGRATION_TEST_POSTGRES_URL naming an empty, disposable PostgreSQL database, the migration also runs there.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migrations call nothing else in it.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	...jest.requireActual('@gauzy/core/src/lib/database/core-table')
}));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { BASE_COLUMNS } from '../testing/table-columns';
import { MANUFACTURING_MIGRATIONS, MANUFACTURING_TABLES } from './manufacturing-migrations';
import { IManufacturingTable } from './manufacturing-tables';
import { CreateManufacturingStructureTables1791000089100 } from './migrations';

/** The platform tables the foreign keys name, as stand-ins with the one column they reference. */
const PLATFORM_TABLES = ['organization', 'tenant'];

const LONGEST_POSTGRES_NAME = 63;
/** An index of MySQL (InnoDB) holds keys of at most this many bytes. */
const LONGEST_MYSQL_KEY = 3072;

const migration = () => new CreateManufacturingStructureTables1791000089100();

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

/** The bytes one column takes at most in a MySQL index, four per character unless its characters are ASCII. */
function mysqlKeyBytes(type: string): number {
	const length = Number(/^varchar\((\d+)\)/.exec(type)?.[1] ?? 0);
	if (length === 0) {
		return 16;
	}
	return type.includes('CHARACTER SET ascii') ? length : length * 4;
}

describe('the manufacturing migrations', () => {
	it('are registered in timestamp order, within the range kept for the plugin', () => {
		const names = MANUFACTURING_MIGRATIONS.map((each) => new each().name ?? '');
		const timestamps = names.map((name) => Number(name.slice(-13)));

		expect(names).toEqual(MANUFACTURING_MIGRATIONS.map((each) => each.name));
		expect(timestamps).toEqual([1791000089100, 1791000089190, 1791000089195]);
	});

	it('create twelve tables, each once', () => {
		expect(MANUFACTURING_TABLES.map((table) => table.name)).toEqual([
			'manufacturing_operation',
			'manufacturing_operation_step',
			'routing',
			'routing_operation',
			'bill_of_materials',
			'bill_of_materials_default',
			'bill_of_materials_operation',
			'bill_of_materials_line',
			'bill_of_materials_substitute',
			'bill_of_materials_line_rule',
			'bill_of_materials_output',
			'bill_of_materials_explosion'
		]);
	});

	it('index every column a foreign key starts from, so that deleting the row it names reads no whole table', () => {
		const unindexed = MANUFACTURING_TABLES.flatMap((table) => {
			const firstColumns = [...(table.indexes ?? []), ...(table.liveUniques ?? [])].map(
				({ columns }) => columns[0]
			);
			return (table.foreignKeys ?? [])
				.filter(({ column }) => !firstColumns.includes(column))
				.map(({ column }) => `${table.name}.${column}`);
		});

		expect(unindexed).toEqual([]);
	});

	it('give every index and foreign key a name PostgreSQL keeps whole, used once', () => {
		const names = MANUFACTURING_TABLES.flatMap((table) => [
			...(table.indexes ?? []).map(({ name }) => name),
			...(table.liveUniques ?? []).map(({ name }) => name),
			...(table.foreignKeys ?? []).map(({ name }) => name)
		]);

		expect(names.filter((name) => name.length > LONGEST_POSTGRES_NAME)).toEqual([]);
		expect(new Set(names).size).toBe(names.length);
	});

	it('keep every index within the key length of MySQL', () => {
		const tooLong = MANUFACTURING_TABLES.flatMap((table) => {
			const bytesOf = (name: string) => {
				const column = table.columns.find((candidate) => candidate.name === name);
				// Of the base entity, or the generated key of a live rule: an id.
				return mysqlKeyBytes(column?.type.mysql ?? 'varchar(36)');
			};
			const indexes = [
				...(table.indexes ?? []),
				...(table.liveUniques ?? []).map(({ name, columns }) => ({ name, columns: [...columns, 'deletedKey'] }))
			];
			return indexes
				.filter(
					({ columns }) => columns.map(bytesOf).reduce((sum, bytes) => sum + bytes, 0) > LONGEST_MYSQL_KEY
				)
				.map(({ name }) => name);
		});

		expect(tooLong).toEqual([]);
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let ids: Record<string, string>;

		const columnsOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("${table}")`);
			return rows.map((row) => row.name);
		};
		const indexesOf = async (table: string): Promise<Record<string, string>> => {
			const rows: Array<{ name: string; sql: string }> = await dataSource.query(
				`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL`,
				[table]
			);
			return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
		};
		const foreignKeysOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("${table}")`
			);
			return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
		};
		const tablesInDatabase = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' ORDER BY "name"`
			);
			return rows.map((row) => row.name);
		};
		const schema = async (): Promise<Record<string, unknown>> => {
			const tables: Record<string, unknown> = {};
			for (const { name } of MANUFACTURING_TABLES) {
				tables[name] = [await columnsOf(name), await indexesOf(name), await foreignKeysOf(name)];
			}
			return tables;
		};
		/** Inserts one row of the organization the platform rows belong to, and answers its id. */
		const insert = async (table: string, values: Record<string, unknown>): Promise<string> => {
			const row: Record<string, unknown> = {
				id: randomUUID(),
				tenantId: ids['tenant'],
				organizationId: ids['organization'],
				...values
			};
			const columns = Object.keys(row);
			await dataSource.query(
				`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
				Object.values(row)
			);
			return String(row['id']);
		};
		const remove = (table: string, id: string) => dataSource.query(`DELETE FROM "${table}" WHERE "id" = ?`, [id]);
		const softDelete = (table: string, id: string) =>
			dataSource.query(`UPDATE "${table}" SET "deletedAt" = datetime('now') WHERE "id" = ?`, [id]);
		const rowsOf = (table: string, columns: string[]) =>
			dataSource.query(`SELECT ${columns.map((column) => `"${column}"`).join(', ')} FROM "${table}"`);

		const insertOperation = (code = 'CUT') => insert('manufacturing_operation', { code, name: 'Cutting' });
		/** A structure of a new variant that yields one unit, in its first version. */
		const insertStructure = (values: Record<string, unknown> = {}) =>
			insert('bill_of_materials', {
				number: `DESK-${randomUUID()}`,
				productId: randomUUID(),
				variantId: randomUUID(),
				quantity: 1,
				stockQuantity: 1,
				currency: 'EUR',
				...values
			});
		const insertLine = (billOfMaterialsId: string, values: Record<string, unknown> = {}) =>
			insert('bill_of_materials_line', {
				billOfMaterialsId,
				variantId: randomUUID(),
				quantity: 4,
				stockQuantity: 4,
				...values
			});

		beforeEach(async () => {
			directory = mkdtempSync(join(tmpdir(), 'gauzy-manufacturing-'));
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, 'test.sqlite3'),
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = ON');
			ids = {};
			for (const table of PLATFORM_TABLES) {
				ids[table] = randomUUID();
				await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
				await dataSource.query(`INSERT INTO "${table}" ("id") VALUES (?)`, [ids[table]]);
			}
			queryRunner = dataSource.createQueryRunner();
			await migration().up(queryRunner);
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			rmSync(directory, { recursive: true, force: true });
		});

		it.each(MANUFACTURING_TABLES.map((table) => [table.name, table] as [string, IManufacturingTable]))(
			'creates %s with the base columns, its own, its indexes and its foreign keys',
			async (name, table) => {
				expect(await columnsOf(name)).toEqual([...BASE_COLUMNS, ...table.columns.map((column) => column.name)]);

				const indexes = await indexesOf(name);
				expect(Object.keys(indexes).sort()).toEqual(
					[
						`IDX_${name}_tenant`,
						`IDX_${name}_organization`,
						`IDX_${name}_is_active`,
						`IDX_${name}_is_archived`,
						...(table.indexes ?? []).map((index) => index.name),
						...(table.liveUniques ?? []).map((unique) => unique.name)
					].sort()
				);
				(table.liveUniques ?? []).forEach((unique) => {
					expect(indexes[unique.name]).toContain('CREATE UNIQUE INDEX');
					expect(indexes[unique.name]).toContain('WHERE "deletedAt" IS NULL');
				});
				expect(await foreignKeysOf(name)).toEqual(
					[
						...(table.foreignKeys ?? []).map((key) => `${key.column} -> ${key.references} ${key.onDelete}`),
						'organizationId -> organization CASCADE',
						'tenantId -> tenant CASCADE'
					].sort()
				);
			}
		);

		it('changes nothing when it runs a second time, and keeps the rows', async () => {
			const before = await schema();
			await insertOperation();

			await migration().up(queryRunner);

			expect(await schema()).toEqual(before);
			expect(await rowsOf('manufacturing_operation', ['code'])).toEqual([{ code: 'CUT' }]);
		});

		it('drops its own tables on the way down, and comes back up the same', async () => {
			const before = await schema();

			await migration().down(queryRunner);
			expect(await tablesInDatabase()).toEqual(PLATFORM_TABLES);

			await migration().up(queryRunner);
			expect(await schema()).toEqual(before);
		});

		describe('refuses a second live row, and takes one again after the first was deleted, for', () => {
			const structure = { productId: 'desk', quantity: 1, stockQuantity: 1, currency: 'EUR' };

			it.each([
				['the code of an operation', 'manufacturing_operation', { code: 'CUT', name: 'Cutting' }, {}],
				['the code of a routing', 'routing', { code: 'DESK', name: 'Desk line' }, {}],
				[
					'the number of a structure',
					'bill_of_materials',
					{ ...structure, number: 'DESK-01/v1', variantId: 'oak' },
					{ variantId: 'pine' }
				],
				[
					'the version of a variant',
					'bill_of_materials',
					{ ...structure, number: 'DESK-01/v1', variantId: 'oak', version: 1 },
					{ number: 'DESK-01/other' }
				]
			])('%s', async (_what, table, values, difference) => {
				const second = { ...values, ...difference };
				const first = await insert(table, values);

				await expect(insert(table, second)).rejects.toThrow(/UNIQUE/);

				await softDelete(table, first);
				await expect(insert(table, second)).resolves.toEqual(expect.any(String));
			});

			it('nothing another organization names the same', async () => {
				const other = randomUUID();
				await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [other]);
				await insertOperation('CUT');

				await expect(
					insert('manufacturing_operation', { code: 'CUT', name: 'Cutting', organizationId: other })
				).resolves.toEqual(expect.any(String));
			});
		});

		it('takes every version of a variant, and templates that name no variant', async () => {
			const variantId = randomUUID();
			await insertStructure({ variantId, version: 1 });

			await expect(insertStructure({ variantId, version: 2 })).resolves.toBeDefined();
			await expect(insertStructure({ variantId: null, isTemplate: 1 })).resolves.toBeDefined();
		});

		it('keeps one default per variant, a deleted one included, so that a release always finds the row it locks', async () => {
			const row = { variantId: randomUUID(), billOfMaterialsId: await insertStructure() };
			await softDelete('bill_of_materials_default', await insert('bill_of_materials_default', row));

			await expect(insert('bill_of_materials_default', row)).rejects.toThrow(/UNIQUE/);
		});

		it('keeps one row per substitute, line rule, output and explosion path', async () => {
			const billOfMaterialsId = await insertStructure();
			const lineId = await insertLine(billOfMaterialsId);
			const variantId = randomUUID();
			const output = { billOfMaterialsId, variantId, kind: 'SCRAP', quantity: 1 };
			const explosion = {
				billOfMaterialsId,
				variantId,
				path: lineId,
				level: 1,
				sourceLineId: lineId,
				fromStructureId: billOfMaterialsId,
				quantityPerUnit: 4,
				quantity: 4
			};
			const rows: [string, Record<string, unknown>][] = [
				['bill_of_materials_substitute', { lineId, variantId }],
				['bill_of_materials_line_rule', { lineId, attributeId: randomUUID() }],
				['bill_of_materials_output', output],
				['bill_of_materials_explosion', explosion]
			];
			for (const [table, values] of rows) {
				await insert(table, values);

				await expect(insert(table, values)).rejects.toThrow(/UNIQUE/);
			}
			await expect(insert('bill_of_materials_output', { ...output, kind: 'BY_PRODUCT' })).resolves.toBeDefined();
		});

		it('starts a structure as a draft of the first version whose cost is out of date', async () => {
			const billOfMaterialsId = await insertStructure();
			await insertLine(billOfMaterialsId);
			await insert('bill_of_materials_operation', {
				billOfMaterialsId,
				sequence: 1,
				operationId: await insertOperation()
			});
			await insert('bill_of_materials_output', {
				billOfMaterialsId,
				variantId: randomUUID(),
				kind: 'SCRAP',
				quantity: 1
			});

			expect(
				await rowsOf('bill_of_materials', [
					'version',
					'status',
					'rateBasis',
					'issueMode',
					'consumptionBasis',
					'isTemplate',
					'isPublished',
					'costStale',
					'totalCost',
					'lockVersion'
				])
			).toEqual([
				{
					version: 1,
					status: 'DRAFT',
					rateBasis: 'VALUATION',
					issueMode: 'WORK_ORDER',
					consumptionBasis: null,
					isTemplate: 0,
					isPublished: 0,
					costStale: 1,
					totalCost: null,
					lockVersion: 1
				}
			]);
			expect(
				await rowsOf('bill_of_materials_line', ['position', 'keepAsStocked', 'isNotIssued', 'rate'])
			).toEqual([{ position: 0, keepAsStocked: 0, isNotIssued: 0, rate: null }]);
			expect(
				await rowsOf('bill_of_materials_operation', ['setupMinutes', 'batchSize', 'runBasis', 'materialSource'])
			).toEqual([{ setupMinutes: 0, batchSize: 1, runBasis: 'UNIT', materialSource: null }]);
			expect(await rowsOf('bill_of_materials_output', ['processLossPercent', 'valuation'])).toEqual([
				{ processLossPercent: 0, valuation: 'ITEM_RATE' }
			]);
		});

		it('takes everything of a structure with it, and lets what named it stand without it', async () => {
			const deleted = await insertStructure();
			const operationId = await insertOperation();
			const structureOperationId = await insert('bill_of_materials_operation', {
				billOfMaterialsId: deleted,
				sequence: 1,
				operationId
			});
			const lineId = await insertLine(deleted, { structureOperationId });
			await insert('bill_of_materials_substitute', { lineId, variantId: randomUUID() });
			await insert('bill_of_materials_line_rule', { lineId, attributeId: randomUUID() });
			await insert('bill_of_materials_output', {
				billOfMaterialsId: deleted,
				variantId: randomUUID(),
				kind: 'CO_PRODUCT',
				quantity: 1,
				structureOperationId
			});
			await insert('bill_of_materials_explosion', {
				billOfMaterialsId: deleted,
				path: lineId,
				level: 1,
				variantId: randomUUID(),
				sourceLineId: lineId,
				fromStructureId: deleted,
				quantityPerUnit: 4,
				quantity: 4
			});
			const parent = await insertStructure({ previousVersionId: deleted });
			await insertLine(parent, { subStructureId: deleted });
			await insert('bill_of_materials_operation', {
				billOfMaterialsId: parent,
				sequence: 1,
				operationId,
				stepOutputStructureId: deleted,
				stepMaterialStructureId: deleted
			});

			await remove('bill_of_materials', deleted);

			for (const table of [
				'bill_of_materials_substitute',
				'bill_of_materials_line_rule',
				'bill_of_materials_output',
				'bill_of_materials_explosion'
			]) {
				expect({ table, rows: await rowsOf(table, ['id']) }).toEqual({ table, rows: [] });
			}
			expect(await rowsOf('bill_of_materials', ['id', 'previousVersionId'])).toEqual([
				{ id: parent, previousVersionId: null }
			]);
			expect(await rowsOf('bill_of_materials_line', ['billOfMaterialsId', 'subStructureId'])).toEqual([
				{ billOfMaterialsId: parent, subStructureId: null }
			]);
			expect(
				await rowsOf('bill_of_materials_operation', [
					'billOfMaterialsId',
					'stepOutputStructureId',
					'stepMaterialStructureId'
				])
			).toEqual([{ billOfMaterialsId: parent, stepOutputStructureId: null, stepMaterialStructureId: null }]);
		});

		it('keeps a line and an output when the operation they named is taken off the structure', async () => {
			const billOfMaterialsId = await insertStructure();
			const structureOperationId = await insert('bill_of_materials_operation', {
				billOfMaterialsId,
				sequence: 1,
				operationId: await insertOperation()
			});
			await insertLine(billOfMaterialsId, { structureOperationId });
			await insert('bill_of_materials_output', {
				billOfMaterialsId,
				variantId: randomUUID(),
				kind: 'SCRAP',
				quantity: 1,
				structureOperationId
			});

			await remove('bill_of_materials_operation', structureOperationId);

			expect(await rowsOf('bill_of_materials_line', ['structureOperationId'])).toEqual([
				{ structureOperationId: null }
			]);
			expect(await rowsOf('bill_of_materials_output', ['structureOperationId'])).toEqual([
				{ structureOperationId: null }
			]);
		});

		it('refuses to delete an operation in use and a structure that is a default', async () => {
			const onRouting = await insertOperation('CUT');
			const onStructure = await insertOperation('PAINT');
			const routingId = await insert('routing', { code: 'DESK', name: 'Desk line' });
			await insert('routing_operation', { routingId, operationId: onRouting, sequence: 1 });
			const billOfMaterialsId = await insertStructure({ routingId });
			await insert('bill_of_materials_operation', { billOfMaterialsId, sequence: 1, operationId: onStructure });
			const released = await insertStructure();
			await insert('bill_of_materials_default', { variantId: randomUUID(), billOfMaterialsId: released });

			await expect(remove('manufacturing_operation', onRouting)).rejects.toThrow(/FOREIGN KEY/);
			await expect(remove('manufacturing_operation', onStructure)).rejects.toThrow(/FOREIGN KEY/);
			await expect(remove('bill_of_materials', released)).rejects.toThrow(/FOREIGN KEY/);

			// Deleting the routing takes its operations and frees the one it used; the structure keeps its own.
			await remove('routing', routingId);
			expect(await rowsOf('routing_operation', ['id'])).toEqual([]);
			await remove('manufacturing_operation', onRouting);
			expect(
				await dataSource.query(`SELECT "routingId" FROM "bill_of_materials" WHERE "id" = ?`, [
					billOfMaterialsId
				])
			).toEqual([{ routingId: null }]);
		});

		it('lets an organization be deleted with its operations, routings and structures', async () => {
			const operationId = await insertOperation();
			const routingId = await insert('routing', { code: 'DESK', name: 'Desk line' });
			await insert('routing_operation', { routingId, operationId, sequence: 1 });
			const billOfMaterialsId = await insertStructure({ routingId });
			await insert('bill_of_materials_operation', { billOfMaterialsId, sequence: 1, operationId });
			await insert('bill_of_materials_default', { variantId: randomUUID(), billOfMaterialsId });

			await remove('organization', ids['organization']);

			for (const { name } of MANUFACTURING_TABLES) {
				expect({ table: name, rows: await rowsOf(name, ['id']) }).toEqual({ table: name, rows: [] });
			}
		});

		it('takes the timed steps of an operation with it', async () => {
			const operationId = await insertOperation();
			await insert('manufacturing_operation_step', { operationId, name: 'Set the saw', minutes: 5 });

			await remove('manufacturing_operation', operationId);

			expect(await rowsOf('manufacturing_operation_step', ['id'])).toEqual([]);
		});
	});

	describe.each(['postgres', 'mysql'] as const)('on %s', (type) => {
		const quote = (name: string) => ({ postgres: `"${name}"`, mysql: `\`${name}\`` })[type];
		let statements: string[];

		beforeEach(async () => {
			const recorder = recordingRunner(type);
			await migration().up(recorder.queryRunner);
			statements = recorder.statements;
		});

		it('creates each table with every column in the type and default of the dialect', () => {
			const creations = statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'));

			expect(creations).toHaveLength(MANUFACTURING_TABLES.length);
			MANUFACTURING_TABLES.forEach((table, position) => {
				const creation = creations[position];
				expect(creation.startsWith(`CREATE TABLE IF NOT EXISTS ${quote(table.name)} (`)).toBe(true);
				table.columns.forEach((column) => {
					const nullability = column.nullable ? '' : ' NOT NULL';
					const start = column.default ? ` DEFAULT ${column.default[type]}` : '';
					expect(creation).toContain(`${quote(column.name)} ${column.type[type]}${nullability}${start}`);
				});
			});
		});

		it('adds each index and each foreign key once', () => {
			const indexes = statements.filter((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql));
			const foreignKeys = statements.filter((sql) => sql.includes('ADD CONSTRAINT'));
			const ownIndexes = MANUFACTURING_TABLES.flatMap((table) => [
				...(table.indexes ?? []),
				...(table.liveUniques ?? [])
			]);
			const ownForeignKeys = MANUFACTURING_TABLES.flatMap((table) => table.foreignKeys ?? []);

			expect(indexes).toHaveLength(ownIndexes.length + 4 * MANUFACTURING_TABLES.length);
			expect(foreignKeys).toHaveLength(ownForeignKeys.length + 2 * MANUFACTURING_TABLES.length);
			ownForeignKeys.forEach((key) => {
				const added = foreignKeys.find((sql) => sql.includes(quote(key.name)));
				expect(added).toContain(`REFERENCES ${quote(key.references)}`);
				expect(added).toContain(`ON DELETE ${key.onDelete}`);
			});
		});

		it('counts only rows that are not deleted in each live rule', () => {
			for (const table of MANUFACTURING_TABLES) {
				for (const unique of table.liveUniques ?? []) {
					const creation = statements.find((sql) =>
						sql.startsWith(`CREATE UNIQUE INDEX ${quote(unique.name)}`)
					);
					const rule = { postgres: 'WHERE "deletedAt" IS NULL', mysql: '`deletedKey`)' }[type];
					expect(creation).toContain(rule);
				}
			}
			const generated = statements.filter((sql) => sql.includes('`deletedKey` varchar(36) GENERATED ALWAYS AS'));
			const withLiveRules = MANUFACTURING_TABLES.filter((table) => table.liveUniques);
			expect(generated).toHaveLength({ postgres: 0, mysql: withLiveRules.length }[type]);
		});

		it('takes the lock of the set first, on PostgreSQL', () => {
			const locks = statements.filter((sql) => sql.includes('pg_advisory_xact_lock'));

			expect(locks).toEqual({ postgres: [statements[0]], mysql: [] }[type]);
		});
	});

	const postgresUrl = process.env['GAUZY_MIGRATION_TEST_POSTGRES_URL'];
	const describeOnPostgres = postgresUrl ? describe : describe.skip;

	describeOnPostgres('on a PostgreSQL server', () => {
		let dataSource: DataSource;

		const run = async (step: 'up' | 'down'): Promise<void> => {
			const queryRunner = dataSource.createQueryRunner();
			await queryRunner.startTransaction();
			try {
				await migration()[step](queryRunner);
				await queryRunner.commitTransaction();
			} catch (error) {
				await queryRunner.rollbackTransaction();
				throw error;
			} finally {
				await queryRunner.release();
			}
		};
		const ownTables = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT table_name AS "name" FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name`
			);
			return rows.map((row) => row.name).filter((name) => !PLATFORM_TABLES.includes(name));
		};
		const definitions = async (): Promise<unknown> => [
			await dataSource.query(
				`SELECT table_name, column_name, data_type, character_maximum_length, numeric_precision, numeric_scale, is_nullable, column_default
				 FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, column_name`
			),
			await dataSource.query(
				`SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() ORDER BY indexname`
			),
			await dataSource.query(
				`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace = current_schema()::regnamespace ORDER BY conname`
			)
		];

		beforeAll(async () => {
			dataSource = new DataSource({ type: 'postgres', url: postgresUrl, synchronize: false, logging: false });
			await dataSource.initialize();
			for (const table of PLATFORM_TABLES) {
				await dataSource.query(`CREATE TABLE "${table}" ("id" uuid PRIMARY KEY)`);
			}
		});

		afterAll(async () => {
			await dataSource?.destroy();
		});

		it('creates the tables, changes nothing when it runs again, and comes back the same after going down', async () => {
			await run('up');
			const created = await definitions();
			expect(await ownTables()).toEqual(MANUFACTURING_TABLES.map((table) => table.name).sort());

			await run('up');
			expect(await definitions()).toEqual(created);

			await run('down');
			expect(await ownTables()).toEqual([]);

			await run('up');
			expect(await definitions()).toEqual(created);
		});

		it('lets an organization be deleted with its operations, routings and structures', async () => {
			const organizationId = randomUUID();
			const [operationId, routingId, structureId] = [randomUUID(), randomUUID(), randomUUID()];
			await dataSource.query(`INSERT INTO "organization" ("id") VALUES ($1)`, [organizationId]);
			await dataSource.query(
				`INSERT INTO "manufacturing_operation" ("id", "organizationId", "code", "name") VALUES ($1, $2, 'CUT', 'Cutting')`,
				[operationId, organizationId]
			);
			await dataSource.query(
				`INSERT INTO "routing" ("id", "organizationId", "code", "name") VALUES ($1, $2, 'DESK', 'Desk line')`,
				[routingId, organizationId]
			);
			await dataSource.query(
				`INSERT INTO "routing_operation" ("organizationId", "routingId", "operationId", "sequence") VALUES ($1, $2, $3, 1)`,
				[organizationId, routingId, operationId]
			);
			await dataSource.query(
				`INSERT INTO "bill_of_materials" ("id", "organizationId", "number", "productId", "variantId", "quantity", "stockQuantity", "currency")
				 VALUES ($1, $2, 'DESK-01/v1', $1, $1, 1, 1, 'EUR')`,
				[structureId, organizationId]
			);
			await dataSource.query(
				`INSERT INTO "bill_of_materials_default" ("organizationId", "variantId", "billOfMaterialsId") VALUES ($1, $2, $2)`,
				[organizationId, structureId]
			);

			await dataSource.query(`DELETE FROM "organization" WHERE "id" = $1`, [organizationId]);

			expect(await dataSource.query(`SELECT "id" FROM "manufacturing_operation"`)).toEqual([]);
			expect(await dataSource.query(`SELECT "id" FROM "bill_of_materials"`)).toEqual([]);
		});
	});
});
