import {
	JoinColumn,
	JoinTable,
	RelationId
} from 'typeorm';
import {
	ApiProperty,
	ApiPropertyOptional
} from '@nestjs/swagger';
import {
	IsBoolean,
	IsEnum,
	IsInt,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	MaxLength,
	Min,
	Validate
} from 'class-validator';
import {
	IContact,
	ID,
	IImageAsset,
	IMerchant,
	ITag,
	IWarehouse,
	IWarehouseProduct,
	WarehouseNonSellablePurpose
} from '@gauzy/contracts';
import {
	Contact,
	Tag,
	TenantOrganizationBaseEntity,
	ImageAsset,
	Merchant
} from '../core/entities/internal';
import { WarehouseProduct } from './warehouse-product.entity';
import {
	ColumnIndex,
	DELETED_KEY,
	JsonColumn,
	MigrationKeyColumns,
	MigrationPartialUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToMany,
	MultiORMManyToOne,
	MultiORMOneToMany,
	MultiORMOneToOne
} from './../core/decorators/entity';
import { WarehouseType } from '../core/enums/kernel-extension.enums';
import { MikroOrmWarehouseRepository } from './repository/mikro-orm-warehouse.repository';
import { SingleLocationOwnerConstraint } from './single-location-owner.constraint';

/**
 * The stock location and its role in the network.
 *
 * A warehouse already modelled where stock sits; what the allocation strategy needs is *what kind* of
 * place it is, how it ranks against the other locations that could serve the same line, whether it
 * can be picked up from and whether it ships. `sellerId` is a seller's own location and is created
 * without its foreign key, because the seller table belongs to the marketplace package.
 *
 * The locations of an organization form a tree: `parentId` names the group a location belongs to, and
 * `path` repeats the ids above it, so the figures of a group are read with one prefix match. The four
 * references of the tree are plain columns rather than relations, so both ORMs write them; their foreign
 * keys are created by `AddStockLocationTree1791000085900`.
 */
