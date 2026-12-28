import { MigrationInterface, QueryRunner } from 'typeorm';
import { startProjectCostingMigration } from '../project-costing-migration-start';
import {
	AMOUNT,
	BIGINT,
	BOOLEAN,
	createTablesIfMissing,
	dropTables,
	FALSE_DEFAULT,
	INTEGER,
	IProjectCostingTable,
	numberDefault,
	PERCENT,
	TEXT,
	textDefault,
	TIMESTAMP,
	UUID,
	varchar
} from '../project-costing-tables';

export const PROJECT_TYPE_TABLE: IProjectCostingTable = {
	name: 'project_type',
	columns: [
		{ name: 'name', type: varchar(120) },
		{ name: 'description', type: TEXT, nullable: true },
		{ name: 'defaultProgressMethod', type: varchar(16), nullable: true },
		{ name: 'defaultBillingMethod', type: varchar(16), nullable: true },
		{ name: 'defaultTemplateId', type: UUID, nullable: true }
	],
	indexes: [{ name: 'IDX_project_type_template', columns: ['defaultTemplateId'] }],
	liveUniques: [{ name: 'UQ_project_type_organization_name', columns: ['organizationId', 'name'] }],
	foreignKeys: [
		{
			name: 'FK_project_type_template',
			column: 'defaultTemplateId',
			references: 'task_template',
			onDelete: 'SET NULL'
		}
	]
};

export const PROJECT_PROFILE_TABLE: IProjectCostingTable = {
	name: 'project_profile',
	columns: [
		{ name: 'priority', type: varchar(16), nullable: true },
		{ name: 'contractValue', type: AMOUNT, nullable: true },
		{ name: 'contractCurrency', type: varchar(3), nullable: true },
		{ name: 'contractSource', type: varchar(16), default: textDefault('TYPED') },
		{ name: 'progressMethod', type: varchar(16), default: textDefault('MANUAL') },
		{ name: 'manualProgress', type: PERCENT, nullable: true },
		{ name: 'progress', type: PERCENT, default: numberDefault(0) },
		{ name: 'actualStart', type: TIMESTAMP, nullable: true },
		{ name: 'actualEnd', type: TIMESTAMP, nullable: true },
		{ name: 'trackedSeconds', type: BIGINT, default: numberDefault(0) },
		{ name: 'approvedSeconds', type: BIGINT, default: numberDefault(0) },
		{ name: 'billableSeconds', type: BIGINT, default: numberDefault(0) },
		{ name: 'billedSeconds', type: BIGINT, default: numberDefault(0) },
		{ name: 'currentBaselineId', type: UUID, nullable: true },
		{ name: 'health', type: varchar(12), nullable: true },
		{ name: 'healthReasons', type: TEXT, nullable: true },
		{ name: 'version', type: INTEGER, default: numberDefault(1) },
		{ name: 'organizationProjectId', type: UUID },
		{ name: 'projectTypeId', type: UUID, nullable: true },
		{ name: 'departmentId', type: UUID, nullable: true },
		{ name: 'defaultActivityTypeId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'UQ_project_profile_project', columns: ['organizationProjectId'], unique: true },
		{ name: 'IDX_project_profile_organization_type', columns: ['organizationId', 'projectTypeId'] },
		{ name: 'IDX_project_profile_organization_health', columns: ['organizationId', 'health'] },
		{ name: 'IDX_project_profile_type', columns: ['projectTypeId'] },
		{ name: 'IDX_project_profile_department', columns: ['departmentId'] }
	],
	foreignKeys: [
		{
			name: 'FK_project_profile_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'CASCADE'
		},
		{ name: 'FK_project_profile_type', column: 'projectTypeId', references: 'project_type', onDelete: 'SET NULL' },
		{
			name: 'FK_project_profile_department',
			column: 'departmentId',
			references: 'organization_department',
			onDelete: 'SET NULL'
		}
	]
};

export const PROJECT_SALES_ORDER_LINK_TABLE: IProjectCostingTable = {
	name: 'project_sales_order_link',
	columns: [
		{ name: 'salesOrderId', type: UUID },
		{ name: 'organizationProjectId', type: UUID }
	],
	indexes: [{ name: 'IDX_project_sales_order_link_order', columns: ['salesOrderId'] }],
	liveUniques: [
		{ name: 'UQ_project_sales_order_link_project_order', columns: ['organizationProjectId', 'salesOrderId'] }
	],
	foreignKeys: [
		{
			name: 'FK_project_sales_order_link_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'CASCADE'
		}
	]
};

export const PROJECT_STAKEHOLDER_TABLE: IProjectCostingTable = {
	name: 'project_stakeholder',
	columns: [
		{ name: 'canSeeTime', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'canSeeFiles', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'receivesUpdates', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'welcomedAt', type: TIMESTAMP, nullable: true },
		{ name: 'revokedAt', type: TIMESTAMP, nullable: true },
		{ name: 'organizationProjectId', type: UUID },
		{ name: 'organizationContactId', type: UUID }
	],
	indexes: [{ name: 'IDX_project_stakeholder_contact', columns: ['organizationContactId'] }],
	liveUniques: [
		{
			name: 'UQ_project_stakeholder_project_contact',
			columns: ['organizationProjectId', 'organizationContactId']
		}
	],
	foreignKeys: [
		{
			name: 'FK_project_stakeholder_project',
			column: 'organizationProjectId',
			references: 'organization_project',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_project_stakeholder_contact',
			column: 'organizationContactId',
			references: 'organization_contact',
			onDelete: 'CASCADE'
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const PROJECT_COSTING_SETUP_TABLES: readonly IProjectCostingTable[] = [
	PROJECT_TYPE_TABLE,
	PROJECT_PROFILE_TABLE,
	PROJECT_SALES_ORDER_LINK_TABLE,
	PROJECT_STAKEHOLDER_TABLE
];

/**
 * Creates the tables a project is set up with: the project types, the profile of each project, the sales orders a
 * project carries out and the people of the client who follow it.
 *
 * Purely additive: four new, empty tables with their indexes and foreign keys; no existing table, column or row is
 * touched, and a project without a profile works as it does today. Every statement is guarded, so running `up` again
 * changes nothing. `down` drops the four tables, the dependent ones first.
 */
export class CreateProjectCostingSetupTables1791000094100 implements MigrationInterface {
	name = 'CreateProjectCostingSetupTables1791000094100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startProjectCostingMigration(queryRunner);
		await createTablesIfMissing(queryRunner, PROJECT_COSTING_SETUP_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startProjectCostingMigration(queryRunner);
		await dropTables(queryRunner, PROJECT_COSTING_SETUP_TABLES);
	}
}
