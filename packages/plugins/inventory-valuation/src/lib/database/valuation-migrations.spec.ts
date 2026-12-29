/**
 * The four migrations of the valuation tables on a real SQLite database, and the statements they send on
 * PostgreSQL and MySQL: every table with its columns, references and unique rules, a second run that changes nothing,
 * and a `down` that leaves nothing behind.
 */
// The core barrel boots the whole application graph; the migrations call only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { DataSource, MigrationInterface } from 'typeorm';
import { INVENTORY_VALUATION_MIGRATIONS } from './migrations';
import { CreateValuationLayerTables1791000086100 } from './migrations/1791000086100-CreateValuationLayerTables';
import { CreateLandedCostTables1791000086110 } from './migrations/1791000086110-CreateLandedCostTables';
import { CreateStockClosingTables1791000086120 } from './migrations/1791000086120-CreateStockClosingTables';
import { CreateStockIntegrityAndCountPlanTables1791000086130 } from './migrations/1791000086130-CreateStockIntegrityAndCountPlanTables';
import {
	insertRow,
	openSqliteDatabase,
	recordedDown,
	recordedUp,
	runDown,
	runUp,
	schemaChanges,
	softDelete,
	sqliteColumns,
	sqliteForeignKeyRules,
	sqliteSchema,
	VARIANT_ID
} from './testing/migration-harness';

jest.setTimeout(60_000);

type MigrationClass = new () => MigrationInterface;

const TABLE_MIGRATIONS: MigrationClass[] = [
	CreateValuationLayerTables1791000086100,
	CreateLandedCostTables1791000086110,
	CreateStockClosingTables1791000086120,
	CreateStockIntegrityAndCountPlanTables1791000086130
];

const BASE_COLUMNS =
	'archivedAt createdAt createdByUserId deletedAt deletedByUserId id isActive isArchived organizationId tenantId updatedAt updatedByUserId';

interface IExpectedTable {
	readonly migration: MigrationClass;
	readonly required: string;
	readonly nullable: string;
	readonly references?: string[];
}

/** Each table's own columns, the ones that take no null apart from the ones that do. */
const EXPECTED_TABLES: Record<string, IExpectedTable> = {
	stock_valuation_policy: {
		migration: CreateValuationLayerTables1791000086100,
		required: 'scope subjectKey',
		nullable: 'variantId itemGroupId warehouseId method keyScope allowNegative allowNegativeLots'
	},
	stock_standard_cost: {
		migration: CreateValuationLayerTables1791000086100,
		required: 'variantId unitCost currency effectiveFrom',
		nullable: 'appliedAt'
	},
	stock_valuation_key: {
		migration: CreateValuationLayerTables1791000086100,
		required: 'keyHash variantId value unitCost version',
		nullable: 'warehouseId lotId serialUnitId dimensionSetId lastOccurredAt lastSequence recalculateFrom'
	},
	stock_valuation_layer: {
		migration: CreateValuationLayerTables1791000086100,
		required:
			'kind keyHash variantId occurredAt sequence quantity unitCost value currency keyValueAfter keyUnitCostAfter carriedForward postingState',
		nullable:
			'movementId movementKey warehouseId lotId serialUnitId dimensionSetId documentType documentId documentLineId correctsLayerId operationId landedCostId explanation'
	},
	stock_layer_consumption: {
		migration: CreateValuationLayerTables1791000086100,
		required: 'outLayerId inLayerId quantity unitCost value',
		nullable: '',
		references: ['inLayerId -> stock_valuation_layer CASCADE', 'outLayerId -> stock_valuation_layer CASCADE']
	},
	stock_layer_remaining: {
		migration: CreateValuationLayerTables1791000086100,
		required: 'inLayerId keyHash occurredAt sequence remainingQuantity remainingValue version',
		nullable: '',
		references: ['inLayerId -> stock_valuation_layer CASCADE']
	},
	landed_cost_document: {
		migration: CreateLandedCostTables1791000086110,
		required: 'number status occurredAt currency totalAmount',
		nullable: 'sourceDocumentType sourceDocumentId confirmedAt confirmedByUserId note'
	},
	landed_cost_target: {
		migration: CreateLandedCostTables1791000086110,
		required: 'landedCostId targetType targetLineId variantId quantity value',
		nullable: 'weight volume manualShare',
		references: ['landedCostId -> landed_cost_document CASCADE']
	},
	landed_cost_charge: {
		migration: CreateLandedCostTables1791000086110,
		required: 'landedCostId kind amount currency basis affectsValuation',
		nullable: 'description rate vendorId billId billLineId openBillLineId additionalCostId',
		references: ['landedCostId -> landed_cost_document CASCADE']
	},
	landed_cost_allocation: {
		migration: CreateLandedCostTables1791000086110,
		required: 'chargeId targetId amount',
		nullable: 'layerId',
		references: ['chargeId -> landed_cost_charge CASCADE', 'targetId -> landed_cost_target CASCADE']
	},
	stock_closing: {
		migration: CreateStockClosingTables1791000086120,
		required: 'periodFrom periodTo status',
		nullable: 'previousClosingId operationId keyCount totalValue ledgerDifference'
	},
	stock_closing_balance: {
		migration: CreateStockClosingTables1791000086120,
		required: 'closingId keyHash variantId quantity value unitCost openLayers',
		nullable: 'warehouseId lotId dimensionSetId',
		references: ['closingId -> stock_closing CASCADE']
	},
	stock_value_reset: {
		migration: CreateStockClosingTables1791000086120,
		required: 'number keyHash variantId effectiveAt currentValue expectedValue status',
		nullable: 'warehouseId lotId serialUnitId dimensionSetId findingId'
	},
	stock_integrity_finding: {
		migration: CreateStockIntegrityAndCountPlanTables1791000086130,
		required: 'check severity subjectKey firstSeenAt lastSeenAt status',
		nullable:
			'variantId warehouseId lotId documentType documentId expected actual difference jobExecutionId operationId proposal aiRunId resolvedByType resolvedById'
	},
	cycle_count_plan: {
		migration: CreateStockIntegrityAndCountPlanTables1791000086130,
		required: 'warehouseId thresholds frequencyDays tolerance blind',
		nullable: 'lastRunAt'
	},
	cycle_count_class: {
		migration: CreateStockIntegrityAndCountPlanTables1791000086130,
		required: 'planId variantId class consumptionValue computedAt',
		nullable: 'nextCountDue',
		references: ['planId -> cycle_count_plan CASCADE']
	}
};

