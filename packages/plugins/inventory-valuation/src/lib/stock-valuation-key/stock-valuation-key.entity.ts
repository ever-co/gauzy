import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IStockValuationKey } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { AmountColumn, InstantColumn, SequenceColumn } from '../shared/valuation-columns';
import { MikroOrmStockValuationKeyRepository } from './repository/mikro-orm-stock-valuation-key.repository';

/**
 * The value and unit cost of one valuation key (`stock_valuation_key`). It keeps no quantity: the stock level holds
 * the only one.
 */
@ColumnIndex('UQ_stock_valuation_key_org_hash', ['organizationId', 'keyHash'], { unique: true })
@MultiORMEntity('stock_valuation_key', { mikroOrmRepository: () => MikroOrmStockValuationKeyRepository })
export class StockValuationKey extends TenantOrganizationBaseEntity implements IStockValuationKey {
	/** A hash of the organization and the identity below. */
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	keyHash!: string;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	/** Null on a key that spans the organization's locations. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	warehouseId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	lotId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	serialUnitId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	dimensionSetId?: ID | null;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	value!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	unitCost!: DecimalString;

	/** The business time of the latest layer. */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@InstantColumn({ nullable: true })
	lastOccurredAt?: Date | null;

	/** The sequence of the latest layer. */
	@ApiPropertyOptional({ type: () => String })
	@SequenceColumn({ nullable: true })
	lastSequence?: string | null;

	/** The earliest business time a pending recalculation replays from; a second request lowers it. */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@InstantColumn({ nullable: true })
	recalculateFrom?: Date | null;

	/** Every write takes the version it read, so two writers of one key cannot both win. */
	@ApiProperty({ type: () => Number })
	@VersionedColumn()
	version!: number;
}
