import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	ProductVariant,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { Manufacturer } from '../manufacturer/manufacturer.entity';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemManufacturerPartRepository } from './repository/mikro-orm-item-manufacturer-part.repository';

/**
 * A manufacturer's part number for a variant. A manufacturer holds a part number once, and a variant has at most one
 * default part, the one documents show.
 */
@ColumnIndex(
	'UQ_item_manufacturer_part_number',
	['organizationId', 'manufacturerId', 'partNumber'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@ColumnIndex(
	'UQ_item_manufacturer_part_default',
	['variantId'],
	migrationOwnedUniqueIndex('"isDefault" = true AND "deletedAt" IS NULL')
)
@MultiORMEntity(
	'item_manufacturer_part',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemManufacturerPartRepository })
)
export class ItemManufacturerPart extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => ProductVariant })
	@MultiORMManyToOne(() => ProductVariant, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	variant: ProductVariant;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemManufacturerPart) => it.variant)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	variantId: ID;

	/** A manufacturer whose part numbers are on record cannot be deleted. */
	@ApiProperty({ type: () => Manufacturer })
	@MultiORMManyToOne(() => Manufacturer, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn()
	manufacturer: Manufacturer;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemManufacturerPart) => it.manufacturer)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	manufacturerId: ID;

	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	partNumber: string;

	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isDefault: boolean;
}
