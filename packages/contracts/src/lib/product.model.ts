import { IBasePerTenantAndOrganizationEntityModel, IBasePerTenantEntityModel, ID } from './base-entity.model';
import { ITranslation, ITranslatable } from './translation.model';
import { ITag } from './tag.model';
import { IContact, IContactEntityInput } from './contact.model';
import { IInvoiceItem } from './invoice-item.model';
import { CurrenciesEnum } from './currency.model';
import { IImageAsset, IRelationalImageAsset } from './image-asset.model';

/**
 * What the variants of a template are based on: the values of its attributes, or one variant per manufacturer part.
 */
export enum ProductVariantBasis {
	ATTRIBUTE = 'ATTRIBUTE',
	MANUFACTURER = 'MANUFACTURER'
}

/**
 * The item master columns of a product. All optional: a product saved before them, or by a client that sends none of
 * them, reads and saves as before.
 */
export interface IProductItemMasterFields {
	/** The brand of the catalog plugin; at most one per item. */
	brandId?: ID;
	/** From this instant the item is left out of the item search and code lookup of new documents. */
	endOfLifeAt?: Date;
	warrantyDays?: number;
	shelfLifeDays?: number;
	minOrderQuantity?: number;
	orderMultiple?: number;
	leadTimeDays?: number;
	/** Days added to the purchase lead time as a safety margin. */
	leadTimeBufferDays?: number;
	maxDiscountPercent?: number;
	overDeliveryAllowancePercent?: number;
	overBillingAllowancePercent?: number;
	deferredRevenueMonths?: number;
	deferredExpenseMonths?: number;
	/** The withholding category of the tax engine, whose set adds the constraint. */
	withholdingCategoryId?: ID;
	variantBasis?: ProductVariantBasis;
	/** Marks a template: an item whose variants are what documents and stock use. */
	hasVariants?: boolean;
	/** The name folded for search and duplicate detection (case, accents and spacing removed). */
	normalizedName?: string;
	/** The description as plain text, for search and receipts. */
	plainSummary?: string;
}

export interface IProduct extends IBasePerTenantAndOrganizationEntityModel, IProductItemMasterFields {
	name: string;
	description: string;
	enabled: boolean;
	code: string;
	imageUrl: string;
	featuredImage?: IImageAsset;
	variants?: IProductVariant[];
	optionGroups?: IProductOptionGroupTranslatable[];
	productTypeId: string;
	productCategoryId: string;
	productType?: IProductTypeTranslatable;
	productCategory?: IProductCategoryTranslatable;
	tags?: ITag[];
	language?: string;
}

export interface IProductTranslatable extends ITranslatable<IProductTranslation>, IProductItemMasterFields {
	enabled: boolean;
	code: string;
	imageUrl: string;
	featuredImage?: IImageAsset;
	featuredImageId?: string;
	productType?: IProductTypeTranslatable;
	productTypeId?: string;
	productCategory?: IProductCategoryTranslatable;
	productCategoryId?: string;
	variants?: IProductVariant[];
	optionGroups?: IProductOptionGroupTranslatable[];
	invoiceItems?: IInvoiceItem[];
	warehouses?: IWarehouse[];
	tags?: ITag[];
	gallery?: IImageAsset[];
}

export interface IProductTranslated extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	code: string;
	enabled: boolean;
	imageUrl: string;
	productType?: IProductTypeTranslatable;
	productCategory?: IProductCategoryTranslatable;
	description: string;
	featuredImage?: IImageAsset;
	gallery?: IImageAsset[];
	options?: IProductOption[];
	tags?: ITag[];
	variants?: IProductVariant[];
	productTypeId?: string;
	productCategoryId?: string;
}

export interface IProductTranslation extends ITranslation<IProductTranslatable> {
	name: string;
	description: string;
}
export interface IProductCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	description: string;
	enabled: boolean;
	code: string;
	imageUrl: string;
	type?: IProductTypeTranslatable;
	category?: IProductCategoryTranslatable;
	tags?: ITag[];
	optionGroupUpdateInputs?: IProductOptionGroupTranslatable[];
	optionGroupCreateInputs?: IProductOptionGroupTranslatable[];
	optionGroupDeleteInputs?: IProductOptionGroupTranslatable[];
	optionDeleteInputs?: IProductOptionTranslatable[];
	translations: IProductTranslation[];
	language?: string;
}

export interface IProductTranslatableCreateInput extends ITranslatable<IProductTranslation> {
	enabled: boolean;
	code: string;
	featuredImage?: IImageAsset;
	gallery: IImageAsset[];
	type?: IProductTypeTranslatable;
	category?: IProductCategoryTranslatable;
	tags?: ITag[];
	optionCreateInputs?: IProductOptionTranslatable[];
	optionDeleteInputs?: IProductOptionTranslatable[];
}

