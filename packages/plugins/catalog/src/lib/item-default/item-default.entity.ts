import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { ItemDefaultField, ItemDefaultOwnerType } from '../item-master.types';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemDefaultRepository } from './repository/mikro-orm-item-default.repository';

/**
 * A default value set on a brand or an item group. An item's own values are its columns and the organization's are
 * settings, so this table holds only those two levels, one value per owner and field. `ownerId` names a brand or a
 * product category, by `ownerType`.
 */
@ColumnIndex(
	'UQ_item_default_owner_field',
	['organizationId', 'ownerType', 'ownerId', 'field'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity('item_default', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemDefaultRepository }))
export class ItemDefault extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => String, enum: ItemDefaultOwnerType })
	@IsEnum(ItemDefaultOwnerType)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	ownerType: ItemDefaultOwnerType;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	ownerId: ID;

	@ApiProperty({ type: () => String, enum: ItemDefaultField })
	@IsEnum(ItemDefaultField)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	field: ItemDefaultField;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	value: string;
}
