import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { BusinessDocumentLineState, DecimalString, IBusinessDocumentLine, ID } from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMOneToMany,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentLineRepository } from '../repositories/mikro-orm-business-document-line.repository';
import { BusinessDocument } from './business-document.entity';
import { BusinessDocumentLineRollup } from './business-document-line-rollup.entity';

/**
 * One line of an indexed document (`business_document_line`), as its owner reported it: item, quantity, unit and
 * amounts, with the line's own state. `sourceLineId` is the owner's line id and carries no foreign key.
 */
@MultiORMEntity('business_document_line', { mikroOrmRepository: () => MikroOrmBusinessDocumentLineRepository })
@ColumnIndex('UQ_business_document_line_document_source_line', ['documentId', 'sourceLineId'], { unique: true })
@ColumnIndex('IDX_business_document_line_org_item', ['organizationId', 'itemId'])
export class BusinessDocumentLine extends TenantOrganizationBaseEntity implements IBusinessDocumentLine {
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	sourceLineId!: ID;

	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer' })
	lineNo!: number;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	itemId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	variantId?: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@IsOptional()
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512, nullable: true })
	description?: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	quantity?: DecimalString;

	@ApiPropertyOptional({ type: () => String, maxLength: 16 })
	@IsOptional()
	@IsString()
	@MaxLength(16)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	unitCode?: string;

	/** The unit counts whole pieces only, so a quantity with a fraction is refused. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isWholeUnit!: boolean;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	unitPrice?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	netAmount?: DecimalString;

	/** The net amount in the organization's currency. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	orgNetAmount?: DecimalString;

	@ApiProperty({ enum: BusinessDocumentLineState })
	@IsEnum(BusinessDocumentLineState)
	@MultiORMColumn({ type: 'varchar', length: 10, default: BusinessDocumentLineState.OPEN })
	state!: BusinessDocumentLineState;

	/** The line was completed because what remained fell within its under-fulfilment tolerance. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	completedWithinTolerance!: boolean;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	closedAt?: Date;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	closedByUserId?: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	closeReason?: string;

	/** The line of the amended original this line of the new version replaces. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	amendedFromLineId?: ID;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The document the line belongs to. Cascaded: a line means nothing without its document. */
	@MultiORMManyToOne(() => BusinessDocument, (it) => it.lines, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	document?: BusinessDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentLine) => it.document)
	@MultiORMColumn({ relationId: true })
	documentId!: ID;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	/** What the line's confirmed targets add up to, one row per roll-up. They go with it. */
	@MultiORMOneToMany(() => BusinessDocumentLineRollup, (it) => it.line, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	rollups?: BusinessDocumentLineRollup[];
}