export interface IProductFindInput extends IBasePerTenantAndOrganizationEntityModel {
	id?: string;
}

export interface IProductTypeTranslatable extends ITranslatable<IProductTypeTranslation> {
	icon?: string;
	name?: string;
	products?: IProductTranslatable[];
}

export interface IProductTypeTranslation extends ITranslation<IProductTypeTranslatable> {
	name: string;
	description: string;
}

export interface IProductTypeTranslated extends IBasePerTenantAndOrganizationEntityModel {
	icon: string;
	name: string;
	description: string;
}

export interface IProductCategoryTranslatable
	extends ITranslatable<IProductCategoryTranslation>,
		IRelationalImageAsset {
	imageUrl?: string;
	name?: string;
	products?: IProductTranslatable[];
}

export interface IProductCategoryTranslation extends ITranslation<IProductCategoryTranslatable> {
	name: string;
	description: string;
}

export interface IProductCategoryTranslated extends IBasePerTenantAndOrganizationEntityModel {
	imageUrl: string;
	name: string;
	description: string;
}

export interface IProductVariant extends IBasePerTenantAndOrganizationEntityModel, IRelationalImageAsset {
	taxes: number;
	notes: string;
	quantity: number;
	billingInvoicingPolicy: string;
	internalReference: string;
	enabled: boolean;
	price: IProductVariantPrice;
	setting: IProductVariantSetting;
	product?: IProductTranslatable;
	productId?: string;
	options: IProductOptionTranslatable[];
	warehouseProductVariants?: IWarehouseProductVariant[];
}

export interface IVariantCreateInput {
	product: IProductTranslatable;
	optionCombinations: IVariantOptionCombination[];
}

export interface IVariantOptionCombination {
	options: string[];
}

export interface IProductVariantPrice extends IBasePerTenantAndOrganizationEntityModel {
	unitCost: number;
	unitCostCurrency: string;
	retailPrice: number;
	retailPriceCurrency: string;
	productVariant: IProductVariant;
}

export interface IProductVariantSetting extends IBasePerTenantAndOrganizationEntityModel {
	isSubscription: boolean;
	isPurchaseAutomatically: boolean;
	canBeSold: boolean;
	canBePurchased: boolean;
	canBeCharged: boolean;
	canBeRented: boolean;
	isEquipment: boolean;
	trackInventory: boolean;
	isService?: boolean;
	isFixedAsset?: boolean;
	isCustomerProvided?: boolean;
	isSubcontracted?: boolean;
	usedInManufacturing?: boolean;
	/** Delivered to the customer by the supplier. */
	isDropShip?: boolean;
	allowsAlternatives?: boolean;
	isCommissionEligible?: boolean;
	/** A sales bundle parent: the price is on its line, stock and delivery on its component lines. */
	isBundle?: boolean;
	/** An assembled kit: a stock item made of components that stock movements consume. */
	isKit?: boolean;
	/** Set once the variant form wrote this variant's price on the default selling list instead of its price row. */
	priceOnList?: boolean;
	productVariant: IProductVariant;
}

export interface IProductOption extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	code: string;
	product?: IProductTranslatable;
}

export interface IProductOptionTranslated extends IBasePerTenantAndOrganizationEntityModel {
	langCode: string;
	name: string;
	code: string;
	product?: IProductTranslatable;
}

export interface IProductOptionTranslatable extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	code: string;
	product?: IProductTranslatable;
	description?: string;
	group?: IProductOptionGroupTranslatable;
	translations: IProductOptionTranslation[];
}

export interface IProductOptionTranslation extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	description: string;
	reference?: IProductOptionTranslatable;
	languageCode: string;
}

export interface IProductOptionGroupTranslatable extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	product?: IProductTranslatable;
	productId?: string;
	options: IProductOptionTranslatable[];
	translatedOptions?: IProductOptionTranslated[];
	translations: IProductOptionGroupTranslation[];
}

export interface IProductOptionGroupTranslation extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	reference?: IProductOptionGroupTranslatable;
	languageCode: string;
}

/** Why the stock of a location is never offered for sale. Set only on a non-sellable location. */
export enum WarehouseNonSellablePurpose {
	/** Received goods that wait for their quality inspection. */
	INSPECTION_HOLD = 'INSPECTION_HOLD',
	QUARANTINE = 'QUARANTINE',
	DAMAGE = 'DAMAGE',
	/** Samples kept after an inspection. */
	RETAINED_SAMPLE = 'RETAINED_SAMPLE',
	/** Goods customers sent back. */
	RETURNS = 'RETURNS'
}

