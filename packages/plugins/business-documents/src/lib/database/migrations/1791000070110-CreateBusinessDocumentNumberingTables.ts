import { MigrationInterface, QueryRunner } from 'typeorm';
import { startBusinessDocumentsMigration } from '../business-documents-migration-start';
import {
	BIGINT,
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	FALSE_DEFAULT,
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
 * A numbering series of one document type in an organization. Its counters are the core `sequence` rows keyed
 * `<sequenceKeyBase>@<prefix>`; this table holds only what a sequence lacks. A name is unique among the live series
 * of the type; every series belongs to an organization (null-exempt: organizationId).
 */
export const BUSINESS_DOCUMENT_SERIES_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_series',
	columns: [
		{ name: 'documentType', type: varchar(64) },
		{ name: 'name', type: varchar(120) },
		{ name: 'pattern', type: varchar(120) },
		{ name: 'sequenceKeyBase', type: varchar(96) },
		{ name: 'isDefault', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'position', type: INTEGER, default: numberDefault(0) },
		{ name: 'selector', type: TEXT, nullable: true },
		{ name: 'numberOn', type: varchar(8), default: textDefault('CONFIRM') },
		{ name: 'dateBasis', type: varchar(16), default: textDefault('DOCUMENT_DATE') },
		{ name: 'isGapFree', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'isChronological', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'amendmentNaming', type: varchar(8), default: textDefault('SUFFIX') },
		{ name: 'validFrom', type: DATE, nullable: true },
		{ name: 'validUntil', type: DATE, nullable: true },
		{ name: 'lastNumberedDate', type: DATE, nullable: true },
		{ name: 'lastNumberedDocumentId', type: UUID, nullable: true }
	],
	indexes: [
		{
			name: 'IDX_business_document_series_org_type_position',
			columns: ['organizationId', 'documentType', 'position']
		}
	],
	liveUniques: [
		{ name: 'UQ_business_document_series_org_type_name', columns: ['organizationId', 'documentType', 'name'] }
	]
};

/**
 * Every number a series handed out, used or voided with its reason. A number is never handed out twice by one
 * series, deleted rows included, and a series that handed out numbers cannot be deleted: the audit accounts for
 * every number. Every record belongs to an organization (null-exempt: organizationId).
 */
export const BUSINESS_DOCUMENT_NUMBER_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_number',
	columns: [
		{ name: 'seriesId', type: UUID },
		{ name: 'sequenceKey', type: varchar(160) },
		{ name: 'value', type: BIGINT },
		{ name: 'number', type: varchar(64) },
		{ name: 'documentId', type: UUID, nullable: true },
		{ name: 'state', type: varchar(8), default: textDefault('RESERVED') },
		{ name: 'documentDate', type: DATE, nullable: true },
		{ name: 'allocatedAt', type: TIMESTAMP },
		{ name: 'allocatedByUserId', type: UUID, nullable: true },
		{ name: 'voidReason', type: varchar(255), nullable: true },
		{ name: 'voidedByUserId', type: UUID, nullable: true },
		{ name: 'voidedAt', type: TIMESTAMP, nullable: true }
	],
	indexes: [
		{
			name: 'UQ_business_document_number_org_series_number',
			columns: ['organizationId', 'seriesId', 'number'],
			unique: true
		},
		{ name: 'IDX_business_document_number_series_value', columns: ['seriesId', 'value'] },
		{ name: 'IDX_business_document_number_org_state', columns: ['organizationId', 'state'] }
	],
	foreignKeys: [
		{
			name: 'FK_business_document_number_series',
			column: 'seriesId',
			references: 'business_document_series',
			onDelete: 'RESTRICT'
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const BUSINESS_DOCUMENT_NUMBERING_TABLES: readonly IBusinessDocumentTableSpec[] = [
	BUSINESS_DOCUMENT_SERIES_TABLE,
	BUSINESS_DOCUMENT_NUMBER_TABLE
];

/**
 * Creates the engine's numbering series and their number records. New, empty tables only: no existing table,
 * column or row is touched, and the core `sequence` table stays as it is.
 */
export class CreateBusinessDocumentNumberingTables1791000070110 implements MigrationInterface {
	name = 'CreateBusinessDocumentNumberingTables1791000070110';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await createTablesIfMissing(queryRunner, BUSINESS_DOCUMENT_NUMBERING_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await dropTables(queryRunner, BUSINESS_DOCUMENT_NUMBERING_TABLES);
	}
}
