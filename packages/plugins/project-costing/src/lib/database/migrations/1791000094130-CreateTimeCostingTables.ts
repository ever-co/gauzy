import { MigrationInterface, QueryRunner } from 'typeorm';
import { startProjectCostingMigration } from '../project-costing-migration-start';
import {
	AMOUNT,
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	EXCHANGE_RATE,
	FALSE_DEFAULT,
	INTEGER,
	IProjectCostingTable,
	MULTIPLIER,
	numberDefault,
	TEXT,
	textDefault,
	TIMESTAMP,
	TRUE_DEFAULT,
	UUID,
	varchar
} from '../project-costing-tables';

export const WORK_ACTIVITY_TYPE_TABLE: IProjectCostingTable = {
	name: 'work_activity_type',
	columns: [
		{ name: 'name', type: varchar(120) },
		{ name: 'code', type: varchar(32), nullable: true },
		{ name: 'isBillable', type: BOOLEAN, default: TRUE_DEFAULT },
		{ name: 'isProductive', type: BOOLEAN, default: TRUE_DEFAULT },
		{ name: 'costRate', type: AMOUNT, nullable: true },
		{ name: 'billRate', type: AMOUNT, nullable: true },
		{ name: 'currency', type: varchar(3), nullable: true },
		{ name: 'isDefault', type: BOOLEAN, default: FALSE_DEFAULT }
	],
	liveUniques: [{ name: 'UQ_work_activity_type_organization_name', columns: ['organizationId', 'name'] }]
};

/**
 * A card goes with whatever its scope names: a null in the scope matches anyone, so emptying it would turn the rate of
 * one person, project or client into the rate of every one.
 */
