import { MigrationInterface, QueryRunner } from 'typeorm';
import { startPerformanceReviewsMigration } from '../performance-reviews-migration-start';
import {
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	decimal,
	dropTables,
	enumDefault,
	FALSE_DEFAULT,
	IPerformanceTableSpec,
	JSON_DATA,
	TEXT,
	TIMESTAMP,
	UUID,
	varchar
} from '../performance-reviews-tables';

/**
 * What a goal carries for performance management: one row for a goal that has any. `reviewCycleId` names the cycle the
 * goal counts in; the cycles have no table yet, so nothing checks it here.
 */
export const GOAL_PERFORMANCE_TABLE: IPerformanceTableSpec = {
	name: 'goal_performance',
	columns: [
		{ name: 'goalId', type: UUID },
		{ name: 'focusAreaId', type: UUID, nullable: true },
		{ name: 'reviewCycleId', type: UUID, nullable: true },
		{ name: 'state', type: varchar(16), default: enumDefault('NOT_STARTED') },
		{ name: 'startDate', type: DATE, nullable: true },
		{ name: 'inAlignmentCycle', type: BOOLEAN, default: FALSE_DEFAULT }
	],
	indexes: [
		{
			name: 'IDX_goal_performance_org_cycle_focus_area',
			columns: ['organizationId', 'reviewCycleId', 'focusAreaId']
		},
		{ name: 'IDX_goal_performance_focus_area', columns: ['focusAreaId'] }
	],
	liveUniques: [{ name: 'UQ_goal_performance_goal', columns: ['goalId'] }],
	foreignKeys: [
		{ name: 'FK_goal_performance_goal', column: 'goalId', references: 'goal', onDelete: 'CASCADE' },
		{
			name: 'FK_goal_performance_focus_area',
			column: 'focusAreaId',
			references: 'focus_area',
			onDelete: 'SET NULL'
		}
	]
};

/** The key results that follow the goals aligned to them. */
export const KEY_RESULT_ROLLUP_TABLE: IPerformanceTableSpec = {
	name: 'key_result_rollup',
	columns: [
		{ name: 'keyResultId', type: UUID },
		{ name: 'mode', type: varchar(16) },
		{ name: 'lastComputedAt', type: TIMESTAMP, nullable: true }
	],
	liveUniques: [{ name: 'UQ_key_result_rollup_key_result', columns: ['keyResultId'] }],
	foreignKeys: [
		{
			name: 'FK_key_result_rollup_key_result',
			column: 'keyResultId',
			references: 'key_result',
			onDelete: 'CASCADE'
		}
	]
};

/**
 * The key results and indicators that follow a measure of tracked work. A row is bound to one of the two, so the
 * other is null (null-exempt: keyResultId, kpiId).
 */
export const KEY_RESULT_METRIC_TABLE: IPerformanceTableSpec = {
	name: 'key_result_metric',
	columns: [
		{ name: 'keyResultId', type: UUID, nullable: true },
		{ name: 'kpiId', type: UUID, nullable: true },
		{ name: 'metric', type: varchar(32) },
		{ name: 'filter', type: JSON_DATA, nullable: true },
		{ name: 'reportDefinitionKey', type: varchar(64), nullable: true },
		{ name: 'measureKey', type: varchar(64), nullable: true },
		{ name: 'fromDate', type: DATE, nullable: true },
		{ name: 'toDate', type: DATE, nullable: true },
		{ name: 'lastValue', type: decimal(20, 6), nullable: true },
		{ name: 'lastRefreshedAt', type: TIMESTAMP, nullable: true },
		{ name: 'status', type: varchar(24), default: enumDefault('OK') },
		{ name: 'error', type: TEXT, nullable: true }
	],
	indexes: [
		{ name: 'IDX_key_result_metric_org_metric', columns: ['organizationId', 'metric'] },
		{ name: 'IDX_key_result_metric_status', columns: ['status'] }
	],
	liveUniques: [
		{ name: 'UQ_key_result_metric_key_result', columns: ['keyResultId'], exemptWhenNull: ['keyResultId'] },
		{ name: 'UQ_key_result_metric_kpi', columns: ['kpiId'], exemptWhenNull: ['kpiId'] }
	],
	foreignKeys: [
		{
			name: 'FK_key_result_metric_key_result',
			column: 'keyResultId',
			references: 'key_result',
			onDelete: 'CASCADE'
		},
		{ name: 'FK_key_result_metric_kpi', column: 'kpiId', references: 'goal_kpi', onDelete: 'CASCADE' }
	]
};

/** The tables of this migration. */
export const GOAL_PERFORMANCE_TABLES: readonly IPerformanceTableSpec[] = [
	GOAL_PERFORMANCE_TABLE,
	KEY_RESULT_ROLLUP_TABLE,
	KEY_RESULT_METRIC_TABLE
];

/**
 * Creates the tables that hold what goals and key results carry for performance management. The goal, key result and
 * indicator tables do not change; a side row goes away with the record it belongs to. Running it again changes
 * nothing.
 */
export class CreateGoalPerformanceTables1791000027110 implements MigrationInterface {
	name = 'CreateGoalPerformanceTables1791000027110';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startPerformanceReviewsMigration(queryRunner);
		await createTablesIfMissing(queryRunner, GOAL_PERFORMANCE_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startPerformanceReviewsMigration(queryRunner);
		await dropTables(queryRunner, GOAL_PERFORMANCE_TABLES);
	}
}
