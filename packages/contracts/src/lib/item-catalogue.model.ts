import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { DecimalString } from './money.model';
import { IProductVariantSetting } from './product.model';
import { ITranslatable, ITranslation } from './translation.model';

/**
 * The item master: the marks that decide where an item may be used, the catalogue records around an item, and the
 * answers of the catalogue reads. Bulk changes, duplicate candidates and merges of items are records of the data
 * exchange layer, not shapes of this file.
 */

/** A mark deciding which documents and engines may use an item, in any combination. */
export enum ItemKind {
	STOCK_ITEM = 'STOCK_ITEM',
	SOLD = 'SOLD',
	PURCHASED = 'PURCHASED',
	SERVICE = 'SERVICE',
	FIXED_ASSET = 'FIXED_ASSET',
	CUSTOMER_PROVIDED = 'CUSTOMER_PROVIDED',
	SUBCONTRACTED = 'SUBCONTRACTED',
	USED_IN_MANUFACTURING = 'USED_IN_MANUFACTURING',
	DROP_SHIP = 'DROP_SHIP',
	ALLOWS_ALTERNATIVES = 'ALLOWS_ALTERNATIVES',
	COMMISSION_ELIGIBLE = 'COMMISSION_ELIGIBLE',
	BUNDLE = 'BUNDLE',
	KIT = 'KIT',
	SUBSCRIPTION = 'SUBSCRIPTION',
	RENTABLE = 'RENTABLE',
	CHARGEABLE = 'CHARGEABLE',
	EQUIPMENT = 'EQUIPMENT'
}

/** A boolean column of the variant setting. */
export type ItemKindSettingField = {
	[Field in keyof IProductVariantSetting]-?: IProductVariantSetting[Field] extends boolean ? Field : never;
}[keyof IProductVariantSetting];

/** The variant setting column that holds each kind. */
export const ITEM_KIND_SETTING_FIELD: Readonly<Record<ItemKind, ItemKindSettingField>> = Object.freeze({
	[ItemKind.STOCK_ITEM]: 'trackInventory',
	[ItemKind.SOLD]: 'canBeSold',
	[ItemKind.PURCHASED]: 'canBePurchased',
	[ItemKind.SERVICE]: 'isService',
	[ItemKind.FIXED_ASSET]: 'isFixedAsset',
	[ItemKind.CUSTOMER_PROVIDED]: 'isCustomerProvided',
	[ItemKind.SUBCONTRACTED]: 'isSubcontracted',
	[ItemKind.USED_IN_MANUFACTURING]: 'usedInManufacturing',
	[ItemKind.DROP_SHIP]: 'isDropShip',
	[ItemKind.ALLOWS_ALTERNATIVES]: 'allowsAlternatives',
	[ItemKind.COMMISSION_ELIGIBLE]: 'isCommissionEligible',
	[ItemKind.BUNDLE]: 'isBundle',
	[ItemKind.KIT]: 'isKit',
	[ItemKind.SUBSCRIPTION]: 'isSubscription',
	[ItemKind.RENTABLE]: 'canBeRented',
	[ItemKind.CHARGEABLE]: 'canBeCharged',
	[ItemKind.EQUIPMENT]: 'isEquipment'
});

export enum ItemBarcodeType {
	EAN_13 = 'EAN_13',
	EAN_8 = 'EAN_8',
	UPC_A = 'UPC_A',
	GTIN_14 = 'GTIN_14',
	ISBN = 'ISBN',
	ISSN = 'ISSN',
	CODE_128 = 'CODE_128',
	CODE_39 = 'CODE_39',
	QR = 'QR',
	/** No check digit: what a barcode written through the existing variant forms is stored as. */
	INTERNAL = 'INTERNAL'
}

export enum ItemAttributeKind {
	/** A list of values; the values a variant has are its options. */
	LIST = 'LIST',
	RANGE = 'RANGE',
	TEXT = 'TEXT'
}

export enum ItemBundleKind {
	/** Sold as one line; stock and delivery work on its component lines. */
	BUNDLE = 'BUNDLE',
	/** A stock item assembled from its components and taken apart again by stock documents. */
	KIT = 'KIT'
}

/** Who holds a default value besides the item itself and the organization. */
export enum ItemDefaultOwnerType {
	BRAND = 'BRAND',
	GROUP = 'GROUP'
}

