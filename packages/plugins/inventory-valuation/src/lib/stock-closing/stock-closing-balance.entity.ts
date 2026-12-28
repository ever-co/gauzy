import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IStockClosing, IStockClosingBalance, IStockClosingOpenLayer } from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn } from '../shared/valuation-columns';
import { MikroOrmStockClosingBalanceRepository } from './repository/mikro-orm-stock-closing-balance.repository';
import { StockClosing } from './stock-closing.entity';

/** One valuation key at the end of a closed period (`stock_closing_balance`). */
@ColumnIndex('UQ_stock_closing_balance_key', ['closingId', 'keyHash'], migrationOwnedUniqueIndex('"deletedAt" IS NULL'))
@MultiORMEntity(
	'stock_closing_balance',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmStockClosingBalanceRepository })
)
export class StockClosingBalance extends TenantOrganizationBaseEntity implements IStockClosingBalance {
	@MultiORMManyToOne(() => StockClosing, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	closing?: IStockClosing;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: StockClosingBalance) => it.closing)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	closingId!: ID;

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
	dimensionSetId?: ID | null;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	quantity!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	value!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	unitCost!: DecimalString;

	/** The incoming layers still open at the period end. */
	@ApiProperty({ type: () => Array })
	@IsArray()
	@JsonColumn<IStockClosingOpenLayer[]>({ forceType: 'text' })
	openLayers!: IStockClosingOpenLayer[];
}