const TABLES = Object.keys(EXPECTED_TABLES);

function words(list: string): string[] {
	return list.split(' ').filter((word) => word.length > 0);
}

function tablesOf(migration: MigrationClass): string[] {
	return TABLES.filter((table) => EXPECTED_TABLES[table].migration === migration);
}

/** The statement among `statements` that creates the named index or table. */
function statementCreating(statements: readonly string[], name: string): string {
	const found = statements.filter((sql) => new RegExp(`^CREATE [A-Z ]*["\`]${name}["\`]`).test(sql));
	expect({ name, statements: found.length }).toEqual({ name, statements: 1 });
	return found[0];
}

describe('the valuation table migrations', () => {
	let dataSource: DataSource;

	beforeEach(async () => {
		dataSource = await openSqliteDatabase();
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	it('are in the plugin set, before its feature seed and in the order of their timestamps', () => {
		const names = INVENTORY_VALUATION_MIGRATIONS.map((migration) => new migration().name);

		expect(INVENTORY_VALUATION_MIGRATIONS.slice(0, 4)).toEqual(TABLE_MIGRATIONS);
		expect(names).toEqual(INVENTORY_VALUATION_MIGRATIONS.map((migration) => migration.name));
		const timestamps = names.map((name) => Number(name.slice(-13)));
		expect(timestamps).toEqual([1791000086100, 1791000086110, 1791000086120, 1791000086130, 1791000086190]);
	});

	it.each(TABLE_MIGRATIONS)(
		'%p creates its own tables only, and `down` leaves the database as it was',
		async (migration) => {
			const before = await sqliteSchema(dataSource);

			await runUp(dataSource, [migration]);

			const created = Object.entries(await sqliteSchema(dataSource)).filter(([name]) => !(name in before));
			const tables = created.filter(([, sql]) => sql.startsWith('CREATE TABLE')).map(([name]) => name);
			expect(tables).toEqual(tablesOf(migration).sort());

			await runDown(dataSource, [migration]);

			expect(await sqliteSchema(dataSource)).toEqual(before);
		}
	);

	it('change nothing when they run again, and keep the rows', async () => {
		await runUp(dataSource, TABLE_MIGRATIONS);
		const key = await insertRow(dataSource, 'stock_valuation_key', {
			keyHash: 'acme-main',
			variantId: VARIANT_ID,
			value: 50,
			unitCost: 5
		});
		const schema = await sqliteSchema(dataSource);

		const again = await runUp(dataSource, TABLE_MIGRATIONS);

		expect(schemaChanges(again)).toEqual([]);
		expect(await sqliteSchema(dataSource)).toEqual(schema);
		expect(await dataSource.query(`SELECT "id" FROM "stock_valuation_key"`)).toEqual([{ id: key }]);
	});

	it('complete a run that stopped after the tables, before an index and a trigger', async () => {
		await runUp(dataSource, TABLE_MIGRATIONS);
		const schema = await sqliteSchema(dataSource);
		await dataSource.query(`DROP INDEX "UQ_stock_valuation_layer_movement_key"`);
		await dataSource.query(`DROP TRIGGER "TRG_stock_layer_consumption_no_update"`);

		await runUp(dataSource, TABLE_MIGRATIONS);

		expect(await sqliteSchema(dataSource)).toEqual(schema);
	});

	it.each(TABLES)('give %s its columns and references, beside those of every tenant table', async (table) => {
		const expected = EXPECTED_TABLES[table];
		await runUp(dataSource, TABLE_MIGRATIONS);

		const columns = await sqliteColumns(dataSource, table);
		const own = Object.keys(columns).filter((column) => !words(BASE_COLUMNS).includes(column));

		expect(Object.keys(columns)).toEqual(expect.arrayContaining(words(BASE_COLUMNS)));
		expect(own.filter((column) => !columns[column]).sort()).toEqual(words(expected.required).sort());
		expect(own.filter((column) => columns[column]).sort()).toEqual(words(expected.nullable).sort());
		expect(await sqliteForeignKeyRules(dataSource, table)).toEqual(
			[
				...(expected.references ?? []),
				'organizationId -> organization CASCADE',
				'tenantId -> tenant CASCADE'
			].sort()
		);
	});

	describe('unique rules', () => {
		beforeEach(async () => {
			await runUp(dataSource, TABLE_MIGRATIONS);
		});

		const REFUSED = /UNIQUE constraint failed/;

		const layer = (values: Record<string, unknown>) =>
			insertRow(dataSource, 'stock_valuation_layer', {
				kind: 'MOVEMENT',
				keyHash: 'acme-main',
				variantId: VARIANT_ID,
				occurredAt: '2026-01-05 10:00:00',
				sequence: 1,
				quantity: 10,
				unitCost: 5,
				value: 50,
				currency: 'EUR',
				keyValueAfter: 50,
				keyUnitCostAfter: 5,
				...values
			});

		it('write one layer per movement and key, and any number of layers that move nothing', async () => {
			await layer({ movementKey: 'movement-1:acme-main' });
			await layer({ movementKey: 'movement-1:acme-lot-a' });
			await layer({ kind: 'ROUNDING' });
			await layer({ kind: 'ROUNDING' });

			await expect(layer({ movementKey: 'movement-1:acme-main' })).rejects.toThrow(REFUSED);
		});

		it('keep one remaining row per incoming layer and one value row per key of an organization', async () => {
			const inLayerId = await layer({});
			const remaining = () =>
				insertRow(dataSource, 'stock_layer_remaining', {
					inLayerId,
					keyHash: 'acme-main',
					occurredAt: '2026-01-05 10:00:00',
					sequence: 1,
					remainingQuantity: 10,
					remainingValue: 50
				});
			const key = () =>
				insertRow(dataSource, 'stock_valuation_key', {
					keyHash: 'acme-main',
					variantId: VARIANT_ID,
					value: 50,
					unitCost: 5
				});
			await remaining();
			await key();

			await expect(remaining()).rejects.toThrow(REFUSED);
			await expect(key()).rejects.toThrow(REFUSED);
		});

		/** Each rule that holds among live rows, with two rows it refuses together. */
		const LIVE_RULES: Array<[string, Record<string, unknown>]> = [
			['stock_valuation_policy', { scope: 'ITEM', subjectKey: VARIANT_ID, variantId: VARIANT_ID }],
			[
				'stock_standard_cost',
				{ variantId: VARIANT_ID, unitCost: 10, currency: 'EUR', effectiveFrom: '2026-02-01 00:00:00' }
			],
			[
				'landed_cost_document',
				{ number: 'LC-1', occurredAt: '2026-01-10 00:00:00', currency: 'EUR', totalAmount: 100 }
			],
			['stock_closing', { periodFrom: '2026-01-01', periodTo: '2026-01-31' }]
		];

		it.each(LIVE_RULES)(
			'hold for the live rows of %s: a deleted one makes room for the next',
			async (table, row) => {
				const first = await insertRow(dataSource, table, row);
				await expect(insertRow(dataSource, table, row)).rejects.toThrow(REFUSED);

				await softDelete(dataSource, table, first);

				await expect(insertRow(dataSource, table, row)).resolves.toEqual(expect.any(String));
			}
		);

		it('hold per closing for a balance and per plan for a class', async () => {
			const january = await insertRow(dataSource, 'stock_closing', {
				periodFrom: '2026-01-01',
				periodTo: '2026-01-31'
			});
			const february = await insertRow(dataSource, 'stock_closing', {
				periodFrom: '2026-02-01',
				periodTo: '2026-02-28'
			});
			const balance = (closingId: string) =>
				insertRow(dataSource, 'stock_closing_balance', {
					closingId,
					keyHash: 'acme-main',
					variantId: VARIANT_ID,
					quantity: 10,
					value: 50,
					unitCost: 5,
					openLayers: '[]'
				});
			await balance(january);
			await balance(february);
			await expect(balance(january)).rejects.toThrow(REFUSED);

			const plan = () =>
				insertRow(dataSource, 'cycle_count_plan', {
					warehouseId: VARIANT_ID,
					thresholds: '{"A":80,"B":95}',
					frequencyDays: '{"A":30,"B":90,"C":180}',
					tolerance: '{"A":1,"B":2,"C":5}'
				});
			const classOf = (planId: string) =>
				insertRow(dataSource, 'cycle_count_class', {
					planId,
					variantId: VARIANT_ID,
					class: 'A',
					consumptionValue: 1200,
					computedAt: '2026-01-01 00:00:00'
				});
			const main = await plan();
			await classOf(main);
			await classOf(await plan());
			await expect(classOf(main)).rejects.toThrow(REFUSED);
		});

		it('let one landed cost use a bill line, and another one once the first is cancelled', async () => {
			const billLineId = '6e000000-0000-4000-8000-0000000000b1';
			const landedCost = (number: string) =>
				insertRow(dataSource, 'landed_cost_document', {
					number,
					occurredAt: '2026-01-10 00:00:00',
					currency: 'EUR',
					totalAmount: 100
				});
			const charge = (landedCostId: string, openBillLineId: string | null) =>
				insertRow(dataSource, 'landed_cost_charge', {
					landedCostId,
					kind: 'FREIGHT',
					amount: 100,
					currency: 'EUR',
					basis: 'WEIGHT',
					billLineId: openBillLineId,
					openBillLineId
				});
			const first = await charge(await landedCost('LC-1'), billLineId);
			const second = await landedCost('LC-2');
			await charge(second, null);
			await charge(second, null);
			await expect(charge(second, billLineId)).rejects.toThrow(REFUSED);

			await dataSource.query(`UPDATE "landed_cost_charge" SET "openBillLineId" = NULL WHERE "id" = ?`, [first]);

			await expect(charge(second, billLineId)).resolves.toEqual(expect.any(String));
			const [cancelled] = await dataSource.query(`SELECT "billLineId" FROM "landed_cost_charge" WHERE "id" = ?`, [
				first
			]);
			expect(cancelled.billLineId).toBe(billLineId);
		});

		it('keep one open finding per check and subject, beside the ones that were resolved', async () => {
			const finding = (values: Record<string, unknown> = {}) =>
				insertRow(dataSource, 'stock_integrity_finding', {
					check: 'KEY_VALUE_VS_LAYERS',
					severity: 'ERROR',
					subjectKey: 'acme-main',
					firstSeenAt: '2026-01-05 10:00:00',
					lastSeenAt: '2026-01-05 10:00:00',
					...values
				});
			await finding({ status: 'RESOLVED' });
			await finding({ status: 'RESOLVED' });
			const open = await finding();
			await finding({ check: 'LEVEL_VS_LEDGER' });
			await expect(finding()).rejects.toThrow(REFUSED);

			await dataSource.query(`UPDATE "stock_integrity_finding" SET "status" = 'ACCEPTED' WHERE "id" = ?`, [open]);

			await expect(finding()).resolves.toEqual(expect.any(String));
		});
	});

	it('start a row with the values of a new draft', async () => {
		await runUp(dataSource, TABLE_MIGRATIONS);
		const closing = await insertRow(dataSource, 'stock_closing', {
			periodFrom: '2026-01-01',
			periodTo: '2026-01-31'
		});
		const landedCostId = await insertRow(dataSource, 'landed_cost_document', {
			number: 'LC-1',
			occurredAt: '2026-01-10 00:00:00',
			currency: 'EUR',
			totalAmount: 100
		});
		await insertRow(dataSource, 'landed_cost_charge', {
			landedCostId,
			kind: 'FREIGHT',
			amount: 100,
			currency: 'EUR',
			basis: 'VALUE'
		});

		expect(await dataSource.query(`SELECT "id", "status" FROM "stock_closing"`)).toEqual([
			{ id: closing, status: 'PENDING' }
		]);
		expect(await dataSource.query(`SELECT "status" FROM "landed_cost_document"`)).toEqual([{ status: 'DRAFT' }]);
		expect(await dataSource.query(`SELECT "affectsValuation" FROM "landed_cost_charge"`)).toEqual([
			{ affectsValuation: 1 }
		]);
	});

	describe('on PostgreSQL and MySQL', () => {
		it.each(['postgres', 'mysql'] as const)(
			'create the same tables on %s, and drop them again',
			async (dialect) => {
				for (const migration of TABLE_MIGRATIONS) {
					const up = await recordedUp(dialect, migration);
					const down = await recordedDown(dialect, migration);
					for (const table of tablesOf(migration)) {
						const statement = statementCreating(up, table);
						const { required, nullable } = EXPECTED_TABLES[table];
						for (const column of [...words(BASE_COLUMNS), ...words(required), ...words(nullable)]) {
							expect(statement).toMatch(new RegExp(`["\`]${column}["\`] `));
						}
						expect(down.filter((sql) => sql.includes('DROP TABLE') && sql.includes(table))).not.toEqual([]);
					}
				}
			}
		);

		it.each(['postgres', 'mysql'] as const)('name nothing %s would cut or refuse', async (dialect) => {
			const longest = { postgres: 63, mysql: 64 }[dialect];
			for (const migration of TABLE_MIGRATIONS) {
				for (const statement of await recordedUp(dialect, migration)) {
					const names = [...statement.matchAll(/(["`])([A-Za-z_]+)\1/g)].map((match) => match[2]);
					expect(names.filter((name) => name.length > longest)).toEqual([]);
				}
			}
		});

		it('keep exact decimals, 64-bit sequences and the fraction of a second', async () => {
			const postgres = await recordedUp('postgres', CreateValuationLayerTables1791000086100);
			const mysql = await recordedUp('mysql', CreateValuationLayerTables1791000086100);

			const onPostgres = statementCreating(postgres, 'stock_valuation_layer');
			expect(onPostgres).toContain('"value" numeric(20,6) NOT NULL');
			expect(onPostgres).toContain('"sequence" bigint NOT NULL');
			expect(onPostgres).toContain('"carriedForward" boolean NOT NULL DEFAULT false');
			const onMySQL = statementCreating(mysql, 'stock_valuation_layer');
			expect(onMySQL).toContain('`value` decimal(20,6) NOT NULL');
			expect(onMySQL).toContain('`occurredAt` datetime(6) NOT NULL');
			expect(onMySQL).toContain('`carriedForward` tinyint NOT NULL DEFAULT 0');
			expect(onMySQL).toContain('`explanation` longtext NULL');
		});

		it('hold a rule for some rows as a partial index on PostgreSQL and on a generated column on MySQL', async () => {
			const migration = CreateStockIntegrityAndCountPlanTables1791000086130;
			const postgres = await recordedUp('postgres', migration);
			const mysql = await recordedUp('mysql', migration);

			expect(statementCreating(postgres, 'UQ_stock_integrity_finding_open')).toBe(
				`CREATE UNIQUE INDEX "UQ_stock_integrity_finding_open" ON "stock_integrity_finding" ("organizationId", "check", "subjectKey") WHERE "status" = 'OPEN' AND "deletedAt" IS NULL`
			);
			expect(statementCreating(mysql, 'UQ_stock_integrity_finding_open')).toBe(
				'CREATE UNIQUE INDEX `UQ_stock_integrity_finding_open` ON `stock_integrity_finding` (`organizationId`, `check`, `subjectKey`, `openKey`)'
			);
			expect(statementCreating(mysql, 'stock_integrity_finding')).toContain(
				"`openKey` varchar(36) GENERATED ALWAYS AS (IF(`status` = 'OPEN' AND `deletedAt` IS NULL, '1', NULL)) STORED"
			);
			expect(statementCreating(mysql, 'cycle_count_class')).toContain(
				"`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED"
			);
		});

		it('never create a unique rule on MySQL that its missing partial index would drop', async () => {
			for (const migration of TABLE_MIGRATIONS) {
				const mysql = await recordedUp('mysql', migration);
				const rules = mysql.filter((sql) => /INDEX `UQ_/.test(sql));
				expect(rules).not.toEqual([]);
				expect(rules.filter((sql) => !sql.startsWith('CREATE UNIQUE INDEX'))).toEqual([]);
			}
		});
	});
});
