import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO31661Alpha2, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	ImageAsset,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmManufacturerRepository } from './repository/mikro-orm-manufacturer.repository';

/** The maker of items, whose part numbers are shown on documents and found by the item search. */
@ColumnIndex(
	'UQ_manufacturer_org_short_name',
	['organizationId', 'shortName'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity('manufacturer', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmManufacturerRepository }))
export class Manufacturer extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	shortName: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	fullName?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@IsOptional()
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512, nullable: true })
	website?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 2 })
	@IsOptional()
	@IsISO31661Alpha2()
	@MultiORMColumn({ type: 'varchar', length: 2, nullable: true })
	countryCode?: string;

	@ApiPropertyOptional({ type: () => ImageAsset })
	@IsOptional()
	@MultiORMManyToOne(() => ImageAsset, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	logo?: ImageAsset;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: Manufacturer) => it.logo)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	logoId?: ID;
}
