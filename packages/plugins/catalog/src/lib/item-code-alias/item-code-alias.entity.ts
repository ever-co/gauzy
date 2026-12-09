import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	Product,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemCodeAliasRepository } from './repository/mikro-orm-item-code-alias.repository';

/**
 * A code an item had before, still found by the search and the lookup. The item is part of the key: while item
 * codes need not be unique, two items that shared a code each keep it as an old code.
 */
@ColumnIndex(
	'UQ_item_code_alias_product_code',
	['organizationId', 'productId', 'code'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@ColumnIndex('IDX_item_code_alias_org_code', ['organizationId', 'code'])
@MultiORMEntity('item_code_alias', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemCodeAliasRepository }))
export class ItemCodeAlias extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => Product })
	@MultiORMManyToOne(() => Product, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	product: Product;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemCodeAlias) => it.product)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	productId: ID;

	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	code: string;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	retiredAt?: Date;
}
