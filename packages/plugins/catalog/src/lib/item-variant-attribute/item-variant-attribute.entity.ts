import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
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
	migrationOwnedTable
} from '@gauzy/core';
import { ItemAttribute } from '../item-attribute/item-attribute.entity';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemVariantAttributeRepository } from './repository/mikro-orm-item-variant-attribute.repository';

/**
 * The value of a range or a text attribute on a variant, exactly one of the two. The values of a list attribute are
 * the variant's options, never rows here.
 */
@ColumnIndex(
	'UQ_item_variant_attribute',
	['variantId', 'attributeId'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'item_variant_attribute',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemVariantAttributeRepository })
)
export class ItemVariantAttribute extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => ProductVariant })
	@MultiORMManyToOne(() => ProductVariant, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	variant: ProductVariant;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemVariantAttribute) => it.variant)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	variantId: ID;

	/** An attribute a variant holds a value of cannot be deleted. */
	@ApiProperty({ type: () => ItemAttribute })
	@MultiORMManyToOne(() => ItemAttribute, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn()
	attribute: ItemAttribute;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemVariantAttribute) => it.attribute)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	attributeId: ID;

	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsNumber()
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe(6)
	})
	numericValue?: number;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	textValue?: string;
}
