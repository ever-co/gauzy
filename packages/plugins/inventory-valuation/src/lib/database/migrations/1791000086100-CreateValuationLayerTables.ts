import { MigrationInterface, QueryRunner } from 'typeorm';
import { lockMigrations } from '@gauzy/core';
import { createAppendOnlyTriggersIfMissing, dropAppendOnlyFunction } from '../append-only-triggers';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from '../migration-lock';
import {
	AMOUNT,
	BIGINT,
	BOOLEAN,
	createTablesIfMissing,
	dropTables,
	INTEGER,
	IValuationTable,
	JSON_TEXT,
	liveUnique,
	TIMESTAMP,
	UUID,
	varchar
} from '../valuation-tables';

/** The valuation rule of an organization, an item group, an item or a location. */
export const STOCK_VALUATION_POLICY_TABLE: IValuationTable = {
	name: 'stock_valuation_policy',
	columns: [
		{ name: 'scope', type: varchar(16) },
		{ name: 'subjectKey', type: varchar(36) },
		{ name: 'variantId', type: UUID, nullable: true },
		{ name: 'itemGroupId', type: UUID, nullable: true },
		{ name: 'warehouseId', type: UUID, nullable: true },
		{ name: 'method', type: varchar(16), nullable: true },
		{ name: 'keyScope', type: varchar(16), nullable: true },
		{ name: 'allowNegative', type: BOOLEAN, nullable: true },
		{ name: 'allowNegativeLots', type: BOOLEAN, nullable: true }
	],
	partialUniques: [liveUnique('UQ_stock_valuation_policy_subject', ['organizationId', 'scope', 'subjectKey'])]
};

/** The dated standard costs of an item. */
export const STOCK_STANDARD_COST_TABLE: IValuationTable = {
	name: 'stock_standard_cost',
	columns: [
		{ name: 'variantId', type: UUID },
		{ name: 'unitCost', type: AMOUNT },
		{ name: 'currency', type: varchar(3) },
		{ name: 'effectiveFrom', type: TIMESTAMP },
		{ name: 'appliedAt', type: TIMESTAMP, nullable: true }
	],
	partialUniques: [
		liveUnique('UQ_stock_standard_cost_variant_from', ['organizationId', 'variantId', 'effectiveFrom'])
	]
};

/** The value and unit cost of each valuation key; its quantity is the stock level's. */
export const STOCK_VALUATION_KEY_TABLE: IValuationTable = {
	name: 'stock_valuation_key',
	columns: [
		{ name: 'keyHash', type: varchar(64) },
		{ name: 'variantId', type: UUID },
		{ name: 'warehouseId', type: UUID, nullable: true },
		{ name: 'lotId', type: UUID, nullable: true },
		{ name: 'serialUnitId', type: UUID, nullable: true },
		{ name: 'dimensionSetId', type: UUID, nullable: true },
		{ name: 'value', type: AMOUNT },
		{ name: 'unitCost', type: AMOUNT },
		{ name: 'lastOccurredAt', type: TIMESTAMP, nullable: true },
		{ name: 'lastSequence', type: BIGINT, nullable: true },
		{ name: 'recalculateFrom', type: TIMESTAMP, nullable: true },
		{ name: 'version', type: INTEGER, default: 1 }
	],
	indexes: [{ name: 'UQ_stock_valuation_key_org_hash', columns: ['organizationId', 'keyHash'], unique: true }]
};

/** The value of each movement for each valuation key it touched, and every correction appended to it. */
export const STOCK_VALUATION_LAYER_TABLE: IValuationTable = {
	name: 'stock_valuation_layer',
	columns: [
		{ name: 'kind', type: varchar(16) },
		{ name: 'movementId', type: UUID, nullable: true },
		{ name: 'movementKey', type: varchar(104), nullable: true },
		{ name: 'keyHash', type: varchar(64) },
		{ name: 'variantId', type: UUID },
		{ name: 'warehouseId', type: UUID, nullable: true },
		{ name: 'lotId', type: UUID, nullable: true },
		{ name: 'serialUnitId', type: UUID, nullable: true },
		{ name: 'dimensionSetId', type: UUID, nullable: true },
		{ name: 'occurredAt', type: TIMESTAMP },
		{ name: 'sequence', type: BIGINT },
		{ name: 'quantity', type: AMOUNT },
		{ name: 'unitCost', type: AMOUNT },
		{ name: 'value', type: AMOUNT },
		{ name: 'currency', type: varchar(3) },
		{ name: 'keyValueAfter', type: AMOUNT },
		{ name: 'keyUnitCostAfter', type: AMOUNT },
		{ name: 'documentType', type: varchar(64), nullable: true },
		{ name: 'documentId', type: UUID, nullable: true },
		{ name: 'documentLineId', type: UUID, nullable: true },
		{ name: 'correctsLayerId', type: UUID, nullable: true },
		{ name: 'operationId', type: UUID, nullable: true },
		{ name: 'landedCostId', type: UUID, nullable: true },
		{ name: 'carriedForward', type: BOOLEAN, default: false },
		{ name: 'postingState', type: varchar(16), default: 'NOT_POSTED' },
		{ name: 'explanation', type: JSON_TEXT, nullable: true }
	],
	indexes: [
		// Null on every layer but a movement's, and no dialect compares nulls, so one plain rule holds on all three.
		{ name: 'UQ_stock_valuation_layer_movement_key', columns: ['movementKey'], unique: true },
		{ name: 'IDX_stock_valuation_layer_movement', columns: ['movementId'] },
		{ name: 'IDX_stock_valuation_layer_key_order', columns: ['keyHash', 'occurredAt', 'sequence'] },
		{ name: 'IDX_stock_valuation_layer_document', columns: ['documentType', 'documentId'] },
		{ name: 'IDX_stock_valuation_layer_org_occurred', columns: ['organizationId', 'occurredAt'] }
	]
};