@ColumnIndex('IDX_warehouse_org_type_priority', ['organizationId', 'type', 'priority'], {
	where: '"deletedAt" IS NULL'
})
@ColumnIndex('IDX_warehouse_org_fulfillment', ['organizationId', 'isFulfillmentLocation'], {
	where: '"deletedAt" IS NULL'
})
@ColumnIndex('IDX_warehouse_seller', ['sellerId', 'isFulfillmentLocation'], {
	where: '"sellerId" IS NOT NULL AND "deletedAt" IS NULL'
})
@ColumnIndex('IDX_warehouse_org_parent', ['organizationId', 'parentId'])
@MigrationPartialUniqueIndex(
	'UQ_warehouse_parent_purpose',
	['parentId', 'nonSellablePurpose'],
	'"parentId" IS NOT NULL AND "nonSellablePurpose" IS NOT NULL AND "deletedAt" IS NULL',
	['parentId', 'nonSellablePurpose', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@MultiORMEntity('warehouse', { mikroOrmRepository: () => MikroOrmWarehouseRepository })
export class Warehouse extends TenantOrganizationBaseEntity implements IWarehouse {

	@ApiProperty({ type: () => String })
	@MultiORMColumn()
	name: string;

	@ApiProperty({ type: () => String })
	@MultiORMColumn()
	code: string;

	@ApiProperty({ type: () => String })
	@MultiORMColumn()
	email: string;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ nullable: true })
	description: string;

	@ApiPropertyOptional({ type: () => Boolean })
	@MultiORMColumn({ default: true })
	active: boolean;

	/**
	 * The kind of location this is. It decides which locations the allocation strategy may pick and
	 * whether the stock held there is own stock or a supplier's.
	 */
	@ApiPropertyOptional({ type: () => String, enum: WarehouseType, default: WarehouseType.WAREHOUSE })
	@IsOptional()
	@IsEnum(WarehouseType)
	@MultiORMColumn({ type: 'simple-enum', enum: WarehouseType, default: WarehouseType.WAREHOUSE })
	type?: WarehouseType;

	/**
	 * Allocation preference when several locations can serve a line; lower wins.
	 */
	@ApiPropertyOptional({ type: () => Number, default: 0 })
	@IsOptional()
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	priority?: number;

	/**
	 * The location can be selected as an in-store pickup point.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isPickupLocation?: boolean;

	/**
	 * The location may ship. False on a virtual or dropship placeholder that only aggregates.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: true })
	isFulfillmentLocation?: boolean;

	/**
	 * Geocoding for pickup search and for distance-based allocation.
	 */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsNumber()
	@MultiORMColumn({ type: 'numeric', precision: 10, scale: 6, nullable: true })
	latitude?: number;

	/**
	 * Longitude of the same point.
	 */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsNumber()
	@MultiORMColumn({ type: 'numeric', precision: 10, scale: 6, nullable: true })
	longitude?: number;

	/**
	 * IANA zone used for the daily cutoff and for local reporting.
	 */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	timezone?: string;

	/**
	 * `HH:mm` local time after which an order ships the next working day.
	 */
	@ApiPropertyOptional({ type: () => String, maxLength: 5 })
	@IsOptional()
	@IsString()
	@MaxLength(5)
	@MultiORMColumn({ type: 'varchar', length: 5, nullable: true })
	cutoffTime?: string;

	/**
	 * Set when the location is a seller's own; null for a platform location. It is what makes the
	 * seller-scoped allocation and fulfilment reads possible. The constraint is added by the
	 * marketplace package's set, which creates the seller table.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sellerId?: ID;

	/**
	 * The group this location belongs to; null on a location at the top, as every location was before the
	 * tree. PostgreSQL and MySQL refuse to delete a location while others are under it.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	parentId?: ID;

	/**
	 * A group holds no stock of its own: it shows the sum of the locations under it.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isGroup?: boolean;

	/**
	 * The ids from the top location down to this one, as `/<top id>/<id>/`. Null until the location is
	 * placed in the tree.
	 */
	@ApiPropertyOptional({ type: () => String, maxLength: 1024 })
	@IsOptional()
	@IsString()
	@MaxLength(1024)
	@MultiORMColumn({ type: 'varchar', length: 1024, nullable: true })
	path?: string;

	/**
	 * The stock kept here is never offered for sale.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isNonSellable?: boolean;

	/**
	 * What a non-sellable location is for. A parent has at most one live location per purpose.
	 */
	@ApiPropertyOptional({ type: () => String, enum: WarehouseNonSellablePurpose })
	@IsOptional()
	@IsEnum(WarehouseNonSellablePurpose)
	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	nonSellablePurpose?: WarehouseNonSellablePurpose;

	/**
	 * The in-transit location that holds goods dispatched from here until they are received.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	inTransitWarehouseId?: ID;

	/**
	 * How many days goods dispatched from here are expected to travel.
	 */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', nullable: true })
	expectedTransitDays?: number;

	/**
	 * The customer whose stock is kept here: it is not our stock, and not valued.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	ownerContactId?: ID;

	/**
	 * The supplier who holds our own stock here, a subcontractor for example. Never set together with
	 * `ownerContactId`.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@Validate(SingleLocationOwnerConstraint)
	@MultiORMColumn({ type: 'uuid', nullable: true })
	ownerVendorId?: ID;

	/**
	 * Tenant extras (dock count, carrier accounts).
	 */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<Record<string, unknown>>({ nullable: true })
	metadata?: Record<string, unknown>;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/**
	 * ImageAsset
	 */
	@ApiProperty({ type: () => ImageAsset })
	@MultiORMManyToOne(() => ImageAsset, (imageAsset) => imageAsset.warehouses, {
		/** Indicates if relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	logo?: IImageAsset;

	@ApiProperty({ type: () => String })
	@RelationId((it: Warehouse) => it.logo)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	logoId?: string;

	/*
	|--------------------------------------------------------------------------
	| @OneToOne
	|--------------------------------------------------------------------------
	*/

	/**
	 * Contact
	 */
	@MultiORMOneToOne(() => Contact, {
		/** Indicates if relation column value can be nullable or not. */
		nullable: true,

		/** If set to true then it means that related object can be allowed to be inserted or updated in the database. */
		cascade: true,

		/** Database cascade action on delete. */
		onDelete: 'CASCADE',

		/** This column is a boolean flag indicating whether the current entity is the 'owning' side of a relationship.  */
		owner: true
	})
	@JoinColumn()
	contact?: IContact;

	@ApiProperty({ type: () => String })
	@RelationId((it: Warehouse) => it.contact)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	contactId?: IContact['id'];

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	/**
	 * WarehouseProduct
	 */
	@ApiProperty({ type: () => WarehouseProduct, isArray: true })
	@MultiORMOneToMany(() => WarehouseProduct, (warehouseProduct) => warehouseProduct.warehouse, {
		cascade: true
	})
	@JoinColumn()
	products?: IWarehouseProduct[];

	/*
	|--------------------------------------------------------------------------
	| @ManyToMany
	|--------------------------------------------------------------------------
	*/

	/**
	 * Warehouse Tags
	 */
	@MultiORMManyToMany(() => Tag, (it) => it.warehouses, {
		/** Defines the database cascade action on update. */
		onUpdate: 'CASCADE',
		/** Defines the database cascade action on delete. */
		onDelete: 'CASCADE',
		/** Indicates that this entity (Warehouse) is the owner side of the relationship. */
		owner: true,
		/** Specifies the name of the pivot table in the database. */
		pivotTable: 'tag_warehouse',
		joinColumn: 'warehouseId',
		inverseJoinColumn: 'tagId',
	})
	@JoinTable({
		/** Specifies the name of the pivot table in the database. */
		name: 'tag_warehouse'
	})
	tags?: ITag[];

	/**
	 * Merchants
	 */
	@MultiORMManyToMany(() => Merchant, (it) => it.warehouses, {
		/** Defines the database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	merchants?: IMerchant[];
}
