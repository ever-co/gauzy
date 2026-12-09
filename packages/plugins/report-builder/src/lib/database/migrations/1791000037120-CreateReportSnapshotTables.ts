import { MigrationInterface, QueryRunner } from 'typeorm';
import { startReportBuilderMigration } from '../report-builder-migration-start';
import {
	createReportBuilderTable,
	dropReportBuilderTables,
	idColumn,
	integerColumn,
	IReportBuilderTable,
	stateColumn,
	textColumn,
	timestampColumn,
	varcharColumn
} from '../report-builder-tables';

/** Maintained aggregates of a dataset, by chosen dimensions and grain. */
const REPORT_SNAPSHOT: IReportBuilderTable = {
	table: 'report_snapshot',
	prefix: 'report_snapshot',
	columns: [
		{ name: 'datasetKey', type: varcharColumn(96, true) },
		{ name: 'name', type: varcharColumn(160, true) },
		{ name: 'dimensions', type: textColumn(true) },
		{ name: 'grain', type: varcharColumn(8, true) },
		{ name: 'measures', type: textColumn(true) },
		{ name: 'refresh', type: varcharColumn(8, true) },
		{ name: 'status', type: stateColumn(16, 'BUILDING') },
		{ name: 'asOf', type: timestampColumn() },
		{ name: 'watermark', type: varcharColumn(64, false) },
		{ name: 'lastError', type: textColumn(false) },
		{ name: 'rowCount', type: integerColumn(false) }
	],
	indexes: [
		{
			name: 'UQ_report_snapshot_name',
			columns: ['tenantId', 'organizationId', 'datasetKey', 'name'],
			unique: true,
			sharesMissingOrganization: true
		}
	],
	foreignKeys: []
};

/**
 * One aggregate row of a snapshot: a period, one combination of dimension values and the scope value of its rows,
 * with additive partials only, so a reader's scope selects whole rows.
 */
const REPORT_SNAPSHOT_ROW: IReportBuilderTable = {
	table: 'report_snapshot_row',
	prefix: 'report_snapshot_row',
	columns: [
		{ name: 'snapshotId', type: idColumn(true) },
		{ name: 'periodKey', type: varcharColumn(16, true) },
		{ name: 'dimensionHash', type: varcharColumn(64, true) },
		{ name: 'dimensions', type: textColumn(true) },
		{ name: 'scopeKey', type: varcharColumn(64, true) },
		{ name: 'measures', type: textColumn(true) }
	],
	indexes: [
		{
			name: 'UQ_report_snapshot_row_cell',
			columns: ['snapshotId', 'periodKey', 'dimensionHash', 'scopeKey'],
			unique: true
		},
		{ name: 'IDX_report_snapshot_row_period', columns: ['snapshotId', 'periodKey'] }
	],
	foreignKeys: [
		{
			name: 'FK_report_snapshot_row_snapshot',
			column: 'snapshotId',
			references: 'report_snapshot',
			onDelete: 'CASCADE'
		}
	]
};

/** The tables of this migration, in creation order. */
export const REPORT_SNAPSHOT_TABLES: readonly IReportBuilderTable[] = [REPORT_SNAPSHOT, REPORT_SNAPSHOT_ROW];

/**
 * The aggregate snapshots and their rows. Additive: new tables only, registered with the plugin alone
 * (`GAUZY_REPORT_BUILDER_ENABLED=true`); a snapshot is a projection the report builder can rebuild, never a source of
 * truth. Idempotent on PostgreSQL, MySQL and SQLite; serialised on PostgreSQL.
 */
export class CreateReportSnapshotTables1791000037120 implements MigrationInterface {
	name = 'CreateReportSnapshotTables1791000037120';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		for (const spec of REPORT_SNAPSHOT_TABLES) {
			await createReportBuilderTable(queryRunner, dialect, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startReportBuilderMigration(queryRunner);
		await dropReportBuilderTables(queryRunner, REPORT_SNAPSHOT_TABLES);
	}
}