export enum ItemDefaultField {
	STOCK_LOCATION = 'STOCK_LOCATION',
	SUPPLIER = 'SUPPLIER',
	SALES_UNIT = 'SALES_UNIT',
	PURCHASE_UNIT = 'PURCHASE_UNIT',
	TAX_CATEGORY = 'TAX_CATEGORY',
	MIN_ORDER_QUANTITY = 'MIN_ORDER_QUANTITY',
	ORDER_MULTIPLE = 'ORDER_MULTIPLE',
	LEAD_TIME = 'LEAD_TIME'
}

/** Where a resolved default comes from, read in this order: item, brand, nearest group and its ancestors, organization. */
export enum ItemDefaultSource {
	ITEM = 'ITEM',
	BRAND = 'BRAND',
	GROUP = 'GROUP',
	ORGANIZATION = 'ORGANIZATION'
}

/** What a code matched, in the order the lookup tries them. */
export enum ItemLookupMatch {
	BARCODE = 'BARCODE',
	INTERNAL_REFERENCE = 'INTERNAL_REFERENCE',
	ITEM_CODE = 'ITEM_CODE',
	OLD_CODE = 'OLD_CODE',
	MANUFACTURER_PART = 'MANUFACTURER_PART',
	SUPPLIER_CODE = 'SUPPLIER_CODE',
	CUSTOMER_CODE = 'CUSTOMER_CODE'
}

/** Why an item is left out of the search and lookup of new documents unless inactive items are asked for. */
export enum ItemInactiveReason {
	END_OF_LIFE = 'END_OF_LIFE',
	ARCHIVED = 'ARCHIVED',
	DISABLED = 'DISABLED'
}

/** The rule a refused catalogue write names in its `400` answer. */
export enum ItemRuleCode {
	ITEM_KIND_RULE = 'ITEM_KIND_RULE',
	ITEM_UNIT_LOCKED = 'ITEM_UNIT_LOCKED',
	BARCODE_CHECK_DIGIT = 'BARCODE_CHECK_DIGIT',
	BARCODE_TAKEN = 'BARCODE_TAKEN',
	BUNDLE_CYCLE = 'BUNDLE_CYCLE',
	KIT_HAS_STRUCTURE = 'KIT_HAS_STRUCTURE',
	VARIANT_LIMIT = 'VARIANT_LIMIT',
	MERGE_GUARD = 'MERGE_GUARD'
}

export enum ItemDuplicateSignal {
	NAME = 'NAME',
	BARCODE = 'BARCODE',
	MANUFACTURER_PART = 'MANUFACTURER_PART',
	SUPPLIER_CODE = 'SUPPLIER_CODE'
}

/** The fields an organization may require for an item to count as complete. */
export enum ItemCompletenessField {
	IMAGE = 'IMAGE',
	TRANSLATION = 'TRANSLATION',
	BARCODE = 'BARCODE',
	WEIGHT = 'WEIGHT',
	PRICE = 'PRICE',
	DESCRIPTION = 'DESCRIPTION'
}

export enum ItemTranslationDraftStatus {
	DRAFT = 'DRAFT',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED'
}

export enum VariantGenerationRowStatus {
	PLANNED = 'PLANNED',
	CREATED = 'CREATED',
	REFUSED = 'REFUSED'
}

/** More combinations than this are refused: the values have to be narrowed first. */
export const ITEM_VARIANT_GENERATION_LIMIT = 1000;

/** More combinations than this are generated in the background, with progress. */
export const ITEM_VARIANT_GENERATION_INLINE_LIMIT = 50;

/** The name similarity above which a new item is reported as a likely duplicate, unless the organization sets another. */
export const ITEM_DUPLICATE_DEFAULT_THRESHOLD = 0.85;

/*
|--------------------------------------------------------------------------
| Units and conversions
|--------------------------------------------------------------------------
*/

/** A unit of a measurement family, with the factor to the family's reference unit. */
export interface IUnit extends IBasePerTenantAndOrganizationEntityModel {
	categoryId: ID;
	code: string;
	name: string;
	symbol?: string;
	factor: DecimalString;
	isReference: boolean;
	/** Zero means whole numbers only. */
	decimalPlaces: number;
	isSystem: boolean;
	metadata?: JsonData;
	/** The international common code of the unit, as trading partners exchange it. */
	commonCode?: string;
}

