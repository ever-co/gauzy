import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IStockValueReset, StockValueResetStatus } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { AmountColumn, InstantColumn } from '../shared/valuation-columns';
import { MikroOrmStockValueResetRepository } from './repository/mikro-orm-stock-value-reset.repository';

/** A dated reset of one valuation key to the value it should have (`stock_value_reset`). */
@ColumnIndex('IDX_stock_value_reset_org_item_effective', ['organizationId', 'variantId', 'warehouseId', 'effectiveAt'])
@MultiORMEntity('stock_value_reset', { mikroOrmRepository: () => MikroOrmStockValueResetRepository })
export class StockValueReset extends TenantOrganizationBaseEntity implements IStockValueReset {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	number!: string;

	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	keyHash!: string;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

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

	/** Documents of the key dated before it are refused once the reset is confirmed. */
	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	effectiveAt!: Date;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	currentValue!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	expectedValue!: DecimalString;

	@ApiProperty({ enum: StockValueResetStatus, default: StockValueResetStatus.DRAFT })
	@IsEnum(StockValueResetStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: StockValueResetStatus.DRAFT })
	status!: StockValueResetStatus;

	/** The integrity finding it was created from. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	findingId?: ID | null;
}
