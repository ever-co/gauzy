import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	FALSE_DEFAULT,
	IAccountingTable,
	INTEGER,
	LIVE_ROWS,
	LONG_JSON,
	numberDefault,
	TEXT,
	textDefault,
	TIMESTAMP,
	TREE_PATH,
	UUID,
	varchar
} from '../accounting-migration-builders';
import { startAccountingMigration } from '../accounting-migration-start';

/** One row per organization, deleted or not (null-exempt: tenantId, organizationId, which every row states). */
export const ACCOUNTING_PROFILE_TABLE: IAccountingTable = {
	name: 'accounting_profile',
	columns: [
		{ name: 'state', type: varchar(16), default: textDefault('NOT_STARTED') },
		{ name: 'goLiveDate', type: DATE, nullable: true },
		{ name: 'wentLiveAt', type: TIMESTAMP, nullable: true },
		{ name: 'wentLiveByUserId', type: UUID, nullable: true },
		{ name: 'chartTemplateKey', type: varchar(96), nullable: true },
		{ name: 'chartTemplateVersion', type: varchar(24), nullable: true },
		{ name: 'followsChartOfId', type: UUID, nullable: true },
		{ name: 'followsCalendarOfId', type: UUID, nullable: true },
		{ name: 'ledgerCurrency', type: varchar(3), nullable: true },
		{ name: 'setupState', type: TEXT },
		{ name: 'version', type: INTEGER, default: numberDefault(1) }
	],
	indexes: [{ name: 'UQ_accounting_profile_organization', columns: ['tenantId', 'organizationId'], unique: true }]
};

export const LEDGER_ACCOUNT_CATEGORY_TABLE: IAccountingTable = {
	name: 'ledger_account_category',
	columns: [
		{ name: 'name', type: varchar(120) },
		{ name: 'class', type: varchar(16) },
		{ name: 'position', type: INTEGER },
		{ name: 'marginTier', type: varchar(16), nullable: true },
		{ name: 'cashFlowSection', type: varchar(16), nullable: true },
		{ name: 'description', type: TEXT, nullable: true },
		{ name: 'parentId', type: UUID, nullable: true }
	],
	indexes: [{ name: 'IDX_ledger_account_category_parent', columns: ['parentId'] }],
	partialUniques: [
		{
			name: 'UQ_ledger_account_category_organization_class_name',
			columns: ['organizationId', 'class', 'name'],
			among: LIVE_ROWS
		}
	],
	foreignKeys: [
		{
			name: 'FK_ledger_account_category_parent',
			column: 'parentId',
			references: 'ledger_account_category',
			onDelete: 'RESTRICT'
		}
	]
};

/**
 * `parentKey` is the parent's id, or `*` in a class root, which has none: a unique rule skips rows with an empty
 * column, so on `parentId` alone two roots could take one name. It has no default, so no row is written without it.
 */
