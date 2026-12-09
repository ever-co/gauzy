import { MigrationInterface, QueryRunner } from 'typeorm';
import { startBusinessDocumentsMigration } from '../business-documents-migration-start';
import {
	createTablesIfMissing,
	DATE,
	dropTables,
	IBusinessDocumentTableSpec,
	INTEGER,
	numberDefault,
	TEXT,
	textDefault,
	TIMESTAMP,
	UUID,
	varchar
} from '../business-document-tables';

/**
 * A document repeated on the core recurrence rules. The weekday and month of an occurrence come from `startOn`, so
 * the table has no column for either. The document it repeats cannot be deleted while it recurs.
 */
export const BUSINESS_DOCUMENT_RECURRENCE_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_recurrence',
	columns: [
		{ name: 'originDocumentId', type: UUID },
		{ name: 'documentType', type: varchar(64) },
		{ name: 'frequency', type: varchar(12) },
		{ name: 'interval', type: INTEGER, default: numberDefault(1) },
		{ name: 'dayOfMonth', type: INTEGER, nullable: true },
		{ name: 'startOn', type: DATE },
		{ name: 'endOn', type: DATE, nullable: true },
		{ name: 'maxOccurrences', type: INTEGER, nullable: true },
		{ name: 'timeZone', type: varchar(64) },
		{ name: 'skipDates', type: TEXT, nullable: true },
		{ name: 'holidayPolicy', type: varchar(16), default: textDefault('NONE') },
		{ name: 'catchUp', type: varchar(8), default: textDefault('LATEST') },
		{ name: 'occurrenceCount', type: INTEGER, default: numberDefault(0) },
		{ name: 'nextOn', type: DATE, nullable: true },
		{ name: 'mode', type: varchar(12), default: textDefault('DRAFT') },
		{ name: 'state', type: varchar(8), default: textDefault('ACTIVE') },
		{ name: 'pausedUntil', type: DATE, nullable: true },
		{ name: 'pauseReason', type: varchar(255), nullable: true },
		{ name: 'ownerUserId', type: UUID },
		{ name: 'notifyUserIds', type: TEXT, nullable: true },
		{ name: 'lastRunAt', type: TIMESTAMP, nullable: true },
		{ name: 'failureCount', type: INTEGER, default: numberDefault(0) }
	],
	indexes: [
		{ name: 'IDX_business_document_recurrence_state_next', columns: ['state', 'nextOn'] },
		{ name: 'IDX_business_document_recurrence_org_type', columns: ['organizationId', 'documentType'] },
		{ name: 'IDX_business_document_recurrence_origin', columns: ['originDocumentId'] }
	],
	foreignKeys: [
		{
			name: 'FK_business_document_recurrence_origin_document',
			column: 'originDocumentId',
			references: 'business_document',
			onDelete: 'RESTRICT'
		}
	]
};

/**
 * One dated occurrence of a recurrence and its outcome, claimed before the occurrence is created: one row per
 * recurrence and date. The run history goes with its recurrence.
 */
export const BUSINESS_DOCUMENT_RECURRENCE_RUN_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_recurrence_run',
	columns: [
		{ name: 'recurrenceId', type: UUID },
		{ name: 'occurrenceOn', type: DATE },
		{ name: 'outcome', type: varchar(10) },
		{ name: 'documentId', type: UUID, nullable: true },
		{ name: 'reason', type: varchar(64), nullable: true },
		{ name: 'error', type: TEXT, nullable: true },
		{ name: 'attempts', type: INTEGER, default: numberDefault(0) }
	],
	indexes: [
		{
			name: 'UQ_business_document_recurrence_run_occurrence',
			columns: ['recurrenceId', 'occurrenceOn'],
			unique: true
		}
	],
	foreignKeys: [
		{
			name: 'FK_business_document_recurrence_run_recurrence',
			column: 'recurrenceId',
			references: 'business_document_recurrence',
			onDelete: 'CASCADE'
		}
	]
};

/**
 * The outcome of one source of a bulk run. The run is the core operation `operationId` names, so the column carries
 * no foreign key into this plugin; one item per operation and source.
 */
export const BUSINESS_DOCUMENT_BULK_ITEM_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_bulk_item',
	columns: [
		{ name: 'operationId', type: UUID },
		{ name: 'position', type: INTEGER },
		{ name: 'sourceDocumentId', type: UUID },
		{ name: 'sourceNumber', type: varchar(64), nullable: true },
		{ name: 'groupKey', type: varchar(160), nullable: true },
		{ name: 'status', type: varchar(14), default: textDefault('PENDING') },
		{ name: 'targetDocumentId', type: UUID, nullable: true },
		{ name: 'targetNumber', type: varchar(64), nullable: true },
		{ name: 'reason', type: varchar(64), nullable: true },
		{ name: 'error', type: TEXT, nullable: true },
		{ name: 'attempts', type: INTEGER, default: numberDefault(0) }
	],
	indexes: [
		{
			name: 'UQ_business_document_bulk_item_operation_source',
			columns: ['operationId', 'sourceDocumentId'],
			unique: true
		},
		{
			name: 'IDX_business_document_bulk_item_operation_status',
			columns: ['operationId', 'status', 'position']
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const BUSINESS_DOCUMENT_AUTOMATION_TABLES: readonly IBusinessDocumentTableSpec[] = [
	BUSINESS_DOCUMENT_RECURRENCE_TABLE,
	BUSINESS_DOCUMENT_RECURRENCE_RUN_TABLE,
	BUSINESS_DOCUMENT_BULK_ITEM_TABLE
];

/**
 * Creates the engine's automation records: document recurrences, their runs and the items of bulk runs. New,
 * empty tables only: no existing table, column or row is touched, and the core operation tables stay as they are.
 */
export class CreateBusinessDocumentAutomationTables1791000070130 implements MigrationInterface {
	name = 'CreateBusinessDocumentAutomationTables1791000070130';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await createTablesIfMissing(queryRunner, BUSINESS_DOCUMENT_AUTOMATION_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await dropTables(queryRunner, BUSINESS_DOCUMENT_AUTOMATION_TABLES);
	}
}