/** The scope of an organization-wide conversion. */
export const UNIT_CONVERSION_ORGANIZATION_SCOPE = '*';

/** `variant:<variantId>`, else `product:<productId>`, else the organization-wide scope. */
export type UnitConversionScopeKey =
	typeof UNIT_CONVERSION_ORGANIZATION_SCOPE | `product:${string}` | `variant:${string}`;

/** The item or variant a conversion belongs to; neither means organization-wide. */
export interface IUnitConversionTarget {
	productId?: ID;
	variantId?: ID;
}

/**
 * How many stock units one `unitId` holds for an item, a variant or the whole organization, overriding the family
 * factor (a case of 12 pieces, a bag of 25 kg).
 */
export interface IUnitConversion extends IBasePerTenantAndOrganizationEntityModel, IUnitConversionTarget {
	unitId: ID;
	factor: DecimalString;
	/** Overrides the unit's decimal places for this conversion. */
	isWholeNumber?: boolean;
	/** Written with the two ids, so one conversion per unit and scope holds on every database. */
	scopeKey: UnitConversionScopeKey;
}

/** The scope key of a conversion: a variant conversion is narrower than an item one. */
export function unitConversionScopeKey(target: IUnitConversionTarget): UnitConversionScopeKey {
	if (target.variantId) {
		return `variant:${target.variantId}`;
	}
	if (target.productId) {
		return `product:${target.productId}`;
	}
	return UNIT_CONVERSION_ORGANIZATION_SCOPE;
}

/*
|--------------------------------------------------------------------------
| Catalogue records
|--------------------------------------------------------------------------
*/

export interface IBrandTranslation extends ITranslation<IBrand> {
	name: string;
	description?: string;
}

export interface IBrand extends ITranslatable<IBrandTranslation> {
	code: string;
	name: string;
	description?: string;
	website?: string;
	logoId?: ID;
}

export interface IManufacturer extends IBasePerTenantAndOrganizationEntityModel {
	shortName: string;
	fullName?: string;
	website?: string;
	/** ISO 3166-1 alpha-2. */
	countryCode?: string;
	logoId?: ID;
}

export interface IItemManufacturerPart extends IBasePerTenantAndOrganizationEntityModel {
	variantId: ID;
	manufacturerId: ID;
	partNumber: string;
	/** At most one per variant. */
	isDefault: boolean;
}

export interface IItemBarcode extends IBasePerTenantAndOrganizationEntityModel {
	variantId: ID;
	code: string;
	type: ItemBarcodeType;
	/** The unit one scan counts; none means the stock unit. */
	unitId?: ID;
	/** At most one per variant; its code is copied into the variant's `barcode`. */
	isPrimary: boolean;
}

export interface IItemAttributeTranslation extends ITranslation<IItemAttribute> {
	name: string;
}

export interface IItemAttribute extends ITranslatable<IItemAttributeTranslation> {
	code: string;
	name: string;
	kind: ItemAttributeKind;
	rangeMin?: number;
	rangeMax?: number;
	rangeStep?: number;
	position: number;
	values?: IItemAttributeValue[];
}

export interface IItemAttributeValueTranslation extends ITranslation<IItemAttributeValue> {
	value: string;
}

export interface IItemAttributeValue extends ITranslatable<IItemAttributeValueTranslation> {
	attributeId: ID;
	value: string;
	/** Joined to the template code to build a variant code. */
	abbreviation?: string;
	position: number;
}

/** The value of a range or text attribute on a variant; list values are the variant's options. */
export interface IItemVariantAttribute extends IBasePerTenantAndOrganizationEntityModel {
	variantId: ID;
	attributeId: ID;
	numericValue?: number;
	textValue?: string;
}

/** A customer's or a customer group's own code for an item, exactly one of the two. */
export interface IItemCustomerCode extends IBasePerTenantAndOrganizationEntityModel {
	productId: ID;
	variantId?: ID;
	contactId?: ID;
	contactGroupId?: ID;
	/** `contact:<contactId>` or `group:<contactGroupId>`, written with them. */
	ownerKey: string;
	code: string;
	description?: string;
}

/** A code an item had before, still found by the search and the lookup. */
export interface IItemCodeAlias extends IBasePerTenantAndOrganizationEntityModel {
	productId: ID;
	code: string;
	retiredAt?: Date;
}

