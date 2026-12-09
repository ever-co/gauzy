import { MigrationInterface, QueryRunner } from 'typeorm';
import { startBusinessDocumentsMigration } from '../business-documents-migration-start';
import {
	AMOUNT,
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	FALSE_DEFAULT,
	IBusinessDocumentTableSpec,
	INTEGER,
	numberDefault,
	RATE,
	textDefault,
	TEXT,
	TIMESTAMP,
	UUID,
	varchar
} from '../business-document-tables';

/**
 * The engine's entry of one owner document. `(tenantId, type, sourceId)` and the live number rule keep a bare
 * `tenantId` and `organizationId`: every document of the engine belongs to a tenant and an organization
 * (null-exempt: tenantId, null-exempt: organizationId). A draft has no number yet and stays out of the number rule.
 */
export const BUSINESS_DOCUMENT_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document',
	columns: [
		{ name: 'type', type: varchar(64) },
		{ name: 'sourceId', type: UUID },
		{ name: 'number', type: varchar(64), nullable: true },
		{ name: 'seriesId', type: UUID, nullable: true },
		{ name: 'state', type: varchar(12), default: textDefault('DRAFT') },
		{ name: 'ownerStatus', type: varchar(32), nullable: true },
		{ name: 'version', type: INTEGER, default: numberDefault(1) },
		{ name: 'rootId', type: UUID },
		{ name: 'amendmentNo', type: INTEGER, default: numberDefault(0) },
		{ name: 'amendedById', type: UUID, nullable: true },
		{ name: 'title', type: varchar(255), nullable: true },
		{ name: 'partyType', type: varchar(16), nullable: true },
		{ name: 'partyId', type: UUID, nullable: true },
		{ name: 'documentDate', type: DATE },
		{ name: 'postingDate', type: DATE, nullable: true },
		{ name: 'currency', type: varchar(3), nullable: true },
		{ name: 'rate', type: RATE, nullable: true },
		{ name: 'netAmount', type: AMOUNT, nullable: true },
		{ name: 'taxAmount', type: AMOUNT, nullable: true },
		{ name: 'grandTotal', type: AMOUNT, nullable: true },
		{ name: 'orgGrandTotal', type: AMOUNT, nullable: true },
		{ name: 'isOnHold', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'holdReason', type: varchar(255), nullable: true },
		{ name: 'progress', type: TEXT, nullable: true },
		{ name: 'isOutOfDate', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'confirmedAt', type: TIMESTAMP, nullable: true },
		{ name: 'confirmedByUserId', type: UUID, nullable: true },
		{ name: 'actorKind', type: varchar(8), nullable: true },
		{ name: 'cancelledAt', type: TIMESTAMP, nullable: true },
		{ name: 'closedAt', type: TIMESTAMP, nullable: true }
	],
	indexes: [
		{ name: 'UQ_business_document_tenant_type_source', columns: ['tenantId', 'type', 'sourceId'], unique: true },
		{
			name: 'IDX_business_document_org_type_state_date',
			columns: ['organizationId', 'type', 'state', 'documentDate']
		},
		{
			name: 'IDX_business_document_org_party_date',
			columns: ['organizationId', 'partyType', 'partyId', 'documentDate']
		},
		{ name: 'IDX_business_document_root', columns: ['rootId'] }
	],
	liveUniques: [
		{
			name: 'UQ_business_document_org_type_number',
			columns: ['organizationId', 'type', 'number'],
			exemptWhenNull: ['number']
		}
	]
};

/** One line of an indexed document; it goes with its document. */
export const BUSINESS_DOCUMENT_LINE_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_line',
	columns: [
		{ name: 'documentId', type: UUID },
		{ name: 'sourceLineId', type: UUID },
		{ name: 'lineNo', type: INTEGER },
		{ name: 'itemId', type: UUID, nullable: true },
		{ name: 'variantId', type: UUID, nullable: true },
		{ name: 'description', type: varchar(512), nullable: true },
		{ name: 'quantity', type: AMOUNT, nullable: true },
		{ name: 'unitCode', type: varchar(16), nullable: true },
		{ name: 'isWholeUnit', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'unitPrice', type: AMOUNT, nullable: true },
		{ name: 'netAmount', type: AMOUNT, nullable: true },
		{ name: 'orgNetAmount', type: AMOUNT, nullable: true },
		{ name: 'state', type: varchar(10), default: textDefault('OPEN') },
		{ name: 'completedWithinTolerance', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'closedAt', type: TIMESTAMP, nullable: true },
		{ name: 'closedByUserId', type: UUID, nullable: true },
		{ name: 'closeReason', type: varchar(255), nullable: true },
		{ name: 'amendedFromLineId', type: UUID, nullable: true }
	],
	indexes: [
		{
			name: 'UQ_business_document_line_document_source_line',
			columns: ['documentId', 'sourceLineId'],
			unique: true
		},
		{ name: 'IDX_business_document_line_org_item', columns: ['organizationId', 'itemId'] }
	],
	foreignKeys: [
		{
			name: 'FK_business_document_line_document',
			column: 'documentId',
			references: 'business_document',
			onDelete: 'CASCADE'
		}
	]
};

