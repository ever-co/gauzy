import { MigrationInterface, QueryRunner } from 'typeorm';
import { startBusinessDocumentsMigration } from '../business-documents-migration-start';
import {
	AMOUNT,
	createTablesIfMissing,
	dropTables,
	IBusinessDocumentTableSpec,
	INTEGER,
	PERCENT,
	RATE,
	TEXT,
	textDefault,
	TIMESTAMP,
	UUID,
	varchar
} from '../business-document-tables';

/**
 * The over- and under-fulfilment a roll-up allows for one subject. The subject key is never null (the organization
 * itself carries the nil id), so one live tolerance per subject holds for the organization's too; every tolerance
 * belongs to an organization (null-exempt: organizationId).
 */
export const BUSINESS_DOCUMENT_TOLERANCE_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_tolerance',
	columns: [
		{ name: 'rollUp', type: varchar(12) },
		{ name: 'subjectType', type: varchar(12) },
		{ name: 'subjectId', type: UUID, nullable: true },
		{ name: 'subjectKey', type: varchar(36) },
		{ name: 'overPercent', type: PERCENT, nullable: true },
		{ name: 'overQuantity', type: AMOUNT, nullable: true },
		{ name: 'underPercent', type: PERCENT, nullable: true },
		{ name: 'underQuantity', type: AMOUNT, nullable: true }
	],
	liveUniques: [
		{
			name: 'UQ_business_document_tolerance_subject',
			columns: ['organizationId', 'rollUp', 'subjectType', 'subjectKey']
		}
	]
};

/**
 * A proposed change to a confirmed document. `openKey` holds the document's id while the change set is open and is
 * cleared when it closes, so its unique index keeps one open change set per document on PostgreSQL, MySQL and
 * SQLite alike: none of them compares two nulls equal (null-exempt: openKey). It goes with its document.
 */
export const BUSINESS_DOCUMENT_CHANGE_SET_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_change_set',
	columns: [
		{ name: 'documentId', type: UUID },
		{ name: 'fromVersion', type: INTEGER },
		{ name: 'toVersion', type: INTEGER, nullable: true },
		{ name: 'state', type: varchar(10), default: textDefault('DRAFT') },
		{ name: 'openKey', type: UUID, nullable: true },
		{ name: 'reason', type: TEXT },
		{ name: 'changes', type: TEXT },
		{ name: 'diff', type: TEXT, nullable: true },
		{ name: 'effects', type: TEXT, nullable: true },
		{ name: 'approvalRequestId', type: UUID, nullable: true },
		{ name: 'externalRef', type: varchar(128), nullable: true },
		{ name: 'requestedByUserId', type: UUID },
		{ name: 'decidedByUserId', type: UUID, nullable: true },
		{ name: 'decidedAt', type: TIMESTAMP, nullable: true },
		{ name: 'decisionNote', type: TEXT, nullable: true },
		{ name: 'appliedAt', type: TIMESTAMP, nullable: true },
		{ name: 'expiresAt', type: TIMESTAMP, nullable: true }
	],
	indexes: [
		{ name: 'UQ_business_document_change_set_open', columns: ['openKey'], unique: true },
		{ name: 'IDX_business_document_change_set_document', columns: ['documentId'] },
		{ name: 'IDX_business_document_change_set_org_state', columns: ['organizationId', 'state'] }
	],
	foreignKeys: [
		{
			name: 'FK_business_document_change_set_document',
			column: 'documentId',
			references: 'business_document',
			onDelete: 'CASCADE'
		}
	]
};

/** The frozen totals of one document version; they go with their document. */
export const BUSINESS_DOCUMENT_TOTALS_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_totals',
	columns: [
		{ name: 'documentId', type: UUID },
		{ name: 'version', type: INTEGER },
		{ name: 'currency', type: varchar(3) },
		{ name: 'rate', type: RATE, nullable: true },
		{ name: 'stages', type: TEXT },
		{ name: 'netAmount', type: AMOUNT },
		{ name: 'discountAmount', type: AMOUNT },
		{ name: 'taxAmount', type: AMOUNT },
		{ name: 'chargesAmount', type: AMOUNT },
		{ name: 'roundingAdjustment', type: AMOUNT },
		{ name: 'grandTotal', type: AMOUNT },
		{ name: 'advanceAmount', type: AMOUNT },
		{ name: 'amountDue', type: AMOUNT },
		{ name: 'orgGrandTotal', type: AMOUNT, nullable: true },
		{ name: 'amountInWords', type: varchar(512), nullable: true },
		{ name: 'netWeight', type: AMOUNT, nullable: true },
		{ name: 'weightUnit', type: varchar(8), nullable: true }
	],
	indexes: [
		{ name: 'UQ_business_document_totals_document_version', columns: ['documentId', 'version'], unique: true }
	],
	foreignKeys: [
		{
			name: 'FK_business_document_totals_document',
			column: 'documentId',
			references: 'business_document',
			onDelete: 'CASCADE'
		}
	]
};

/** In creation order; the change set and totals tables name `business_document`, created before this migration. */
export const BUSINESS_DOCUMENT_CONTROL_TABLES: readonly IBusinessDocumentTableSpec[] = [
	BUSINESS_DOCUMENT_TOLERANCE_TABLE,
	BUSINESS_DOCUMENT_CHANGE_SET_TABLE,
	BUSINESS_DOCUMENT_TOTALS_TABLE
];

/**
 * Creates the engine's controls: tolerances, change sets and frozen totals. New, empty tables only: no existing
 * table, column or row is touched.
 */
export class CreateBusinessDocumentControlTables1791000070120 implements MigrationInterface {
	name = 'CreateBusinessDocumentControlTables1791000070120';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await createTablesIfMissing(queryRunner, BUSINESS_DOCUMENT_CONTROL_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await dropTables(queryRunner, BUSINESS_DOCUMENT_CONTROL_TABLES);
	}
}
