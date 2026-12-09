import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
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
import { Brand } from './brand.entity';
import { MikroOrmBrandTranslationRepository } from './repository/mikro-orm-brand-translation.repository';

/** A brand's name and description in one language; a language without one falls back to the brand's own. */
@ColumnIndex(
	'UQ_brand_translation_language',
	['referenceId', 'languageCode'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'brand_translation',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmBrandTranslationRepository })
)
export class BrandTranslation extends TranslationBase {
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

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string;

	@ApiProperty({ type: () => Brand })
	@MultiORMManyToOne(() => Brand, (brand) => brand.translations, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	reference: Brand;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BrandTranslation) => it.reference)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	referenceId: ID;
}
