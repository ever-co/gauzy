import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMOneToMany,
	TranslatableBase,
	migrationOwnedTable
} from '@gauzy/core';
import { ItemAttribute } from '../item-attribute/item-attribute.entity';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { ItemAttributeValueTranslation } from './item-attribute-value-translation.entity';
import { MikroOrmItemAttributeValueRepository } from './repository/mikro-orm-item-attribute-value.repository';

/**
 * An allowed value of a list attribute. The abbreviation is joined to the template code to build a variant code,
 * so an attribute holds a value, and an abbreviation, once.
 */
@ColumnIndex(
	'UQ_item_attribute_value_value',
	['attributeId', 'value'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@ColumnIndex(
	'UQ_item_attribute_value_abbreviation',
	['attributeId', 'abbreviation'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL AND "abbreviation" IS NOT NULL')
)
@MultiORMEntity(
	'item_attribute_value',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemAttributeValueRepository })
)
export class ItemAttributeValue extends TranslatableBase {
	@ApiProperty({ type: () => ItemAttribute })
	@MultiORMManyToOne(() => ItemAttribute, (attribute) => attribute.values, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	attribute: ItemAttribute;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemAttributeValue) => it.attribute)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	attributeId: ID;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	value: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	abbreviation?: string;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	position: number;

	@ApiPropertyOptional({ type: () => ItemAttributeValueTranslation, isArray: true })
	@IsOptional()
	@MultiORMOneToMany(() => ItemAttributeValueTranslation, (translation) => translation.reference, {
		eager: true,
		cascade: true
	})
	translations: ItemAttributeValueTranslation[];
}