export const RATE_CARD_TABLE: IProjectCostingTable = {
	name: 'rate_card',
	columns: [
		{ name: 'costRate', type: AMOUNT, nullable: true },
		{ name: 'billRate', type: AMOUNT, nullable: true },
		{ name: 'payRate', type: AMOUNT, nullable: true },
		{ name: 'currency', type: varchar(3) },
		{ name: 'effectiveFrom', type: DATE },
		{ name: 'note', type: TEXT, nullable: true },
		{ name: 'scopeKey', type: varchar(200) },
		{ name: 'employeeId', type: UUID, nullable: true },
		{ name: 'employeeLevelId', type: UUID, nullable: true },
		{ name: 'workActivityTypeId', type: UUID, nullable: true },
		{ name: 'organizationProjectId', type: UUID, nullable: true },
		{ name: 'organizationContactId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'IDX_rate_card_employee_from', columns: ['employeeId', 'effectiveFrom'] },
		{ name: 'IDX_rate_card_employee_level', columns: ['employeeLevelId'] },
		{ name: 'IDX_rate_card_work_activity_type', columns: ['workActivityTypeId'] },
		{ name: 'IDX_rate_card_project', columns: ['organizationProjectId'] },
		{ name: 'IDX_rate_card_contact', columns: ['organizationContactId'] }
	],
	liveUniques: [
		{
			name: 'UQ_rate_card_organization_scope_from',
			columns: ['organizationId', 'scopeKey', 'effectiveFrom']
		}
	],
	foreignKeys: [
		{ name: 'FK_rate_card_employee', column: 'employeeId', references: 'employee', onDelete: 'CASCADE' },
		{
			name: 'FK_rate_card_employee_level',
			column: 'employeeLevelId',
			references: 'employee_level',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_rate_card_work_activity_type',
			column: 'workActivityTypeId',
			references: 'work_activity_type',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_rate_card_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_rate_card_contact',
			column: 'organizationContactId',
			references: 'organization_contact',
			onDelete: 'CASCADE'
		}
	]
};

export const TIME_LOG_COST_TABLE: IProjectCostingTable = {
	name: 'time_log_cost',
	columns: [
		{ name: 'logDate', type: DATE },
		{ name: 'activitySource', type: varchar(16), nullable: true },
		{ name: 'seconds', type: INTEGER, default: numberDefault(0) },
		{ name: 'billingSeconds', type: INTEGER, nullable: true },
		{ name: 'billingReason', type: TEXT, nullable: true },
		{ name: 'costRate', type: AMOUNT, default: numberDefault(0) },
		{ name: 'costCurrency', type: varchar(3) },
		{ name: 'costRateToOrg', type: EXCHANGE_RATE, default: numberDefault(1) },
		{ name: 'costAmount', type: AMOUNT, default: numberDefault(0) },
		{ name: 'costSource', type: varchar(24), default: textDefault('NONE') },
		{ name: 'billRateOverride', type: AMOUNT, nullable: true },
		{ name: 'billSource', type: varchar(24), nullable: true },
		{ name: 'overtimeMultiplier', type: MULTIPLIER, nullable: true },
		{ name: 'approvalState', type: varchar(12), default: textDefault('OPEN') },
		{ name: 'recostedAt', type: TIMESTAMP, nullable: true },
		{ name: 'version', type: INTEGER, default: numberDefault(1) },
		{ name: 'timeLogId', type: UUID },
		{ name: 'employeeId', type: UUID, nullable: true },
		{ name: 'organizationProjectId', type: UUID, nullable: true },
		{ name: 'taskId', type: UUID, nullable: true },
		{ name: 'timesheetId', type: UUID, nullable: true },
		{ name: 'workActivityTypeId', type: UUID, nullable: true },
		{ name: 'rateCardId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'UQ_time_log_cost_time_log', columns: ['timeLogId'], unique: true },
		{ name: 'IDX_time_log_cost_project_date', columns: ['organizationProjectId', 'logDate'] },
		{ name: 'IDX_time_log_cost_employee_date', columns: ['employeeId', 'logDate'] },
		{ name: 'IDX_time_log_cost_timesheet', columns: ['timesheetId'] },
		{ name: 'IDX_time_log_cost_organization_source', columns: ['organizationId', 'costSource'] },
		{ name: 'IDX_time_log_cost_task', columns: ['taskId'] },
		{ name: 'IDX_time_log_cost_work_activity_type', columns: ['workActivityTypeId'] },
		{ name: 'IDX_time_log_cost_rate_card', columns: ['rateCardId'] }
	],
	foreignKeys: [
		{ name: 'FK_time_log_cost_time_log', column: 'timeLogId', references: 'time_log', onDelete: 'CASCADE' },
		{ name: 'FK_time_log_cost_employee', column: 'employeeId', references: 'employee', onDelete: 'CASCADE' },
		{
			name: 'FK_time_log_cost_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'SET NULL'
		},
		{ name: 'FK_time_log_cost_task', column: 'taskId', references: 'task', onDelete: 'SET NULL' },
		{ name: 'FK_time_log_cost_timesheet', column: 'timesheetId', references: 'timesheet', onDelete: 'SET NULL' },
		{
			name: 'FK_time_log_cost_work_activity_type',
			column: 'workActivityTypeId',
			references: 'work_activity_type',
			onDelete: 'SET NULL'
		},
		{ name: 'FK_time_log_cost_rate_card', column: 'rateCardId', references: 'rate_card', onDelete: 'SET NULL' }
	]
};

export const TIMESHEET_PORTION_TABLE: IProjectCostingTable = {
	name: 'timesheet_portion',
	columns: [
		{ name: 'projectKey', type: varchar(40) },
		{ name: 'seconds', type: INTEGER, default: numberDefault(0) },
		{ name: 'state', type: varchar(16), default: textDefault('PENDING') },
		{ name: 'approvalRef', type: varchar(64), nullable: true },
		{ name: 'approverUserIds', type: TEXT, nullable: true },
		{ name: 'decidedById', type: UUID, nullable: true },
		{ name: 'decidedAt', type: TIMESTAMP, nullable: true },
		{ name: 'comment', type: TEXT, nullable: true },
		{ name: 'overrideBy', type: varchar(24), default: textDefault('NONE') },
		{ name: 'version', type: INTEGER, default: numberDefault(1) },
		{ name: 'timesheetId', type: UUID },
		{ name: 'organizationProjectId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'UQ_timesheet_portion_timesheet_project', columns: ['timesheetId', 'projectKey'], unique: true },
		{ name: 'IDX_timesheet_portion_organization_state', columns: ['organizationId', 'state'] },
		{ name: 'IDX_timesheet_portion_project', columns: ['organizationProjectId'] }
	],
	foreignKeys: [
		{ name: 'FK_timesheet_portion_timesheet', column: 'timesheetId', references: 'timesheet', onDelete: 'CASCADE' },
		{
			name: 'FK_timesheet_portion_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'SET NULL'
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const TIME_COSTING_TABLES: readonly IProjectCostingTable[] = [
	WORK_ACTIVITY_TYPE_TABLE,
	RATE_CARD_TABLE,
	TIME_LOG_COST_TABLE,
	TIMESHEET_PORTION_TABLE
];

/**
 * Creates the tables the cost of time is kept in: the activity types, the rate cards, what each time log cost, and the
 * part of a submitted timesheet each project approves.
 *
 * Purely additive: four new, empty tables with their indexes and foreign keys; no existing time log, timesheet or rate
 * is touched. Every statement is guarded, so running `up` again changes nothing. `down` drops the four tables, the
 * dependent ones first.
 */
export class CreateTimeCostingTables1791000094130 implements MigrationInterface {
	name = 'CreateTimeCostingTables1791000094130';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startProjectCostingMigration(queryRunner);
		await createTablesIfMissing(queryRunner, TIME_COSTING_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startProjectCostingMigration(queryRunner);
		await dropTables(queryRunner, TIME_COSTING_TABLES);
	}
}