export interface IWarehouse extends IBasePerTenantAndOrganizationEntityModel, IContactEntityInput {
	name: string;
	email: string;
	description: string;
	code: string;
	active: boolean;
	logo?: IImageAsset;
	logoId?: string;
	products?: IWarehouseProduct[];
	tags?: ITag[];
	/** The group this location belongs to; none on a location at the top. */
	parentId?: ID;
	/** A group holds no stock of its own: it shows the sum of the locations under it. */
	isGroup?: boolean;
	/** The ids from the top location down to this one, as `/<top id>/<id>/`. */
	path?: string;
	isNonSellable?: boolean;
	nonSellablePurpose?: WarehouseNonSellablePurpose;
	/** The location that holds goods dispatched from here until they are received. */
	inTransitWarehouseId?: ID;
	expectedTransitDays?: number;
	/** The customer whose stock is kept here. At most one of the two owners is set. */
	ownerContactId?: ID;
	/** The supplier who holds our own stock here. */
	ownerVendorId?: ID;
}

export interface IWarehouseFindInput extends IBasePerTenantAndOrganizationEntityModel {
	name?: IWarehouse['name'];
	email?: IWarehouse['email'];
}

export interface IMerchant extends IBasePerTenantAndOrganizationEntityModel, IContactEntityInput {
	name: string;
	email: string;
	phone: string;
	code: string;
	active: boolean;
	currency: CurrenciesEnum;
	description: string;
	logo?: IImageAsset;
	logoId?: IImageAsset['id'];
	tags?: ITag[];
	warehouses?: IWarehouse[];
}

export interface IMerchantCreateInput {
	name: string;
	code: string;
	contact: IContact;
	description: string;
	logo: IImageAsset;
	email: string;
	phone: string;
	tags: ITag[];
	currency: string;
	warehouses: IWarehouse[];
	active: boolean;
}

export interface IWarehouseProduct extends IBasePerTenantEntityModel {
	quantity: number;
	/**
	 * Quantity held by open reservations, aggregated over the variants of this product at this
	 * location.
	 */
	reservedQuantity: number;
	warehouse: IWarehouse;
	warehouseId?: string;
	product: IProductTranslatable;
	productId?: string;
	variants: IWarehouseProductVariant[];
}

export interface IWarehouseProductVariant extends IBasePerTenantEntityModel {
	quantity: number;
	/**
	 * Quantity held by open reservations at this level. Availability is derived from it and is never
	 * stored.
	 */
	reservedQuantity: number;
	/**
	 * Buffer that has to stay unsold, subtracted from availability.
	 */
	safetyStock: number;
	/**
	 * Quantity already on its way to this level.
	 */
	incomingQuantity: number;
	/**
	 * The part of `incomingQuantity` that has been dispatched and is on its way.
	 */
	inTransitQuantity?: number;
	/**
	 * Quantity asked for on open requisitions.
	 */
	requestedQuantity?: number;
	/**
	 * Quantity open work orders and the production plan are to add to this level.
	 */
	plannedQuantity?: number;
	/**
	 * How far a hold may exceed the quantity on hand. A null limit means no ceiling was set.
	 */
	backorderLimit: number;
	/**
	 * Whether the level is untracked.
	 */
	isUnlimited: boolean;
	/**
	 * Whether a hold may exceed the quantity on hand at this level.
	 */
	allowBackorder: boolean;
	/**
	 * Optimistic-lock counter.
	 */
	version: number;
	variant: IProductVariant;
}

export interface IWarehouseProductCreateInput extends IBasePerTenantEntityModel {
	productId: String;
	variantIds: String[];
}

export enum BillingInvoicingPolicyEnum {
	QUANTITY_ORDERED = 'Quantity ordered',
	QUANTITY_DELIVERED = 'Quantity Delivered'
}

export enum ProductTypesIconsEnum {
	BRIEFCASE = 'briefcase-outline',
	CAR = 'car-outline',
	COLOR_PALETTE = 'color-palette-outline',
	FLASH = 'flash-outline',
	HOME = 'home-outline',
	GIFT = 'gift-outline',
	HEART = 'heart-outline',
	RADIO_BTN_OFF = 'radio-button-off-outline',
	PIN = 'pin-outline',
	SETTINGS = 'settings-outline',
	STAR = 'star-outline',
	SHOPPING_BAG = 'shopping-bag-outline',
	SHARE = 'share-outline',
	ACTIVITY = 'activity-outline',
	ALERT = 'alert-triangle-outline',
	BULB = 'bulb-outline',
	CHECKMARK = 'checkmark-circle-outline',
	GLOBE = 'globe-2-outline',
	LAYERS = 'layers-outline',
	PHONE = 'phone-outline',
	SHOPPING_CART = 'shopping-cart-outline'
}

export interface OptionCreateInput {
	name: string;
	code: string;
}

export interface VariantCreateInput {
	options: string[];
	optionsFull: IProductOptionTranslatable[];
	isStored: boolean;
	id?: string;
	productId?: string;
}