export interface IItemBundleComponent extends IBasePerTenantAndOrganizationEntityModel {
	bundleId: ID;
	variantId: ID;
	quantity: number;
	unitId?: ID;
	/** The part of the parent's price this component carries. */
	priceShare?: number;
	description?: string;
	position: number;
}

/** A named version of a bundle or kit; exactly one active per item and kind. */
export interface IItemBundle extends IBasePerTenantAndOrganizationEntityModel {
	productId: ID;
	kind: ItemBundleKind;
	name: string;
	version: number;
	components?: IItemBundleComponent[];
}

/** A default value held by a brand or an item group. */
export interface IItemDefault extends IBasePerTenantAndOrganizationEntityModel {
	ownerType: ItemDefaultOwnerType;
	ownerId: ID;
	field: ItemDefaultField;
	value: string;
}

export interface IItemCompleteness extends IBasePerTenantAndOrganizationEntityModel {
	productId: ID;
	/** None means the score over every channel. */
	channelId?: ID;
	languageCode: string;
	/** From 0 to 1. */
	score: number;
	missing: ItemCompletenessField[];
	computedAt: Date;
}

/** A machine draft of a missing translation, kept off documents and customer pages until a person approves it. */
export interface IItemTranslationDraft extends IBasePerTenantAndOrganizationEntityModel {
	entityType: string;
	entityId: ID;
	languageCode: string;
	field: string;
	value: string;
	status: ItemTranslationDraftStatus;
	createdById?: ID;
}

/*
|--------------------------------------------------------------------------
| Answers of the catalogue reads
|--------------------------------------------------------------------------
*/

/** One default of one item, with where it comes from. */
export interface IItemResolvedDefault {
	productId: ID;
	field: ItemDefaultField;
	/** None when no level sets the field. */
	value?: string;
	source?: ItemDefaultSource;
	/** The brand, group or item the value comes from. */
	sourceId?: ID;
	sourceName?: string;
}

export interface IItemLookupCandidate {
	productId: ID;
	variantId: ID;
	unitId?: ID;
	/** In stock units: 12 for the barcode of a case of 12 pieces. */
	quantity: DecimalString;
	matchedBy: ItemLookupMatch;
}

/**
 * What a scanned or typed code resolves to. When several items match at the first step that finds any, none is
 * chosen: `variantId` is empty and every match is in `candidates`.
 */
export interface IItemLookupResult {
	variantId?: ID;
	unitId?: ID;
	quantity?: DecimalString;
	matchedBy?: ItemLookupMatch;
	candidates?: IItemLookupCandidate[];
}

/** How much of an item, a bundle or a kit can be taken at one stock location. */
export interface IItemAvailability {
	productId: ID;
	variantId?: ID;
	warehouseId?: ID;
	/** For a bundle or a kit, the whole number of sets its scarcest component allows. */
	available: DecimalString;
	/** The component that limits the sets of a bundle or a kit. */
	limitingVariantId?: ID;
	/** Set for an item past its end of life, archived or disabled. */
	inactiveReason?: ItemInactiveReason;
}

export interface IVariantGenerationRow {
	code: string;
	name: string;
	attributeValueIds: ID[];
	status: VariantGenerationRowStatus;
	/** Why a row is refused, such as a code already taken. */
	reason?: string;
	variantId?: ID;
}

export interface IVariantGenerationPreview {
	productId: ID;
	count: number;
	/** More than `ITEM_VARIANT_GENERATION_INLINE_LIMIT` rows run as a background operation. */
	runsInBackground: boolean;
	rows: IVariantGenerationRow[];
}

export interface IItemDuplicateSharedValue {
	signal: ItemDuplicateSignal;
	value: string;
}

/** Why two items look alike, as the duplicate scorer answers it. */
export interface IItemDuplicateEvidence {
	/** From 0 to 1. */
	score: number;
	/** The similarity of the normalized names, from 0 to 1. */
	nameSimilarity?: number;
	signals: ItemDuplicateSignal[];
	sharedValues: IItemDuplicateSharedValue[];
}

/** A live item that a new or imported item may duplicate, as the duplicate check answers it. */
export interface IItemDuplicateMatch {
	productId: ID;
	code: string;
	name: string;
	evidence: IItemDuplicateEvidence;
}