/** The incoming layers each outflow consumed. */
export const STOCK_LAYER_CONSUMPTION_TABLE: IValuationTable = {
	name: 'stock_layer_consumption',
	columns: [
		{ name: 'outLayerId', type: UUID },
		{ name: 'inLayerId', type: UUID },
		{ name: 'quantity', type: AMOUNT },
		{ name: 'unitCost', type: AMOUNT },
		{ name: 'value', type: AMOUNT }
	],
	indexes: [
		{ name: 'IDX_stock_layer_consumption_out', columns: ['outLayerId'] },
		{ name: 'IDX_stock_layer_consumption_in', columns: ['inLayerId'] }
	],
	foreignKeys: [
		{
			name: 'FK_stock_layer_consumption_out',
			column: 'outLayerId',
			references: 'stock_valuation_layer',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_stock_layer_consumption_in',
			column: 'inLayerId',
			references: 'stock_valuation_layer',
			onDelete: 'CASCADE'
		}
	]
};

/** What is left of each incoming layer: the open-layer queue, derived from the two tables above and updated in place. */
export const STOCK_LAYER_REMAINING_TABLE: IValuationTable = {
	name: 'stock_layer_remaining',
	columns: [
		{ name: 'inLayerId', type: UUID },
		{ name: 'keyHash', type: varchar(64) },
		{ name: 'occurredAt', type: TIMESTAMP },
		{ name: 'sequence', type: BIGINT },
		{ name: 'remainingQuantity', type: AMOUNT },
		{ name: 'remainingValue', type: AMOUNT },
		{ name: 'version', type: INTEGER, default: 1 }
	],
	indexes: [
		{ name: 'UQ_stock_layer_remaining_layer', columns: ['inLayerId'], unique: true },
		{ name: 'IDX_stock_layer_remaining_key_order', columns: ['keyHash', 'occurredAt', 'sequence'] }
	],
	foreignKeys: [
		{
			name: 'FK_stock_layer_remaining_layer',
			column: 'inLayerId',
			references: 'stock_valuation_layer',
			onDelete: 'CASCADE'
		}
	]
};

/** In the order they are created: a table comes after the tables its foreign keys name. */
export const VALUATION_LAYER_TABLES: readonly IValuationTable[] = [
	STOCK_VALUATION_POLICY_TABLE,
	STOCK_STANDARD_COST_TABLE,
	STOCK_VALUATION_KEY_TABLE,
	STOCK_VALUATION_LAYER_TABLE,
	STOCK_LAYER_CONSUMPTION_TABLE,
	STOCK_LAYER_REMAINING_TABLE
];

/** The tables a row never changes in: a correction is a new layer. */
export const APPEND_ONLY_TABLES: readonly string[] = [
	STOCK_VALUATION_LAYER_TABLE.name,
	STOCK_LAYER_CONSUMPTION_TABLE.name
];

/**
 * The valuation ledger: policies, dated standard costs, the value of each key, its layers with the layers each
 * outflow consumed, and what is left of the incoming ones. Layers and consumptions are append-only; the database
 * refuses a change to either. Nothing is written into the tables here: a tenant gets its opening layers when it
 * switches valuation on.
 */
export class CreateValuationLayerTables1791000086100 implements MigrationInterface {
	name = 'CreateValuationLayerTables1791000086100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await createTablesIfMissing(queryRunner, VALUATION_LAYER_TABLES);
		await createAppendOnlyTriggersIfMissing(queryRunner, APPEND_ONLY_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await dropTables(queryRunner, VALUATION_LAYER_TABLES);
		await dropAppendOnlyFunction(queryRunner);
	}
}
