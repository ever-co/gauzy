import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	CurrencyCode,
	DecimalString,
	DocumentLinkKind,
	DocumentLinkState,
	DocumentRollUp,
	IBusinessDocumentLink,
	ID,
	IDocumentLinkOverride
} from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentLinkRepository } from '../repositories/mikro-orm-business-document-link.repository';
import { BusinessDocument } from './business-document.entity';

/**
 * A typed "created from" between a source document and line and a target document and line
 * (`business_document_link`), with the quantity and amount it carries. The line ids are the owners' line ids; the
 * line keys repeat them, or hold `NIL_ID` on a side with no line, so that one link per pair and kind holds for
 * header links too.
 */
@MultiORMEntity('business_document_link', { mikroOrmRepository: () => MikroOrmBusinessDocumentLinkRepository })
@ColumnIndex(
	'UQ_business_document_link_source_target_kind',
	['sourceDocumentId', 'sourceLineKey', 'targetDocumentId', 'targetLineKey', 'kind'],
	{ unique: true }
)
@ColumnIndex('IDX_business_document_link_target', ['targetDocumentId'])
@ColumnIndex('IDX_business_document_link_source_line_state', ['sourceLineId', 'state'])
export class BusinessDocumentLink extends TenantOrganizationBaseEntity implements IBusinessDocumentLink {
	@ApiProperty({ enum: DocumentLinkKind })
	@IsEnum(DocumentLinkKind)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	kind!: DocumentLinkKind;

	/** The quantity of the source line this link rolls up, when its kind rolls one up. */
	@ApiPropertyOptional({ enum: DocumentRollUp })
	@IsOptional()
	@IsEnum(DocumentRollUp)
	@MultiORMColumn({ type: 'varchar', length: 12, nullable: true })
	rollUp?: DocumentRollUp;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceLineId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	targetLineId?: ID;

	@ApiProperty({ type: () => String, maxLength: 36 })
	@IsString()
	@MaxLength(36)
	@MultiORMColumn({ type: 'varchar', length: 36 })
	sourceLineKey!: string;

	@ApiProperty({ type: () => String, maxLength: 36 })
	@IsString()
	@MaxLength(36)
	@MultiORMColumn({ type: 'varchar', length: 36 })
	targetLineKey!: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	quantity?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	amount?: DecimalString;

	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	currency?: CurrencyCode;

	@ApiProperty({ enum: DocumentLinkState })
	@IsEnum(DocumentLinkState)
	@MultiORMColumn({ type: 'varchar', length: 10, default: DocumentLinkState.PENDING })
	state!: DocumentLinkState;

	/** The reason, user and excess of a confirmation above the tolerance. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<IDocumentLinkOverride>({ nullable: true, forceType: 'text' })
	override?: IDocumentLinkOverride;

	/** The owner's own link row, for example `order_line_invoice.id`; no foreign key. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	ownerLinkId?: ID;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The document the link starts from. Restricted: it cannot be deleted while a link names it. */
	@MultiORMManyToOne(() => BusinessDocument, {
		nullable: false,
		onDelete: 'RESTRICT'
	})
	@JoinColumn()
	sourceDocument?: BusinessDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentLink) => it.sourceDocument)
	@MultiORMColumn({ relationId: true })
	sourceDocumentId!: ID;

	/** The document created from the source. Cascaded: the link goes with it. */
	@MultiORMManyToOne(() => BusinessDocument, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	targetDocument?: BusinessDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentLink) => it.targetDocument)
	@MultiORMColumn({ relationId: true })
	targetDocumentId!: ID;
}
