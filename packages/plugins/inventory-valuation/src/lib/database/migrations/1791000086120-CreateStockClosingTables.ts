import { MigrationInterface, QueryRunner } from 'typeorm';
import { lockMigrations } from '@gauzy/core';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from '../migration-lock';
import {
	AMOUNT,
	createTablesIfMissing,
	DATE,
	dropTables,
	INTEGER,
	IValuationTable,
	JSON_TEXT,
	liveUnique,
	TIMESTAMP,
	UUID,
	varchar
} from '../valuation-tables';

export const STOCK_CLOSING_TABLE: IValuationTable = {
	name: 'stock_closing',
	columns: [
		{ name: 'periodFrom', type: DATE },
		{ name: 'periodTo', type: DATE },
		{ name: 'previousClosingId', type: UUID, nullable: true },
		{ name: 'status', type: varchar(16), default: 'PENDING' },
		{ name: 'operationId', type: UUID, nullable: true },
		{ name: 'keyCount', type: INTEGER, nullable: true },
		{ name: 'totalValue', type: AMOUNT, nullable: true },
		{ name: 'ledgerDifference', type: AMOUNT, nullable: true }
	],
	partialUniques: [liveUnique('UQ_stock_closing_org_period_to', ['organizationId', 'periodTo'])]
};

export const STOCK_CLOSING_BALANCE_TABLE: IValuationTable = {
	name: 'stock_closing_balance',
	columns: [
		{ name: 'closingId', type: UUID },
		{ name: 'keyHash', type: varchar(64) },
		{ name: 'variantId', type: UUID },
		{ name: 'warehouseId', type: UUID, nullable: true },
		{ name: 'lotId', type: UUID, nullable: true },
		{ name: 'dimensionSetId', type: UUID, nullable: true },
		{ name: 'quantity', type: AMOUNT },
		{ name: 'value', type: AMOUNT },
		{ name: 'unitCost', type: AMOUNT },
		{ name: 'openLayers', type: JSON_TEXT }
	],
	partialUniques: [liveUnique('UQ_stock_closing_balance_key', ['closingId', 'keyHash'])],
	foreignKeys: [
		{
			name: 'FK_stock_closing_balance_closing',
			column: 'closingId',
			references: 'stock_closing',
			onDelete: 'CASCADE'
		}
	]
};

/** A reset names its key by the hash: two keys may differ only by serial unit or dimension set. */
export const STOCK_VALUE_RESET_TABLE: IValuationTable = {
	name: 'stock_value_reset',
	columns: [
		{ name: 'number', type: varchar(64) },
		{ name: 'keyHash', type: varchar(64) },
		{ name: 'variantId', type: UUID },
		{ name: 'warehouseId', type: UUID, nullable: true },
		{ name: 'lotId', type: UUID, nullable: true },
		{ name: 'serialUnitId', type: UUID, nullable: true },
		{ name: 'dimensionSetId', type: UUID, nullable: true },
		{ name: 'effectiveAt', type: TIMESTAMP },
		{ name: 'currentValue', type: AMOUNT },
		{ name: 'expectedValue', type: AMOUNT },
		{ name: 'status', type: varchar(16), default: 'DRAFT' },
		{ name: 'findingId', type: UUID, nullable: true }
	],
	indexes: [
		{
			name: 'IDX_stock_value_reset_org_item_effective',
			columns: ['organizationId', 'variantId', 'warehouseId', 'effectiveAt']
		}
	]
};

/** In the order they are created: a table comes after the tables its foreign keys name. */
export const STOCK_CLOSING_TABLES: readonly IValuationTable[] = [
	STOCK_CLOSING_TABLE,
	STOCK_CLOSING_BALANCE_TABLE,
	STOCK_VALUE_RESET_TABLE
];

/** Stock closings with the balance of every key at the period end, and dated value resets. */
export class CreateStockClosingTables1791000086120 implements MigrationInterface {
	name = 'CreateStockClosingTables1791000086120';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await createTablesIfMissing(queryRunner, STOCK_CLOSING_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await dropTables(queryRunner, STOCK_CLOSING_TABLES);
	}
}