/** What a line's confirmed targets add up to, one row per roll-up; it goes with its line. */
export const BUSINESS_DOCUMENT_LINE_ROLLUP_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_line_rollup',
	columns: [
		{ name: 'lineId', type: UUID },
		{ name: 'rollUp', type: varchar(12) },
		{ name: 'quantity', type: AMOUNT, default: numberDefault(0) },
		{ name: 'amount', type: AMOUNT, default: numberDefault(0) },
		{ name: 'pendingQuantity', type: AMOUNT, default: numberDefault(0) }
	],
	indexes: [{ name: 'UQ_business_document_line_rollup_line_roll_up', columns: ['lineId', 'rollUp'], unique: true }],
	foreignKeys: [
		{
			name: 'FK_business_document_line_rollup_line',
			column: 'lineId',
			references: 'business_document_line',
			onDelete: 'CASCADE'
		}
	]
};

/**
 * A "created from" between two documents and their lines. The line keys are never null (a link between the
 * documents themselves carries the nil id), so the unique rule holds for header links too. A document a link
 * starts from cannot be deleted while the link exists; the link goes with its target.
 */
export const BUSINESS_DOCUMENT_LINK_TABLE: IBusinessDocumentTableSpec = {
	name: 'business_document_link',
	columns: [
		{ name: 'kind', type: varchar(12) },
		{ name: 'rollUp', type: varchar(12), nullable: true },
		{ name: 'sourceDocumentId', type: UUID },
		{ name: 'sourceLineId', type: UUID, nullable: true },
		{ name: 'targetDocumentId', type: UUID },
		{ name: 'targetLineId', type: UUID, nullable: true },
		{ name: 'sourceLineKey', type: varchar(36) },
		{ name: 'targetLineKey', type: varchar(36) },
		{ name: 'quantity', type: AMOUNT, nullable: true },
		{ name: 'amount', type: AMOUNT, nullable: true },
		{ name: 'currency', type: varchar(3), nullable: true },
		{ name: 'state', type: varchar(10), default: textDefault('PENDING') },
		{ name: 'override', type: TEXT, nullable: true },
		{ name: 'ownerLinkId', type: UUID, nullable: true }
	],
	indexes: [
		{
			name: 'UQ_business_document_link_source_target_kind',
			columns: ['sourceDocumentId', 'sourceLineKey', 'targetDocumentId', 'targetLineKey', 'kind'],
			unique: true
		},
		{ name: 'IDX_business_document_link_target', columns: ['targetDocumentId'] },
		{ name: 'IDX_business_document_link_source_line_state', columns: ['sourceLineId', 'state'] }
	],
	foreignKeys: [
		{
			name: 'FK_business_document_link_source_document',
			column: 'sourceDocumentId',
			references: 'business_document',
			onDelete: 'RESTRICT'
		},
		{
			name: 'FK_business_document_link_target_document',
			column: 'targetDocumentId',
			references: 'business_document',
			onDelete: 'CASCADE'
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const BUSINESS_DOCUMENT_INDEX_TABLES: readonly IBusinessDocumentTableSpec[] = [
	BUSINESS_DOCUMENT_TABLE,
	BUSINESS_DOCUMENT_LINE_TABLE,
	BUSINESS_DOCUMENT_LINE_ROLLUP_TABLE,
	BUSINESS_DOCUMENT_LINK_TABLE
];

/**
 * Creates the engine's document index: the entry of each owner document, its lines, what each line rolled up and
 * the links between documents. New, empty tables only: no existing table, column or row is touched, and the
 * first-enable index run fills them from the owners later.
 */
export class CreateBusinessDocumentIndexTables1791000070100 implements MigrationInterface {
	name = 'CreateBusinessDocumentIndexTables1791000070100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await createTablesIfMissing(queryRunner, BUSINESS_DOCUMENT_INDEX_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startBusinessDocumentsMigration(queryRunner);
		await dropTables(queryRunner, BUSINESS_DOCUMENT_INDEX_TABLES);
	}
}
