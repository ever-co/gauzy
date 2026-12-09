import { MigrationInterface, QueryRunner } from 'typeorm';
import { startReportBuilderMigration } from '../report-builder-migration-start';
import {
	createReportBuilderTable,
	dropReportBuilderTables,
	idColumn,
	integerColumn,
	IReportBuilderTable,
	textColumn,
	timestampColumn,
	varcharColumn
} from '../report-builder-tables';

/**
 * The run log: every run, export, print, drill and delivery, who asked for it, with what prompts and columns. A
 * background run's live status is its core operation's; `outcome` stays empty until the run ends. The requester is
 * kept without a foreign key, so the log still says who ran a report after that user is removed.
 */
const REPORT_RUN: IReportBuilderTable = {
	table: 'report_run',
	prefix: 'report_run',
	columns: [
		{ name: 'definitionKey', type: varcharColumn(96, true) },
		{ name: 'definitionVersion', type: integerColumn(false) },
		{ name: 'datasetKey', type: varcharColumn(96, true) },
		{ name: 'mode', type: varcharColumn(16, true) },
		{ name: 'source', type: varcharColumn(16, true) },
		{ name: 'outcome', type: varcharColumn(16, false) },
		{ name: 'prompts', type: textColumn(false) },
		{ name: 'columns', type: textColumn(false) },
		{ name: 'accessHash', type: varcharColumn(64, true) },
		{ name: 'operationId', type: idColumn(false) },
		{ name: 'partitions', type: integerColumn(false) },
		{ name: 'rowCount', type: integerColumn(false) },
		{ name: 'durationMs', type: integerColumn(false) },
		{ name: 'resultFileId', type: idColumn(false) },
		{ name: 'resultFormat', type: varcharColumn(8, false) },
		{ name: 'expiresAt', type: timestampColumn() },
		{ name: 'error', type: textColumn(false) },
		{ name: 'requestedByUserId', type: idColumn(true) }
	],
	indexes: [
		{ name: 'IDX_report_run_requested_by', columns: ['tenantId', 'requestedByUserId', 'createdAt'] },
		{ name: 'IDX_report_run_expires_at', columns: ['tenantId', 'expiresAt'] },
		{ name: 'IDX_report_run_definition', columns: ['tenantId', 'definitionKey', 'createdAt'] }
	],
	foreignKeys: []
};

/** The tables of this migration, in creation order. */
export const REPORT_RUN_TABLES: readonly IReportBuilderTable[] = [REPORT_RUN];

/**
 * The run log of the report builder. Additive: a new table only, registered with the plugin alone
 * (`GAUZY_REPORT_BUILDER_ENABLED=true`). Idempotent on PostgreSQL, MySQL and SQLite; serialised on PostgreSQL.
 */
export class CreateReportRunTables1791000037110 implements MigrationInterface {
	name = 'CreateReportRunTables1791000037110';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		for (const spec of REPORT_RUN_TABLES) {
			await createReportBuilderTable(queryRunner, dialect, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startReportBuilderMigration(queryRunner);
		await dropReportBuilderTables(queryRunner, REPORT_RUN_TABLES);
	}
}
