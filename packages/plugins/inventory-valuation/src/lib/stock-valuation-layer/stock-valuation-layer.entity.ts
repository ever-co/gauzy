import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	CurrencyCode,
	DecimalString,
	ID,
	IStockLayerExplanation,
	IStockValuationLayer,
	StockValuationLayerKind,
	StockValuationPostingState
} from '@gauzy/contracts';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { AmountColumn, InstantColumn, SequenceColumn } from '../shared/valuation-columns';
import { MikroOrmStockValuationLayerRepository } from './repository/mikro-orm-stock-valuation-layer.repository';

/**
 * The value of one stock movement, or of a correction of it, for one valuation key (`stock_valuation_layer`).
 *
 * Append-only: a trigger refuses every update and delete on each database, so a cancellation or a correction is a new
 * layer. The soft delete of the base entity is an update, and is refused with the others.
 */
@ColumnIndex('UQ_stock_valuation_layer_movement_key', ['movementKey'], { unique: true })
@ColumnIndex('IDX_stock_valuation_layer_movement', ['movementId'])
@ColumnIndex('IDX_stock_valuation_layer_key_order', ['keyHash', 'occurredAt', 'sequence'])
@ColumnIndex('IDX_stock_valuation_layer_document', ['documentType', 'documentId'])
@ColumnIndex('IDX_stock_valuation_layer_org_occurred', ['organizationId', 'occurredAt'])
@MultiORMEntity('stock_valuation_layer', { mikroOrmRepository: () => MikroOrmStockValuationLayerRepository })
export class StockValuationLayer extends TenantOrganizationBaseEntity implements IStockValuationLayer {
	@ApiProperty({ enum: StockValuationLayerKind })
	@IsEnum(StockValuationLayerKind)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind!: StockValuationLayerKind;

	/** The stock movement; null on a layer that moves no quantity. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	movementId?: ID | null;

	/** `<movementId>:<keyHash>` on a movement's layer, so a replayed movement writes none twice; null otherwise. */
	@ApiPropertyOptional({ type: () => String, maxLength: 104 })
	@IsOptional()
	@IsString()
	@MaxLength(104)
	@MultiORMColumn({ type: 'varchar', length: 104, nullable: true })
	movementKey?: string | null;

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

	/** The business time of the movement. */
	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	occurredAt!: Date;

	/** The order of the key's layers at one business time. */
	@ApiProperty({ type: () => String })
	@SequenceColumn()
	sequence!: string;

	/** Positive in, negative out, zero on a layer that changes value only. */
	@ApiProperty({ type: () => String })
	@AmountColumn()
	quantity!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	unitCost!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	value!: DecimalString;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	keyValueAfter!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	keyUnitCostAfter!: DecimalString;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	documentType?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	documentId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	documentLineId?: ID | null;

	/** The layer a correction was appended to. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	correctsLayerId?: ID | null;

	/** The recalculation that appended it. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	operationId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	landedCostId?: ID | null;

	/** Dated at the first open date because its outflow lies in a closed period. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	carriedForward!: boolean;

	@ApiProperty({ enum: StockValuationPostingState, default: StockValuationPostingState.NOT_POSTED })
	@IsEnum(StockValuationPostingState)
	@MultiORMColumn({ type: 'varchar', length: 16, default: StockValuationPostingState.NOT_POSTED })
	postingState!: StockValuationPostingState;

	/** Everything the layer's cost was made of. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@IsObject()
	@JsonColumn<IStockLayerExplanation>({ forceType: 'text', nullable: true })
	explanation?: IStockLayerExplanation | null;
}
