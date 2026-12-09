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
import { ItemAttribute } from './item-attribute.entity';
import { MikroOrmItemAttributeTranslationRepository } from './repository/mikro-orm-item-attribute-translation.repository';

/** An attribute's name in one language; a language without one falls back to the attribute's own. */
@ColumnIndex(
	'UQ_item_attribute_translation_language',
	['referenceId', 'languageCode'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'item_attribute_translation',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemAttributeTranslationRepository })
)
export class ItemAttributeTranslation extends TranslationBase {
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
	name: string;

	@ApiProperty({ type: () => ItemAttribute })
	@MultiORMManyToOne(() => ItemAttribute, (attribute) => attribute.translations, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	reference: ItemAttribute;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemAttributeTranslation) => it.reference)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	referenceId: ID;
}
