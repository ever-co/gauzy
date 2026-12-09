import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { CurrencyCode, DecimalString, ID, ITotalsSnapshot, ITotalsStageResult } from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentTotalsRepository } from '../repositories/mikro-orm-business-document-totals.repository';
import { BusinessDocument } from './business-document.entity';

/**
 * The frozen totals of one version of a document (`business_document_totals`): each stage's result in the
 * document and organization currency, with the rate used, the amount in words and the net weight.
 */
@MultiORMEntity('business_document_totals', { mikroOrmRepository: () => MikroOrmBusinessDocumentTotalsRepository })
@ColumnIndex('UQ_business_document_totals_document_version', ['documentId', 'version'], { unique: true })
export class BusinessDocumentTotals extends TenantOrganizationBaseEntity implements ITotalsSnapshot {
	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer' })
	version!: number;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 10,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 10)
	})
	rate?: DecimalString;

	/** Each stage's result, in the order the pipeline ran them. */
	@ApiProperty({ type: () => Object, isArray: true })
	@JsonColumn<ITotalsStageResult[]>({ forceType: 'text' })
	stages!: ITotalsStageResult[];

	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	netAmount!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	discountAmount!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	taxAmount!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	chargesAmount!: DecimalString;

	/** The organization's cash rounding, kept apart from the amounts it rounds. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	roundingAdjustment!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	grandTotal!: DecimalString;

	/** The advances deducted from the grand total. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	advanceAmount!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	amountDue!: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	orgGrandTotal?: DecimalString;

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@IsOptional()
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512, nullable: true })
	amountInWords?: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	netWeight?: DecimalString;

	@ApiPropertyOptional({ type: () => String, maxLength: 8 })
	@IsOptional()
	@IsString()
	@MaxLength(8)
	@MultiORMColumn({ type: 'varchar', length: 8, nullable: true })
	weightUnit?: string;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The document whose version the totals freeze. Cascaded: they go with their document. */
	@MultiORMManyToOne(() => BusinessDocument, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	document?: BusinessDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentTotals) => it.document)
	@MultiORMColumn({ relationId: true })
	documentId!: ID;
}
