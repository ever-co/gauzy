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

/**
 * A pack of definitions sent on the platform's recurrence rules. The owner is kept without a foreign key: a schedule
 * whose owner leaves is paused and offered to an administrator, never deleted with the user.
 */
const REPORT_SCHEDULE: IReportBuilderTable = {
	table: 'report_schedule',
	prefix: 'report_schedule',
	columns: [
		{ name: 'name', type: varcharColumn(160, true) },
		{ name: 'ownerUserId', type: idColumn(true) },
		{ name: 'items', type: textColumn(true) },
		{ name: 'recurrence', type: textColumn(true) },
		{ name: 'timeZone', type: varcharColumn(64, true) },
		{ name: 'nextRunAt', type: timestampColumn() },
		{ name: 'lastRunAt', type: timestampColumn() },
		{ name: 'recipients', type: textColumn(true) },
		{ name: 'deliveryMode', type: stateColumn(16, 'PER_RECIPIENT') },
		{ name: 'skipWhenEmpty', type: flagColumn() },
		{ name: 'rowLimit', type: integerColumn(false) },
		{ name: 'introduction', type: textColumn(false) },
		{ name: 'commentary', type: stateColumn(8, 'OFF') },
		{ name: 'status', type: stateColumn(8, 'ACTIVE') },
		{ name: 'consecutiveFailures', type: countColumn(0) },
		{ name: 'pausedReason', type: varcharColumn(64, false) }
	],
	indexes: [
		{ name: 'IDX_report_schedule_due', columns: ['status', 'nextRunAt'] },
		{ name: 'IDX_report_schedule_owner', columns: ['tenantId', 'ownerUserId'] }
	],
	foreignKeys: []
};

/** One period of a schedule, claimed once however often it is retried, with its review state and files. */
const REPORT_SCHEDULE_RUN: IReportBuilderTable = {
	table: 'report_schedule_run',
	prefix: 'report_schedule_run',
	columns: [
		{ name: 'scheduleId', type: idColumn(true) },
		{ name: 'periodKey', type: varcharColumn(32, true) },
		{ name: 'status', type: stateColumn(16, 'RUNNING') },
		{ name: 'conditionValue', type: textColumn(false) },
		{ name: 'commentary', type: textColumn(false) },
		{ name: 'approvedByUserId', type: idColumn(false) },
		{ name: 'fileIds', type: textColumn(false) },
		{ name: 'operationId', type: idColumn(false) },
		{ name: 'finishedAt', type: timestampColumn() }
	],
	indexes: [{ name: 'UQ_report_schedule_run_period', columns: ['scheduleId', 'periodKey'], unique: true }],
	foreignKeys: [
		{
			name: 'FK_report_schedule_run_schedule',
			column: 'scheduleId',
			references: 'report_schedule',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_report_schedule_run_approved_by',
			column: 'approvedByUserId',
			references: 'user',
			onDelete: 'SET NULL'
		}
	]
};

/**
 * The outcome of one recipient on one channel for one period. Unique per channel, so a recipient's email and inbox
 * notice of one run are each kept and deduplicated on their own.
 */
const REPORT_DELIVERY: IReportBuilderTable = {
	table: 'report_delivery',
	prefix: 'report_delivery',
	columns: [
		{ name: 'scheduleRunId', type: idColumn(true) },
		{ name: 'recipientKind', type: varcharColumn(8, true) },
		{ name: 'recipientKey', type: varcharColumn(320, true) },
		{ name: 'channel', type: varcharColumn(8, true) },
		{ name: 'status', type: varcharColumn(8, true) },
		{ name: 'reason', type: textColumn(false) },
		{ name: 'inboxItemId', type: idColumn(false) },
		{ name: 'emailSentId', type: idColumn(false) },
		{ name: 'sentAt', type: timestampColumn() }
	],
	indexes: [
		{
			name: 'UQ_report_delivery_recipient',
			columns: ['scheduleRunId', 'recipientKind', 'recipientKey', 'channel'],
			unique: true
		}
	],
	foreignKeys: [
		{
			name: 'FK_report_delivery_schedule_run',
			column: 'scheduleRunId',
			references: 'report_schedule_run',
			onDelete: 'CASCADE'
		}
	]
};

/** The tables of this migration, in creation order. */
export const REPORT_SCHEDULE_TABLES: readonly IReportBuilderTable[] = [
	REPORT_SCHEDULE,
	REPORT_SCHEDULE_RUN,
	REPORT_DELIVERY
];

/**
 * The schedules, their period claims and their deliveries. Additive: new tables only, registered with the plugin
 * alone (`GAUZY_REPORT_BUILDER_ENABLED=true`). Idempotent on PostgreSQL, MySQL and SQLite; serialised on PostgreSQL.
 */
export class CreateReportScheduleTables1791000037130 implements MigrationInterface {
	name = 'CreateReportScheduleTables1791000037130';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		for (const spec of REPORT_SCHEDULE_TABLES) {
			await createReportBuilderTable(queryRunner, dialect, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startReportBuilderMigration(queryRunner);
		await dropReportBuilderTables(queryRunner, REPORT_SCHEDULE_TABLES);
	}
}
