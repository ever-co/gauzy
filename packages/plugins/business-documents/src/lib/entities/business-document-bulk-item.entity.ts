import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { BulkItemStatus, IBulkItem, ID } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmBusinessDocumentBulkItemRepository } from '../repositories/mikro-orm-business-document-bulk-item.repository';

/**
 * The outcome of one source of a bulk run (`business_document_bulk_item`). The run itself, with its state,
 * counts, requester and idempotency key, is the core operation `operationId` names; one item per operation and
 * source means a resumed run never processes a source twice.
 */
@MultiORMEntity('business_document_bulk_item', {
	mikroOrmRepository: () => MikroOrmBusinessDocumentBulkItemRepository
})
@ColumnIndex('UQ_business_document_bulk_item_operation_source', ['operationId', 'sourceDocumentId'], { unique: true })
@ColumnIndex('IDX_business_document_bulk_item_operation_status', ['operationId', 'status', 'position'])
export class BusinessDocumentBulkItem extends TenantOrganizationBaseEntity implements IBulkItem {
	/** The core operation of the run, of type `BUSINESS_DOCUMENT_BULK`. */
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	operationId!: ID;

	/** The source's place in the run's selection. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer' })
	position!: number;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	sourceDocumentId!: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	sourceNumber?: string;

	/** The party and currency the source was grouped by, when the run groups its sources. */
	@ApiPropertyOptional({ type: () => String, maxLength: 160 })
	@IsOptional()
	@IsString()
	@MaxLength(160)
	@MultiORMColumn({ type: 'varchar', length: 160, nullable: true })
	groupKey?: string;

	@ApiProperty({ enum: BulkItemStatus, default: BulkItemStatus.PENDING })
	@IsEnum(BulkItemStatus)
	@MultiORMColumn({ type: 'varchar', length: 14, default: BulkItemStatus.PENDING })
	status!: BulkItemStatus;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	targetDocumentId?: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	targetNumber?: string;

	/** Why the source was skipped, as a code. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	reason?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	error?: string;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	attempts!: number;
}
