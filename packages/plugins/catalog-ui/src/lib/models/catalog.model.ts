import {
	ChannelStatus,
	IBasePerTenantAndOrganizationEntityModel,
	ID,
	IImageAsset,
	ITag,
	IUnit
} from '@gauzy/contracts';

/**
 * What the catalog's routes answer. The vocabularies belong to the API's catalog plugin, which no package of the web
 * app imports, so the values are restated here as the routes write them.
 */

/** Where a row stands on one channel, and where a collection stands in its life. */
export enum PublicationStatus {
	DRAFT = 'DRAFT',
	ACTIVE = 'ACTIVE',
	ARCHIVED = 'ARCHIVED'
}

export enum CollectionType {
	/** Its members are the ones put into it, in their order. */
	MANUAL = 'MANUAL',
	/** Its members follow from its rules. */
	RULE_BASED = 'RULE_BASED',
	/** Both. */
	HYBRID = 'HYBRID'
}

export enum ProductRelationType {
	RELATED = 'RELATED',
	UPSELL = 'UPSELL',
	CROSS_SELL = 'CROSS_SELL',
	ACCESSORY = 'ACCESSORY',
	SPARE_PART = 'SPARE_PART'
}

/** Who a write is for. */
export interface ICatalogScope {
	organizationId: ID;
	tenantId?: ID;
}

export interface ICatalogCollection extends IBasePerTenantAndOrganizationEntityModel {
	id: ID;
	name: string;
	slug: string;
	description?: string | null;
	type: CollectionType;
	parentId?: ID | null;
	sortOrder: number;
	status: PublicationStatus;
	startsAt?: string | Date | null;
	endsAt?: string | Date | null;
	isFeatured: boolean;
	/** The buyer whose saved list this is; empty for a collection of the shop. */
	customerId?: ID | null;
}

/** What the collection form writes. */
export type ICollectionChange = Pick<ICatalogCollection, 'name' | 'slug' | 'sortOrder' | 'status' | 'isFeatured'> & {
	description: string | null;
	parentId: ID | null;
	startsAt: string | null;
	endsAt: string | null;
};

export interface ICollectionProduct {
	id: ID;
	productId: ID;
	position: number;
	product?: { id: ID; code?: string };
}

export interface ICollectionVariant {
	id: ID;
	variantId: ID;
	position: number;
	variant?: ICatalogVariant;
}

/** The presence of a product, a variant or a collection on one channel. */
export interface IChannelPublication {
	id?: ID;
	channelId: ID;
	status: PublicationStatus;
	publishedAt?: string | Date | null;
	unpublishedAt?: string | Date | null;
}

export interface ICatalogChannel {
	id: ID;
	name: string;
	code: string;
	status: ChannelStatus;
	isDefault: boolean;
}

export interface IProductRelation {
	id: ID;
	productId: ID;
	relatedProductId: ID;
	type: ProductRelationType;
	position: number;
	relatedProduct?: { id: ID; code?: string };
}

export interface IVariantMedia {
	id: ID;
	imageAssetId: ID;
	position: number;
	isPrimary: boolean;
}

export interface IVariantTag {
	id: ID;
	tagId: ID;
	tag?: ITag;
}

/** An item as the lists and pickers show it. */
export interface ICatalogItem {
	id: ID;
	name: string;
	code: string;
	imageUrl: string | null;
	/** Set only when the item cannot be sold whatever its channels say: switched off, a draft or archived. */
	notSold: ItemNotSold | null;
}

export type ItemNotSold = 'DISABLED' | 'DRAFT' | 'ARCHIVED';

export interface ICatalogVariant {
	id: ID;
	organizationId?: ID | null;
	productId?: ID;
	internalReference?: string | null;
	enabled?: boolean;
	image?: IImageAsset | null;
	options?: { name?: string }[];
}

export interface IUnitFamily extends IBasePerTenantAndOrganizationEntityModel {
	id: ID;
	code: string;
	name: string;
	isSystem: boolean;
}

/** What the unit form writes; the family and the code are stated once, when the unit is made. */
export interface IUnitChange extends Pick<IUnit, 'name' | 'decimalPlaces'> {
	symbol: string;
	/** Left out where it stays the same, as it always does for the unit its family is measured in. */
	factor?: string;
}

export interface IUnitCreate extends IUnitChange {
	categoryId: ID;
	code: string;
}
