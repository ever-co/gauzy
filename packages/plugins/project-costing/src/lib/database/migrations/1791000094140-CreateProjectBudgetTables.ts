import { MigrationInterface, QueryRunner } from 'typeorm';
import { startProjectCostingMigration } from '../project-costing-migration-start';
import {
	AMOUNT,
	createTablesIfMissing,
	dropTables,
	HOURS,
	INTEGER,
	IProjectCostingTable,
	numberDefault,
	TEXT,
	textDefault,
	TIMESTAMP,
	UUID,
	varchar
} from '../project-costing-tables';

/**
 * The version ids carry no foreign key: a version names its budget, so neither row could be written first.
 */
export const PROJECT_BUDGET_TABLE: IProjectCostingTable = {
	name: 'project_budget',
	columns: [
		{ name: 'organizationProjectId', type: UUID },
		{ name: 'currentVersionId', type: UUID, nullable: true },
		{ name: 'approvedVersionId', type: UUID, nullable: true }
	],
	liveUniques: [{ name: 'UQ_project_budget_project', columns: ['organizationProjectId'] }],
	foreignKeys: [
		{
			name: 'FK_project_budget_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'CASCADE'
		}
	]
};

export const PROJECT_BUDGET_VERSION_TABLE: IProjectCostingTable = {
	name: 'project_budget_version',
	columns: [
		{ name: 'version', type: INTEGER },
		{ name: 'state', type: varchar(16), default: textDefault('DRAFT') },
		{ name: 'reason', type: TEXT, nullable: true },
		{ name: 'approvalRef', type: varchar(64), nullable: true },
		{ name: 'submittedAt', type: TIMESTAMP, nullable: true },
		{ name: 'approvedAt', type: TIMESTAMP, nullable: true },
		{ name: 'approvedById', type: UUID, nullable: true },
		{ name: 'totalCost', type: AMOUNT, default: numberDefault(0) },
		{ name: 'totalRevenue', type: AMOUNT, default: numberDefault(0) },
		{ name: 'totalHours', type: HOURS, default: numberDefault(0) },
		{ name: 'currency', type: varchar(3) },
		{ name: 'budgetId', type: UUID }
	],
	indexes: [{ name: 'UQ_project_budget_version_budget_version', columns: ['budgetId', 'version'], unique: true }],
	foreignKeys: [
		{
			name: 'FK_project_budget_version_budget',
			column: 'budgetId',
			references: 'project_budget',
			onDelete: 'CASCADE'
		}
	]
};

export const PROJECT_BUDGET_LINE_TABLE: IProjectCostingTable = {
	name: 'project_budget_line',
	columns: [
		{ name: 'lineKey', type: varchar(64) },
		{ name: 'kind', type: varchar(16) },
		{ name: 'description', type: TEXT, nullable: true },
		{ name: 'hours', type: HOURS, nullable: true },
		{ name: 'amount', type: AMOUNT, nullable: true },
		{ name: 'spread', type: TEXT, nullable: true },
		{ name: 'notifiedThresholds', type: TEXT, nullable: true },
		{ name: 'versionId', type: UUID },
		{ name: 'workActivityTypeId', type: UUID, nullable: true },
		{ name: 'employeeLevelId', type: UUID, nullable: true },
		{ name: 'moduleId', type: UUID, nullable: true },
		{ name: 'expenseCategoryId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'UQ_project_budget_line_version_line', columns: ['versionId', 'lineKey'], unique: true },
		{ name: 'IDX_project_budget_line_work_activity_type', columns: ['workActivityTypeId'] },
		{ name: 'IDX_project_budget_line_employee_level', columns: ['employeeLevelId'] },
		{ name: 'IDX_project_budget_line_module', columns: ['moduleId'] },
		{ name: 'IDX_project_budget_line_expense_category', columns: ['expenseCategoryId'] }
	],
	foreignKeys: [
		{
			name: 'FK_project_budget_line_version',
			column: 'versionId',
			references: 'project_budget_version',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_project_budget_line_work_activity_type',
			column: 'workActivityTypeId',
			references: 'work_activity_type',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_project_budget_line_employee_level',
			column: 'employeeLevelId',
			references: 'employee_level',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_project_budget_line_module',
			column: 'moduleId',
			references: 'organization_project_module',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_project_budget_line_expense_category',
			column: 'expenseCategoryId',
			references: 'expense_category',
			onDelete: 'SET NULL'
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const PROJECT_BUDGET_TABLES: readonly IProjectCostingTable[] = [
	PROJECT_BUDGET_TABLE,
	PROJECT_BUDGET_VERSION_TABLE,
	PROJECT_BUDGET_LINE_TABLE
];

/**
 * Creates the tables project budgets are kept in: the budget of a project, its versions and their lines.
 *
 * Purely additive: three new, empty tables with their indexes and foreign keys; the budget a project carries today
 * stays on the project, untouched. Every statement is guarded, so running `up` again changes nothing. `down` drops the
 * three tables, the dependent ones first.
 */
export class CreateProjectBudgetTables1791000094140 implements MigrationInterface {
	name = 'CreateProjectBudgetTables1791000094140';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startProjectCostingMigration(queryRunner);
		await createTablesIfMissing(queryRunner, PROJECT_BUDGET_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startProjectCostingMigration(queryRunner);
		await dropTables(queryRunner, PROJECT_BUDGET_TABLES);
	}
}
