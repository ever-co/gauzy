import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ID, INumberRecord, NumberRecordState } from '@gauzy/contracts';
import {
	ColumnIndex,
	ColumnNumericTransformerPipe,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentNumberRepository } from '../repositories/mikro-orm-business-document-number.repository';
import { BusinessDocumentSeries } from './business-document-series.entity';

/**
 * One number a series handed out (`business_document_number`): the document and date it went to, or the reason it
 * was voided. A number is never handed out twice by one series.
 */
@MultiORMEntity('business_document_number', { mikroOrmRepository: () => MikroOrmBusinessDocumentNumberRepository })
@ColumnIndex('UQ_business_document_number_org_series_number', ['organizationId', 'seriesId', 'number'], {
	unique: true
})
@ColumnIndex('IDX_business_document_number_series_value', ['seriesId', 'value'])
@ColumnIndex('IDX_business_document_number_org_state', ['organizationId', 'state'])
export class BusinessDocumentNumber extends TenantOrganizationBaseEntity implements INumberRecord {
	/** The core sequence row the value came from, `<sequenceKeyBase>@<prefix>`. */
	@ApiProperty({ type: () => String, maxLength: 160 })
	@IsString()
	@MaxLength(160)
	@MultiORMColumn({ type: 'varchar', length: 160 })
	sequenceKey!: string;

	/** The counter value the number renders. */
	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'bigint', transformer: new ColumnNumericTransformerPipe() })
	value!: number;

	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	number!: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	documentId?: ID;

	@ApiProperty({ enum: NumberRecordState, default: NumberRecordState.RESERVED })
	@IsEnum(NumberRecordState)
	@MultiORMColumn({ type: 'varchar', length: 8, default: NumberRecordState.RESERVED })
	state!: NumberRecordState;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	documentDate?: string;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@MultiORMColumn()
	allocatedAt!: Date;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	allocatedByUserId?: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	voidReason?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	voidedByUserId?: ID;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	voidedAt?: Date;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The series that handed the number out. Restricted: the audit keeps every number of a series. */
	@MultiORMManyToOne(() => BusinessDocumentSeries, {
		nullable: false,
		onDelete: 'RESTRICT'
	})
	@JoinColumn()
	series?: BusinessDocumentSeries;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentNumber) => it.series)
	@MultiORMColumn({ relationId: true })
	seriesId!: ID;
}
