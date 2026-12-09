import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsArray,
	IsDateString,
	IsEnum,
	IsNotEmpty,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min
} from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IItemCompleteness, ItemCompletenessField } from '@gauzy/contracts';
import {
	ColumnIndex,
	ColumnNumericTransformerPipe,
	JsonArrayColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	Product,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemCompletenessRepository } from './repository/mikro-orm-item-completeness.repository';

const SCORE_SCALE = 4;

/**
 * How complete an item is for one channel and one language: the share of the fields the organization requires that
 * it has, and the ones it lacks. A row without a channel is the score over every channel, held once per item and
 * language like a channel's own.
 */
@ColumnIndex(
	'UQ_item_completeness_channel',
	['productId', 'channelId', 'languageCode'],
	migrationOwnedUniqueIndex('"channelId" IS NOT NULL AND "deletedAt" IS NULL')
)
@ColumnIndex(
	'UQ_item_completeness_all_channels',
	['productId', 'languageCode'],
	migrationOwnedUniqueIndex('"channelId" IS NULL AND "deletedAt" IS NULL')
)
@MultiORMEntity(
	'item_completeness',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemCompletenessRepository })
)
export class ItemCompleteness extends TenantOrganizationBaseEntity implements IItemCompleteness {
	@ApiProperty({ type: () => Product })
	@MultiORMManyToOne(() => Product, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	product: Product;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemCompleteness) => it.product)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	productId: ID;

	/**
	 * The channel is a platform table: the catalogue stores its id, and the migration owns the constraint that
	 * removes the channel's scores with it.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	channelId?: ID;

	@ApiProperty({ type: () => String, maxLength: 8 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(8)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	languageCode: string;

	@ApiProperty({ type: () => Number, minimum: 0, maximum: 1 })
	@IsNumber()
	@Min(0)
	@Max(1)
	@MultiORMColumn({
		type: 'numeric',
		precision: 5,
		scale: SCORE_SCALE,
		transformer: new ColumnNumericTransformerPipe(SCORE_SCALE)
	})
	score: number;

	@ApiProperty({ type: () => String, enum: ItemCompletenessField, isArray: true })
	@IsArray()
	@IsEnum(ItemCompletenessField, { each: true })
	@JsonArrayColumn<ItemCompletenessField>({ forceType: 'text' })
	missing: ItemCompletenessField[];

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@MultiORMColumn()
	computedAt: Date;
}
