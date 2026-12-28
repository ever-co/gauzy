import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IStockLayerRemaining, IStockValuationLayer } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { AmountColumn, InstantColumn, SequenceColumn } from '../shared/valuation-columns';
import { StockValuationLayer } from '../stock-valuation-layer/stock-valuation-layer.entity';
import { MikroOrmStockLayerRemainingRepository } from './repository/mikro-orm-stock-layer-remaining.repository';

/**
 * What is left of an incoming layer (`stock_layer_remaining`): its quantity and value less its consumptions. The one
 * part of the ledger that is updated in place; it can always be computed again from the layers and consumptions.
 */
@ColumnIndex('UQ_stock_layer_remaining_layer', ['inLayerId'], { unique: true })
@ColumnIndex('IDX_stock_layer_remaining_key_order', ['keyHash', 'occurredAt', 'sequence'])
@MultiORMEntity('stock_layer_remaining', { mikroOrmRepository: () => MikroOrmStockLayerRemainingRepository })
export class StockLayerRemaining extends TenantOrganizationBaseEntity implements IStockLayerRemaining {
	@MultiORMManyToOne(() => StockValuationLayer, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	inLayer?: IStockValuationLayer;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: StockLayerRemaining) => it.inLayer)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	inLayerId!: ID;

	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	keyHash!: string;

	/** The layer's business time, copied for the order of the queue. */
	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	occurredAt!: Date;

	/** The layer's sequence, copied for the order of the queue. */
	@ApiProperty({ type: () => String })
	@SequenceColumn()
	sequence!: string;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	remainingQuantity!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	remainingValue!: DecimalString;

	/** Every write takes the version it read, so two outflows cannot both consume the same quantity. */
	@ApiProperty({ type: () => Number })
	@VersionedColumn()
	version!: number;
}
