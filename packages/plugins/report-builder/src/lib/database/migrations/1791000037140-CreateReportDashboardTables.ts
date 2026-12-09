import { MigrationInterface, QueryRunner } from 'typeorm';
import { startReportBuilderMigration } from '../report-builder-migration-start';
import {
	createReportBuilderTable,
	dropReportBuilderTables,
	flagColumn,
	idColumn,
	integerColumn,
	IReportBuilderTable,
	textColumn,
	varcharColumn
} from '../report-builder-tables';

/** What the report builder adds to an existing dashboard: its filter bar, cross-filter, refresh and template. */
const REPORT_DASHBOARD_SETTING: IReportBuilderTable = {
	table: 'report_dashboard_setting',
	prefix: 'report_dashboard_setting',
	columns: [
		{ name: 'dashboardId', type: idColumn(true) },
		{ name: 'filterBar', type: textColumn(false) },
		{ name: 'crossFilter', type: flagColumn() },
		{ name: 'refreshSeconds', type: integerColumn(false) },
		{ name: 'templateKey', type: varcharColumn(96, false) },
		{ name: 'templateVersion', type: integerColumn(false) },
		{ name: 'wallDisplay', type: flagColumn() }
	],
	indexes: [{ name: 'UQ_report_dashboard_setting_dashboard', columns: ['dashboardId'], unique: true }],
	foreignKeys: [
		{
			name: 'FK_report_dashboard_setting_dashboard',
			column: 'dashboardId',
			references: 'dashboard',
			onDelete: 'CASCADE'
		}
	]
};

/** A reader's own arrangement of a shared dashboard (too large for the user's interface preferences). */
const REPORT_DASHBOARD_USER_LAYOUT: IReportBuilderTable = {
	table: 'report_dashboard_user_layout',
	prefix: 'report_dashboard_user_layout',
	columns: [
		{ name: 'dashboardId', type: idColumn(true) },
		{ name: 'userId', type: idColumn(true) },
		{ name: 'hiddenWidgetIds', type: textColumn(false) },
		{ name: 'positions', type: textColumn(false) }
	],
	indexes: [{ name: 'UQ_report_dashboard_user_layout', columns: ['dashboardId', 'userId'], unique: true }],
	foreignKeys: [
		{
			name: 'FK_report_dashboard_user_layout_dashboard',
			column: 'dashboardId',
			references: 'dashboard',
			onDelete: 'CASCADE'
		},
		{ name: 'FK_report_dashboard_user_layout_user', column: 'userId', references: 'user', onDelete: 'CASCADE' }
	]
};

/** The default dashboard of a role; a user's own default dashboard (`dashboard.isDefault`) wins over it. */
const REPORT_HOME: IReportBuilderTable = {
	table: 'report_home',
	prefix: 'report_home',
	columns: [
		{ name: 'roleId', type: idColumn(true) },
		{ name: 'dashboardId', type: idColumn(true) }
	],
	indexes: [
		{
			name: 'UQ_report_home_role',
			columns: ['tenantId', 'organizationId', 'roleId'],
			unique: true,
			sharesMissingOrganization: true
		}
	],
	foreignKeys: [
		{ name: 'FK_report_home_role', column: 'roleId', references: 'role', onDelete: 'CASCADE' },
		{ name: 'FK_report_home_dashboard', column: 'dashboardId', references: 'dashboard', onDelete: 'CASCADE' }
	]
};

/** The tables of this migration, in creation order. */
export const REPORT_DASHBOARD_TABLES: readonly IReportBuilderTable[] = [
	REPORT_DASHBOARD_SETTING,
	REPORT_DASHBOARD_USER_LAYOUT,
	REPORT_HOME
];

/**
 * The dashboard settings, the readers' own layouts and the role home dashboards. Additive: new tables only, beside
 * the existing `dashboard` and `dashboard_widget`, which stay as they are; registered with the plugin alone
 * (`GAUZY_REPORT_BUILDER_ENABLED=true`). Idempotent on PostgreSQL, MySQL and SQLite; serialised on PostgreSQL.
 */
export class CreateReportDashboardTables1791000037140 implements MigrationInterface {
	name = 'CreateReportDashboardTables1791000037140';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		for (const spec of REPORT_DASHBOARD_TABLES) {
			await createReportBuilderTable(queryRunner, dialect, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startReportBuilderMigration(queryRunner);
		await dropReportBuilderTables(queryRunner, REPORT_DASHBOARD_TABLES);
	}
}
