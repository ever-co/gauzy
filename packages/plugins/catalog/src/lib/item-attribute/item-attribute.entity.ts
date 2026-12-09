import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import {
	ColumnIndex,
	ColumnNumericTransformerPipe,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMOneToMany,
	TranslatableBase,
	migrationOwnedTable
} from '@gauzy/core';
import { ItemAttributeValue } from '../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeKind } from '../item-master.types';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { ItemAttributeTranslation } from './item-attribute-translation.entity';
import { MikroOrmItemAttributeRepository } from './repository/mikro-orm-item-attribute.repository';

/**
 * An organization-wide property variants differ by: a list of values, a numeric range with a step, or free text.
 * The range bounds and step apply to a range attribute only.
 */
@ColumnIndex('UQ_item_attribute_org_code', ['organizationId', 'code'], migrationOwnedUniqueIndex('"deletedAt" IS NULL'))
@MultiORMEntity('item_attribute', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemAttributeRepository }))
export class ItemAttribute extends TranslatableBase {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	code: string;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name: string;

	@ApiProperty({ type: () => String, enum: ItemAttributeKind })
	@IsEnum(ItemAttributeKind)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind: ItemAttributeKind;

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
	rangeMin?: number;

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
	rangeMax?: number;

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
	rangeStep?: number;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	position: number;

	@ApiPropertyOptional({ type: () => ItemAttributeTranslation, isArray: true })
	@IsOptional()
	@MultiORMOneToMany(() => ItemAttributeTranslation, (translation) => translation.reference, {
		eager: true,
		cascade: true
	})
	translations: ItemAttributeTranslation[];

	@ApiPropertyOptional({ type: () => ItemAttributeValue, isArray: true })
	@IsOptional()
	@MultiORMOneToMany(() => ItemAttributeValue, (value) => value.attribute)
	values?: ItemAttributeValue[];
}
