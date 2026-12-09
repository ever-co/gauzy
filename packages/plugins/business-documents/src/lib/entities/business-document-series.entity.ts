import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { AmendmentNaming, DocumentNumberOn, ID, INumberingSeries, NumberingDateBasis } from '@gauzy/contracts';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmBusinessDocumentSeriesRepository } from '../repositories/mikro-orm-business-document-series.repository';

/**
 * A numbering series of one document type in an organization (`business_document_series`): pattern, selector,
 * validity and the gap-free and chronology options. Its counters are the core `sequence` rows keyed
 * `<sequenceKeyBase>@<prefix>`, one per resolved prefix.
 */
@MultiORMEntity('business_document_series', { mikroOrmRepository: () => MikroOrmBusinessDocumentSeriesRepository })
@ColumnIndex('UQ_business_document_series_org_type_name', ['organizationId', 'documentType', 'name'], {
	unique: true,
	where: '"deletedAt" IS NULL'
})
@ColumnIndex('IDX_business_document_series_org_type_position', ['organizationId', 'documentType', 'position'])
export class BusinessDocumentSeries extends TenantOrganizationBaseEntity implements INumberingSeries {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	documentType!: string;

	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	name!: string;

	/** Fixed text and tokens, for example `INV-{ORG}-{FISCAL_YEAR}-{#####}`. */
	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	pattern!: string;

	@ApiProperty({ type: () => String, maxLength: 96 })
	@IsString()
	@MaxLength(96)
	@MultiORMColumn({ type: 'varchar', length: 96 })
	sequenceKeyBase!: string;

	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isDefault!: boolean;

	/** The priority among the series of the type: the first active one whose selector matches numbers. */
	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	position!: number;

	/** The channel, register, branch or field conditions a document must match to be numbered by the series. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<Record<string, unknown>>({ nullable: true, forceType: 'text' })
	selector?: Record<string, unknown>;

	@ApiProperty({ enum: DocumentNumberOn, default: DocumentNumberOn.CONFIRM })
	@IsEnum(DocumentNumberOn)
	@MultiORMColumn({ type: 'varchar', length: 8, default: DocumentNumberOn.CONFIRM })
	numberOn!: DocumentNumberOn;

	@ApiProperty({ enum: NumberingDateBasis, default: NumberingDateBasis.DOCUMENT_DATE })
	@IsEnum(NumberingDateBasis)
	@MultiORMColumn({ type: 'varchar', length: 16, default: NumberingDateBasis.DOCUMENT_DATE })
	dateBasis!: NumberingDateBasis;

	/** Numbers are taken inside the confirming transaction, a failed confirmation gives its number back. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isGapFree!: boolean;

	/** A document dated before the last numbered one of the series is refused. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isChronological!: boolean;

	@ApiProperty({ enum: AmendmentNaming, default: AmendmentNaming.SUFFIX })
	@IsEnum(AmendmentNaming)
	@MultiORMColumn({ type: 'varchar', length: 8, default: AmendmentNaming.SUFFIX })
	amendmentNaming!: AmendmentNaming;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	validFrom?: string;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	validUntil?: string;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	lastNumberedDate?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	lastNumberedDocumentId?: ID;
}
