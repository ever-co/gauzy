import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CurrencyCode, DecimalString, ID, IStockStandardCost } from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn, InstantColumn } from '../shared/valuation-columns';
import { MikroOrmStockStandardCostRepository } from './repository/mikro-orm-stock-standard-cost.repository';

/**
 * A dated standard unit cost of an item (`stock_standard_cost`): the schedule the variant's single cost price cannot
 * hold. The effective one becomes that cost price when it is applied.
 */
@ColumnIndex(
	'UQ_stock_standard_cost_variant_from',
	['organizationId', 'variantId', 'effectiveFrom'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'stock_standard_cost',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmStockStandardCostRepository })
)
export class StockStandardCost extends TenantOrganizationBaseEntity implements IStockStandardCost {
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	unitCost!: DecimalString;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	effectiveFrom!: Date;

	/** When it revalued the stock on hand and became the variant's cost price; null until then. */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@InstantColumn({ nullable: true })
	appliedAt?: Date | null;
}