export const LEDGER_ACCOUNT_TABLE: IAccountingTable = {
	name: 'ledger_account',
	columns: [
		{ name: 'code', type: varchar(32), nullable: true },
		{ name: 'codeKey', type: varchar(32), nullable: true },
		{ name: 'name', type: varchar(160) },
		{ name: 'nameTranslations', type: TEXT, nullable: true },
		{ name: 'class', type: varchar(16) },
		{ name: 'kind', type: varchar(8) },
		{ name: 'isRoot', type: BOOLEAN },
		{ name: 'parentKey', type: varchar(36) },
		{ name: 'path', type: TREE_PATH },
		{ name: 'depth', type: INTEGER },
		{ name: 'position', type: INTEGER },
		{ name: 'typeKey', type: varchar(48), nullable: true },
		{ name: 'currency', type: varchar(3), nullable: true },
		{ name: 'expectedSide', type: varchar(6), nullable: true },
		{ name: 'expectedSideAction', type: varchar(8), nullable: true },
		{ name: 'isRestricted', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'description', type: TEXT, nullable: true },
		{ name: 'version', type: INTEGER, default: numberDefault(1) },
		{ name: 'parentId', type: UUID, nullable: true },
		{ name: 'categoryId', type: UUID, nullable: true },
		{ name: 'sourceAccountId', type: UUID, nullable: true },
		{ name: 'mergedIntoId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'IDX_ledger_account_organization_path', columns: ['organizationId', 'path'] },
		{ name: 'IDX_ledger_account_organization_class_kind', columns: ['organizationId', 'class', 'kind'] },
		{ name: 'IDX_ledger_account_parent', columns: ['parentId'] },
		{ name: 'IDX_ledger_account_category', columns: ['categoryId'] },
		{ name: 'IDX_ledger_account_source_account', columns: ['sourceAccountId'] },
		{ name: 'IDX_ledger_account_merged_into', columns: ['mergedIntoId'] }
	],
	partialUniques: [
		{ name: 'UQ_ledger_account_organization_code', columns: ['organizationId', 'codeKey'], among: LIVE_ROWS },
		{
			name: 'UQ_ledger_account_organization_parent_name',
			columns: ['organizationId', 'parentKey', 'name'],
			among: LIVE_ROWS
		}
	],
	foreignKeys: [
		{ name: 'FK_ledger_account_parent', column: 'parentId', references: 'ledger_account', onDelete: 'RESTRICT' },
		{
			name: 'FK_ledger_account_category',
			column: 'categoryId',
			references: 'ledger_account_category',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_ledger_account_source_account',
			column: 'sourceAccountId',
			references: 'ledger_account',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_ledger_account_merged_into',
			column: 'mergedIntoId',
			references: 'ledger_account',
			onDelete: 'RESTRICT'
		}
	]
};

export const LEDGER_ACCOUNT_DESIGNATION_TABLE: IAccountingTable = {
	name: 'ledger_account_designation',
	columns: [
		{ name: 'role', type: varchar(64) },
		{ name: 'validFrom', type: DATE, nullable: true },
		{ name: 'accountId', type: UUID }
	],
	indexes: [{ name: 'IDX_ledger_account_designation_account', columns: ['accountId'] }],
	partialUniques: [
		{ name: 'UQ_ledger_account_designation_role', columns: ['organizationId', 'role'], among: LIVE_ROWS }
	],
	foreignKeys: [
		{
			name: 'FK_ledger_account_designation_account',
			column: 'accountId',
			references: 'ledger_account',
			onDelete: 'RESTRICT'
		}
	]
};

/** The charts a tenant saved. The shipped and contributed ones live in code. */
export const CHART_TEMPLATE_TABLE: IAccountingTable = {
	name: 'chart_template',
	columns: [
		{ name: 'key', type: varchar(96) },
		{ name: 'version', type: varchar(24) },
		{ name: 'name', type: varchar(160) },
		{ name: 'countryCode', type: varchar(2), nullable: true },
		{ name: 'languages', type: TEXT },
		{ name: 'reviewStatus', type: varchar(16) },
		{ name: 'origin', type: varchar(16) },
		{ name: 'organizationAllowList', type: TEXT, nullable: true },
		{ name: 'document', type: LONG_JSON }
	],
	partialUniques: [
		{ name: 'UQ_chart_template_tenant_key_version', columns: ['tenantId', 'key', 'version'], among: LIVE_ROWS }
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const ACCOUNTING_PROFILE_AND_CHART_TABLES: readonly IAccountingTable[] = [
	ACCOUNTING_PROFILE_TABLE,
	LEDGER_ACCOUNT_CATEGORY_TABLE,
	LEDGER_ACCOUNT_TABLE,
	LEDGER_ACCOUNT_DESIGNATION_TABLE,
	CHART_TEMPLATE_TABLE
];

/**
 * Creates the tables of the accounting profile and the chart of accounts: the profile of an organization, its account
 * categories, accounts and designated accounts, and the chart templates of a tenant.
 *
 * Purely additive: five new, empty tables with their indexes and foreign keys. Every statement is guarded, so running
 * `up` again changes nothing. `down` drops the five tables, the dependent ones first.
 */
export class CreateAccountingProfileAndChartTables1791000072100 implements MigrationInterface {
	name = 'CreateAccountingProfileAndChartTables1791000072100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startAccountingMigration(queryRunner);
		await createTablesIfMissing(queryRunner, ACCOUNTING_PROFILE_AND_CHART_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startAccountingMigration(queryRunner);
		await dropTables(queryRunner, ACCOUNTING_PROFILE_AND_CHART_TABLES);
	}
}
