import { MigrationInterface, QueryRunner } from 'typeorm';
import { lockMigrations } from '@gauzy/core';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from '../migration-lock';
import {
	AMOUNT,
	BOOLEAN,
	createTablesIfMissing,
	dropTables,
	IValuationTable,
	liveUnique,
	RATE,
	TEXT,
	TIMESTAMP,
	UUID,
	varchar
} from '../valuation-tables';

export const LANDED_COST_DOCUMENT_TABLE: IValuationTable = {
	name: 'landed_cost_document',
	columns: [
		{ name: 'number', type: varchar(64) },
		{ name: 'status', type: varchar(16), default: 'DRAFT' },
		{ name: 'occurredAt', type: TIMESTAMP },
		{ name: 'currency', type: varchar(3) },
		{ name: 'totalAmount', type: AMOUNT },
		{ name: 'sourceDocumentType', type: varchar(64), nullable: true },
		{ name: 'sourceDocumentId', type: UUID, nullable: true },
		{ name: 'confirmedAt', type: TIMESTAMP, nullable: true },
		{ name: 'confirmedByUserId', type: UUID, nullable: true },
		{ name: 'note', type: TEXT, nullable: true }
	],
	indexes: [{ name: 'IDX_landed_cost_document_source', columns: ['sourceDocumentType', 'sourceDocumentId'] }],
	partialUniques: [liveUnique('UQ_landed_cost_document_org_number', ['organizationId', 'number'])]
};

export const LANDED_COST_TARGET_TABLE: IValuationTable = {
	name: 'landed_cost_target',
	columns: [
		{ name: 'landedCostId', type: UUID },
		{ name: 'targetType', type: varchar(32) },
		{ name: 'targetLineId', type: UUID },
		{ name: 'variantId', type: UUID },
		{ name: 'quantity', type: AMOUNT },
		{ name: 'value', type: AMOUNT },
		{ name: 'weight', type: AMOUNT, nullable: true },
		{ name: 'volume', type: AMOUNT, nullable: true },
		{ name: 'manualShare', type: AMOUNT, nullable: true }
	],
	indexes: [
		{ name: 'IDX_landed_cost_target_document', columns: ['landedCostId'] },
		{ name: 'IDX_landed_cost_target_line', columns: ['targetType', 'targetLineId'] }
	],
	foreignKeys: [
		{
			name: 'FK_landed_cost_target_document',
			column: 'landedCostId',
			references: 'landed_cost_document',
			onDelete: 'CASCADE'
		}
	]
};

export const LANDED_COST_CHARGE_TABLE: IValuationTable = {
	name: 'landed_cost_charge',
	columns: [
		{ name: 'landedCostId', type: UUID },
		{ name: 'kind', type: varchar(16) },
		{ name: 'description', type: varchar(255), nullable: true },
		{ name: 'amount', type: AMOUNT },
		{ name: 'currency', type: varchar(3) },
		{ name: 'rate', type: RATE, nullable: true },
		{ name: 'vendorId', type: UUID, nullable: true },
		{ name: 'billId', type: UUID, nullable: true },
		{ name: 'billLineId', type: UUID, nullable: true },
		{ name: 'openBillLineId', type: UUID, nullable: true },
		{ name: 'additionalCostId', type: UUID, nullable: true },
		{ name: 'basis', type: varchar(16) },
		{ name: 'affectsValuation', type: BOOLEAN, default: true }
	],
	indexes: [{ name: 'IDX_landed_cost_charge_document', columns: ['landedCostId'] }],
	// A null never competes, so a charge without a bill line and one of a cancelled landed cost are both left out.
	partialUniques: [liveUnique('UQ_landed_cost_charge_open_bill_line', ['openBillLineId'])],
	foreignKeys: [
		{
			name: 'FK_landed_cost_charge_document',
			column: 'landedCostId',
			references: 'landed_cost_document',
			onDelete: 'CASCADE'
		}
	]
};

export const LANDED_COST_ALLOCATION_TABLE: IValuationTable = {
	name: 'landed_cost_allocation',
	columns: [
		{ name: 'chargeId', type: UUID },
		{ name: 'targetId', type: UUID },
		{ name: 'amount', type: AMOUNT },
		{ name: 'layerId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'IDX_landed_cost_allocation_charge', columns: ['chargeId'] },
		{ name: 'IDX_landed_cost_allocation_target', columns: ['targetId'] }
	],
	foreignKeys: [
		{
			name: 'FK_landed_cost_allocation_charge',
			column: 'chargeId',
			references: 'landed_cost_charge',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_landed_cost_allocation_target',
			column: 'targetId',
			references: 'landed_cost_target',
			onDelete: 'CASCADE'
		}
	]
};

/** In the order they are created: a table comes after the tables its foreign keys name. */
export const LANDED_COST_TABLES: readonly IValuationTable[] = [
	LANDED_COST_DOCUMENT_TABLE,
	LANDED_COST_TARGET_TABLE,
	LANDED_COST_CHARGE_TABLE,
	LANDED_COST_ALLOCATION_TABLE
];

/** Landed cost: the document, the receipt lines it lifts, its charges and the share of each charge a line takes. */
export class CreateLandedCostTables1791000086110 implements MigrationInterface {
	name = 'CreateLandedCostTables1791000086110';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await createTablesIfMissing(queryRunner, LANDED_COST_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await dropTables(queryRunner, LANDED_COST_TABLES);
	}
}
