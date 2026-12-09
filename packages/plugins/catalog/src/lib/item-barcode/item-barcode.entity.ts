import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	ProductVariant,
	TenantOrganizationBaseEntity,
	Unit,
	migrationOwnedTable
} from '@gauzy/core';
import { ItemBarcodeType } from '../item-master.types';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemBarcodeRepository } from './repository/mikro-orm-item-barcode.repository';

/**
 * One scannable code of a variant. A code is held once per organization, and a variant has at most one primary
 * code: the one copied into the variant's own `barcode`, which the existing forms and reads use.
 */
@ColumnIndex('UQ_item_barcode_org_code', ['organizationId', 'code'], migrationOwnedUniqueIndex('"deletedAt" IS NULL'))
@ColumnIndex(
	'UQ_item_barcode_primary',
	['variantId'],
	migrationOwnedUniqueIndex('"isPrimary" = true AND "deletedAt" IS NULL')
)
@MultiORMEntity('item_barcode', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemBarcodeRepository }))
export class ItemBarcode extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => ProductVariant })
	@MultiORMManyToOne(() => ProductVariant, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	variant: ProductVariant;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemBarcode) => it.variant)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	variantId: ID;

	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	code: string;

	@ApiProperty({ type: () => String, enum: ItemBarcodeType })
	@IsEnum(ItemBarcodeType)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	type: ItemBarcodeType;

	/** The unit one scan counts; none means the stock unit. */
	@ApiPropertyOptional({ type: () => Unit })
	@IsOptional()
	@MultiORMManyToOne(() => Unit, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	unit?: Unit;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ItemBarcode) => it.unit)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	unitId?: ID;

	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isPrimary: boolean;
}
