import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNumber, IsOptional, IsPositive, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	ColumnNumericTransformerPipe,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	ProductVariant,
	TenantOrganizationBaseEntity,
	Unit,
	migrationOwnedTable
} from '@gauzy/core';
import { ItemBundle } from '../item-bundle/item-bundle.entity';
import { IsPositiveAtScale } from '../shared/is-positive-at-scale.validator';
import { MikroOrmItemBundleComponentRepository } from './repository/mikro-orm-item-bundle-component.repository';

const QUANTITY_SCALE = 6;

/** One component line of a bundle or kit version. */
@MultiORMEntity(
	'item_bundle_component',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemBundleComponentRepository })
)
export class ItemBundleComponent extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => ItemBundle })
	@MultiORMManyToOne(() => ItemBundle, (bundle) => bundle.components, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	bundle: ItemBundle;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemBundleComponent) => it.bundle)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	bundleId: ID;

	/** A variant used as a component cannot be deleted; the index on it answers where a variant is used. */
	@ApiProperty({ type: () => ProductVariant })
	@MultiORMManyToOne(() => ProductVariant, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn()
	variant: ProductVariant;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemBundleComponent) => it.variant)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	variantId: ID;

	@ApiProperty({ type: () => Number })
	@IsNumber()
	@IsPositive()
	@IsPositiveAtScale(QUANTITY_SCALE)
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: QUANTITY_SCALE,
		transformer: new ColumnNumericTransformerPipe(QUANTITY_SCALE)
	})
	quantity: number;

	/** The unit of `quantity`; none means the component's stock unit. */
	@ApiPropertyOptional({ type: () => Unit })
	@IsOptional()
	@MultiORMManyToOne(() => Unit, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	unit?: Unit;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ItemBundleComponent) => it.unit)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	unitId?: ID;

	/** The part of the parent's price this component carries. */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsNumber()
	@MultiORMColumn({
		type: 'numeric',
		precision: 9,
		scale: 6,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe(6)
	})
	priceShare?: number;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	description?: string;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	position: number;
}
