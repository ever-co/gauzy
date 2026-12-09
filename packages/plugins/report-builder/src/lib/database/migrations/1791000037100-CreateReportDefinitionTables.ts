import { MigrationInterface, QueryRunner } from 'typeorm';
import { startReportBuilderMigration } from '../report-builder-migration-start';
import {
	countColumn,
	createReportBuilderTable,
	dropReportBuilderTables,
	flagColumn,
	idColumn,
	integerColumn,
	IReportBuilderTable,
	stateColumn,
	textColumn,
	timestampColumn,
	varcharColumn
} from '../report-builder-tables';

/** A saved report definition; a user definition's key is `u:<uuid>`, a clone keeps the key and version of its base. */
const REPORT_DEFINITION: IReportBuilderTable = {
	table: 'report_definition',
	prefix: 'report_definition',
	columns: [
		{ name: 'key', type: varcharColumn(96, true) },
		{ name: 'name', type: varcharColumn(160, true) },
		{ name: 'labels', type: textColumn(false) },
		{ name: 'description', type: textColumn(false) },
		{ name: 'categoryKey', type: varcharColumn(64, false) },
		{ name: 'datasetKey', type: varcharColumn(96, true) },
		{ name: 'document', type: textColumn(true) },
		{ name: 'visibility', type: stateColumn(16, 'PRIVATE') },
		{ name: 'ownerUserId', type: idColumn(false) },
		{ name: 'baseKey', type: varcharColumn(96, false) },
		{ name: 'baseVersion', type: integerColumn(false) },
		{ name: 'isHeavy', type: flagColumn() },
		{ name: 'status', type: stateColumn(16, 'ACTIVE') },
		{ name: 'lastRunMs', type: textColumn(false) },
		{ name: 'version', type: countColumn(1) }
	],
	indexes: [
		{
			name: 'UQ_report_definition_key',
			columns: ['tenantId', 'organizationId', 'key'],
			unique: true,
			sharesMissingOrganization: true
		},
		{ name: 'IDX_report_definition_category', columns: ['tenantId', 'categoryKey'] },
		{ name: 'IDX_report_definition_owner', columns: ['tenantId', 'ownerUserId'] },
		{ name: 'IDX_report_definition_base', columns: ['tenantId', 'baseKey'] }
	],
	foreignKeys: [
		{ name: 'FK_report_definition_owner', column: 'ownerUserId', references: 'user', onDelete: 'SET NULL' }
	]
};

/** A saved state of a definition. */
const REPORT_DEFINITION_VERSION: IReportBuilderTable = {
	table: 'report_definition_version',
	prefix: 'report_definition_version',
	columns: [
		{ name: 'definitionId', type: idColumn(true) },
		{ name: 'version', type: integerColumn(true) },
		{ name: 'document', type: textColumn(true) },
		{ name: 'changedByUserId', type: idColumn(false) }
	],
	indexes: [{ name: 'UQ_report_definition_version', columns: ['definitionId', 'version'], unique: true }],
	foreignKeys: [
		{
			name: 'FK_report_definition_version_definition',
			column: 'definitionId',
			references: 'report_definition',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_report_definition_version_changed_by',
			column: 'changedByUserId',
			references: 'user',
			onDelete: 'SET NULL'
		}
	]
};

/** A measure or bucketed dimension a tenant adds to a dataset, and its certification. */
const REPORT_MEASURE: IReportBuilderTable = {
	table: 'report_measure',
	prefix: 'report_measure',
	columns: [
		{ name: 'datasetKey', type: varcharColumn(96, true) },
		{ name: 'key', type: varcharColumn(96, true) },
		{ name: 'kind', type: stateColumn(16, 'MEASURE') },
		{ name: 'labels', type: textColumn(false) },
		{ name: 'description', type: textColumn(false) },
		{ name: 'expression', type: textColumn(true) },
		{ name: 'format', type: varcharColumn(24, false) },
		{ name: 'ownerUserId', type: idColumn(false) },
		{ name: 'isCertified', type: flagColumn() },
		{ name: 'certifiedByUserId', type: idColumn(false) },
		{ name: 'certifiedAt', type: timestampColumn() }
	],
	indexes: [
		{
			name: 'UQ_report_measure_key',
			columns: ['tenantId', 'organizationId', 'datasetKey', 'key'],
			unique: true,
			sharesMissingOrganization: true
		}
	],
	foreignKeys: [
		{ name: 'FK_report_measure_owner', column: 'ownerUserId', references: 'user', onDelete: 'SET NULL' },
		{
			name: 'FK_report_measure_certified_by',
			column: 'certifiedByUserId',
			references: 'user',
			onDelete: 'SET NULL'
		}
	]
};

/**
 * A user's own prompts and layout of one definition (too large for the user's interface preferences), per
 * organization: a definition key is unique per organization, so one user may hold the same key in two of them.
 */
const REPORT_USER_SETTING: IReportBuilderTable = {
	table: 'report_user_setting',
	prefix: 'report_user_setting',
	columns: [
		{ name: 'userId', type: idColumn(true) },
		{ name: 'definitionKey', type: varcharColumn(96, true) },
		{ name: 'prompts', type: textColumn(false) },
		{ name: 'layout', type: textColumn(false) }
	],
	indexes: [
		{
			name: 'UQ_report_user_setting',
			columns: ['tenantId', 'organizationId', 'userId', 'definitionKey'],
			unique: true,
			sharesMissingOrganization: true
		}
	],
	foreignKeys: [{ name: 'FK_report_user_setting_user', column: 'userId', references: 'user', onDelete: 'CASCADE' }]
};

/** The tables of this migration, in creation order. */
export const REPORT_DEFINITION_TABLES: readonly IReportBuilderTable[] = [
	REPORT_DEFINITION,
	REPORT_DEFINITION_VERSION,
	REPORT_MEASURE,
	REPORT_USER_SETTING
];

/**
 * The definitions, their versions, the tenant measures and each user's settings per definition. Additive: new tables
 * only, registered with the plugin alone (`GAUZY_REPORT_BUILDER_ENABLED=true`), empty until a tenant with the feature
 * on saves something. Idempotent on PostgreSQL, MySQL and SQLite; serialised on PostgreSQL.
 */
export class CreateReportDefinitionTables1791000037100 implements MigrationInterface {
	name = 'CreateReportDefinitionTables1791000037100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		for (const spec of REPORT_DEFINITION_TABLES) {
			await createReportBuilderTable(queryRunner, dialect, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startReportBuilderMigration(queryRunner);
		await dropReportBuilderTables(queryRunner, REPORT_DEFINITION_TABLES);
	}
}
