import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { DecimalString, ID, IStockLayerConsumption, IStockValuationLayer } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn } from '../shared/valuation-columns';
import { StockValuationLayer } from '../stock-valuation-layer/stock-valuation-layer.entity';
import { MikroOrmStockLayerConsumptionRepository } from './repository/mikro-orm-stock-layer-consumption.repository';

/**
 * One incoming layer an outflow consumed (`stock_layer_consumption`). Append-only, by the same triggers as the layers
 * it joins.
 */
@ColumnIndex('IDX_stock_layer_consumption_out', ['outLayerId'])
@ColumnIndex('IDX_stock_layer_consumption_in', ['inLayerId'])
@MultiORMEntity('stock_layer_consumption', { mikroOrmRepository: () => MikroOrmStockLayerConsumptionRepository })
export class StockLayerConsumption extends TenantOrganizationBaseEntity implements IStockLayerConsumption {
	/** The layer of the outflow. */
	@MultiORMManyToOne(() => StockValuationLayer, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	outLayer?: IStockValuationLayer;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: StockLayerConsumption) => it.outLayer)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	outLayerId!: ID;

	/** The incoming layer it drew from. */
	@MultiORMManyToOne(() => StockValuationLayer, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	inLayer?: IStockValuationLayer;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: StockLayerConsumption) => it.inLayer)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	inLayerId!: ID;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	quantity!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	unitCost!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	value!: DecimalString;
}
