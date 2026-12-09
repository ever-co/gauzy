import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMOneToMany,
	Product,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { ItemBundleComponent } from '../item-bundle-component/item-bundle-component.entity';
import { ItemBundleKind } from '../item-master.types';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemBundleRepository } from './repository/mikro-orm-item-bundle.repository';

/**
 * A named version of an item's sales bundle or kit. An item keeps every version of a kind and exactly one of them
 * active: `isActive` of the base entity.
 */
@ColumnIndex(
	'UQ_item_bundle_active',
	['productId', 'kind'],
	migrationOwnedUniqueIndex('"isActive" = true AND "deletedAt" IS NULL')
)
@MultiORMEntity('item_bundle', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemBundleRepository }))
export class ItemBundle extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => Product })
	@MultiORMManyToOne(() => Product, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	product: Product;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemBundle) => it.product)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	productId: ID;

	@ApiProperty({ type: () => String, enum: ItemBundleKind })
	@IsEnum(ItemBundleKind)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	kind: ItemBundleKind;

	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	name: string;

	@ApiProperty({ type: () => Number, default: 1 })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'int', default: 1 })
	version: number;

	@ApiPropertyOptional({ type: () => ItemBundleComponent, isArray: true })
	@IsOptional()
	@MultiORMOneToMany(() => ItemBundleComponent, (component) => component.bundle)
	components?: ItemBundleComponent[];
}
