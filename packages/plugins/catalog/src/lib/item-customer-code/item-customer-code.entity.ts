import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	ContactGroup,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	OrganizationContact,
	Product,
	ProductVariant,
	TenantOrganizationBaseEntity,
	migrationOwnedTable
} from '@gauzy/core';
import { migrationOwnedUniqueIndex } from '../shared/migration-owned-unique-index';
import { MikroOrmItemCustomerCodeRepository } from './repository/mikro-orm-item-customer-code.repository';

/**
 * A customer's, or a customer group's, own code for an item or one of its variants: exactly one of the two owners.
 * `ownerKey` folds the owner into one value (`contact:<contactId>` or `group:<contactGroupId>`) that
 * `ItemCustomerCodeSubscriber` derives from the owner on every create and update, so an owner holds a code once on
 * every database.
 */
@ColumnIndex(
	'UQ_item_customer_code_owner_code',
	['organizationId', 'ownerKey', 'code'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@ColumnIndex('IDX_item_customer_code_org_code', ['organizationId', 'code'])
@MultiORMEntity(
	'item_customer_code',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmItemCustomerCodeRepository })
)
export class ItemCustomerCode extends TenantOrganizationBaseEntity {
	@ApiProperty({ type: () => Product })
	@MultiORMManyToOne(() => Product, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	product: Product;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ItemCustomerCode) => it.product)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', relationId: true })
	productId: ID;

	@ApiPropertyOptional({ type: () => ProductVariant })
	@IsOptional()
	@MultiORMManyToOne(() => ProductVariant, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	variant?: ProductVariant;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ItemCustomerCode) => it.variant)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	variantId?: ID;

	@ApiPropertyOptional({ type: () => OrganizationContact })
	@IsOptional()
	@MultiORMManyToOne(() => OrganizationContact, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	contact?: OrganizationContact;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ItemCustomerCode) => it.contact)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	contactId?: ID;

	@ApiPropertyOptional({ type: () => ContactGroup })
	@IsOptional()
	@MultiORMManyToOne(() => ContactGroup, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	contactGroup?: ContactGroup;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ItemCustomerCode) => it.contactGroup)
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	contactGroupId?: ID;

	@ApiProperty({ type: () => String, maxLength: 48 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(48)
	@MultiORMColumn({ type: 'varchar', length: 48 })
	ownerKey: string;

	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	code: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@IsOptional()
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512, nullable: true })
	description?: string;
}
