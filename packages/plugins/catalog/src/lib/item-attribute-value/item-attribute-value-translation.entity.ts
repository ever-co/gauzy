import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TranslationBase,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { ItemAttributeValue } from './item-attribute-value.entity';
import { MikroOrmItemAttributeValueTranslationRepository } from './repository/mikro-orm-item-attribute-value-translation.repository';

/** An attribute value in one language; a language without one falls back to the value itself. */
@ColumnIndex(
	'UQ_item_attribute_value_translation_language',
	['referenceId', 'languageCode'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'item_attribute_value_translation',
	migrationOwnedTable({
		mikroOrmRepository: () => MikroOrmItemAttributeValueTranslationRepository
	})
)
export class ItemAttributeValueTranslation extends TranslationBase {
	@ApiProperty({ type: () => String, maxLength: 8 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(8)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	languageCode: string;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	value: string;

	@ApiProperty({ type: () => ItemAttributeValue })
	@MultiORMManyToOne(() => ItemAttributeValue, (attributeValue) => attributeValue.translations, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	reference: ItemAttributeValue;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemAttributeValueTranslation) => it.reference)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	referenceId: ID;
}
