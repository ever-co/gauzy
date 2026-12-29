import { MigrationInterface, QueryRunner } from 'typeorm';
import { lockMigrations } from '@gauzy/core';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from '../migration-lock';
import {
	AMOUNT,
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	IValuationTable,
	JSON_TEXT,
	liveUnique,
	TIMESTAMP,
	UUID,
	varchar
} from '../valuation-tables';

/** One open finding per check and subject; a resolved or accepted one stays beside the next that opens. */
export const STOCK_INTEGRITY_FINDING_TABLE: IValuationTable = {
	name: 'stock_integrity_finding',
	columns: [
		{ name: 'check', type: varchar(48) },
		{ name: 'severity', type: varchar(8) },
		{ name: 'subjectKey', type: varchar(160) },
		{ name: 'variantId', type: UUID, nullable: true },
		{ name: 'warehouseId', type: UUID, nullable: true },
		{ name: 'lotId', type: UUID, nullable: true },
		{ name: 'documentType', type: varchar(64), nullable: true },
		{ name: 'documentId', type: UUID, nullable: true },
		{ name: 'expected', type: AMOUNT, nullable: true },
		{ name: 'actual', type: AMOUNT, nullable: true },
		{ name: 'difference', type: AMOUNT, nullable: true },
		{ name: 'firstSeenAt', type: TIMESTAMP },
		{ name: 'lastSeenAt', type: TIMESTAMP },
		{ name: 'status', type: varchar(16), default: 'OPEN' },
		{ name: 'jobExecutionId', type: UUID, nullable: true },
		{ name: 'operationId', type: UUID, nullable: true },
		{ name: 'proposal', type: JSON_TEXT, nullable: true },
		{ name: 'aiRunId', type: UUID, nullable: true },
		{ name: 'resolvedByType', type: varchar(16), nullable: true },
		{ name: 'resolvedById', type: UUID, nullable: true }
	],
	indexes: [{ name: 'IDX_stock_integrity_finding_org_status', columns: ['organizationId', 'status'] }],
	partialUniques: [
		{
			name: 'UQ_stock_integrity_finding_open',
			columns: ['organizationId', 'check', 'subjectKey'],
			where: `"status" = 'OPEN' AND "deletedAt" IS NULL`,
			mysqlKey: { name: 'openKey', expression: "IF(`status` = 'OPEN' AND `deletedAt` IS NULL, '1', NULL)" }
		}
	]
};

export const CYCLE_COUNT_PLAN_TABLE: IValuationTable = {
	name: 'cycle_count_plan',
	columns: [
		{ name: 'warehouseId', type: UUID },
		{ name: 'thresholds', type: JSON_TEXT },
		{ name: 'frequencyDays', type: JSON_TEXT },
		{ name: 'tolerance', type: JSON_TEXT },
		{ name: 'blind', type: BOOLEAN, default: true },
		{ name: 'lastRunAt', type: TIMESTAMP, nullable: true }
	],
	indexes: [{ name: 'IDX_cycle_count_plan_org_warehouse', columns: ['organizationId', 'warehouseId'] }]
};

export const CYCLE_COUNT_CLASS_TABLE: IValuationTable = {
	name: 'cycle_count_class',
	columns: [
		{ name: 'planId', type: UUID },
		{ name: 'variantId', type: UUID },
		{ name: 'class', type: varchar(1) },
		{ name: 'consumptionValue', type: AMOUNT },
		{ name: 'computedAt', type: TIMESTAMP },
		{ name: 'nextCountDue', type: DATE, nullable: true }
	],
	partialUniques: [liveUnique('UQ_cycle_count_class_plan_variant', ['planId', 'variantId'])],
	foreignKeys: [
		{
			name: 'FK_cycle_count_class_plan',
			column: 'planId',
			references: 'cycle_count_plan',
			onDelete: 'CASCADE'
		}
	]
};

/** In the order they are created: a table comes after the tables its foreign keys name. */
export const STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES: readonly IValuationTable[] = [
	STOCK_INTEGRITY_FINDING_TABLE,
	CYCLE_COUNT_PLAN_TABLE,
	CYCLE_COUNT_CLASS_TABLE
];

/** What the integrity checks found, and the cycle count plans with the class each item holds in them. */
export class CreateStockIntegrityAndCountPlanTables1791000086130 implements MigrationInterface {
	name = 'CreateStockIntegrityAndCountPlanTables1791000086130';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await createTablesIfMissing(queryRunner, STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		await dropTables(queryRunner, STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES);
	}
}
