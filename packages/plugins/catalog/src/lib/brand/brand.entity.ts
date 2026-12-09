import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	ImageAsset,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMOneToMany,
	TranslatableBase,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { BrandTranslation } from './brand-translation.entity';
import { MikroOrmBrandRepository } from './repository/mikro-orm-brand.repository';

/**
 * A trade name items are sold under. An item has at most one brand, and brands filter pricing rules, reports and
 * item search.
 */
@ColumnIndex('UQ_brand_org_code', ['organizationId', 'code'], migrationOwnedUniqueIndex('"deletedAt" IS NULL'))
@MultiORMEntity('brand', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmBrandRepository }))
export class Brand extends TranslatableBase {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	code: string;

	/** The name in the organization's default language; other languages are translations. */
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

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@IsOptional()
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512, nullable: true })
	website?: string;

	@ApiPropertyOptional({ type: () => ImageAsset })
	@IsOptional()
	@MultiORMManyToOne(() => ImageAsset, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	logo?: ImageAsset;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: Brand) => it.logo)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	logoId?: ID;

	@ApiPropertyOptional({ type: () => BrandTranslation, isArray: true })
	@IsOptional()
	@MultiORMOneToMany(() => BrandTranslation, (translation) => translation.reference, { eager: true, cascade: true })
	translations: BrandTranslation[];
}
