import {
	ITEM_DUPLICATE_DEFAULT_THRESHOLD,
	ITEM_KIND_SETTING_FIELD,
	ITEM_VARIANT_GENERATION_INLINE_LIMIT,
	ITEM_VARIANT_GENERATION_LIMIT,
	IItemLookupResult,
	IUnit,
	IUnitConversion,
	ItemAttributeKind,
	ItemBarcodeType,
	ItemBundleKind,
	ItemDefaultField,
	ItemDefaultOwnerType,
	ItemKind,
	ItemKindSettingField,
	ItemLookupMatch,
	ItemTranslationDraftStatus,
	UNIT_CONVERSION_ORGANIZATION_SCOPE,
	unitConversionScopeKey
} from './item-catalogue.model';
import { IProduct, IProductTranslatable, IProductVariantSetting, ProductVariantBasis } from './product.model';

const PRODUCT_ID = '6f1c2a40-0000-4000-8000-000000000001';
const VARIANT_ID = '6f1c2a40-0000-4000-8000-000000000002';
const UNIT_ID = '6f1c2a40-0000-4000-8000-000000000003';
const OTHER_PRODUCT_ID = '6f1c2a40-0000-4000-8000-000000000004';
const OTHER_VARIANT_ID = '6f1c2a40-0000-4000-8000-000000000005';

/** The longest value of an enum, which has to fit the column that stores it. */
function longestValue(values: Record<string, string>): number {
	return Math.max(...Object.values(values).map((value) => value.length));
}

describe('item catalogue contracts', () => {
	describe('the fields added to existing contracts', () => {
		it('keeps a product written before the item master valid, with none of the new fields', () => {
			const product: IProduct = {
				name: 'Espresso beans 1 kg',
				description: 'House roast',
				enabled: true,
				code: 'ESP-1KG',
				imageUrl: null,
				productTypeId: null,
				productCategoryId: null
			};
			const translatable: IProductTranslatable = { enabled: true, code: 'ESP-1KG', imageUrl: null };

			expect(product.brandId).toBeUndefined();
			expect(translatable.hasVariants).toBeUndefined();
		});

		it('takes the item master fields on a product and on the translatable product', () => {
			const product: Partial<IProduct> = {
				brandId: PRODUCT_ID,
				variantBasis: ProductVariantBasis.ATTRIBUTE,
				hasVariants: true,
				minOrderQuantity: 12,
				maxDiscountPercent: 15.5,
				normalizedName: 'espresso beans 1 kg'
			};
			const translatable: Partial<IProductTranslatable> = { ...product };

			expect(translatable).toEqual(product);
		});

		it('keeps a variant setting written before the item master valid, with none of the new kinds', () => {
			const setting: IProductVariantSetting = {
				isSubscription: false,
				isPurchaseAutomatically: false,
				canBeSold: true,
				canBePurchased: true,
				canBeCharged: false,
				canBeRented: false,
				isEquipment: false,
				trackInventory: true,
				productVariant: null
			};

			expect(setting.isKit).toBeUndefined();
			expect(setting.priceOnList).toBeUndefined();
		});
	});

	describe('item kinds', () => {
		it('maps every kind to its own boolean column of the variant setting', () => {
			const kinds = Object.values(ItemKind);
			const fields: ItemKindSettingField[] = kinds.map((kind) => ITEM_KIND_SETTING_FIELD[kind]);

			expect(Object.keys(ITEM_KIND_SETTING_FIELD).sort()).toEqual([...kinds].sort());
			expect(new Set(fields).size).toBe(kinds.length);
		});

		it('keeps the existing marks on their existing columns', () => {
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.STOCK_ITEM]).toBe('trackInventory');
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.SOLD]).toBe('canBeSold');
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.PURCHASED]).toBe('canBePurchased');
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.SUBSCRIPTION]).toBe('isSubscription');
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.RENTABLE]).toBe('canBeRented');
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.CHARGEABLE]).toBe('canBeCharged');
			expect(ITEM_KIND_SETTING_FIELD[ItemKind.EQUIPMENT]).toBe('isEquipment');
		});

		it('cannot be changed at run time', () => {
			expect(Object.isFrozen(ITEM_KIND_SETTING_FIELD)).toBe(true);
		});
	});

	describe('stored values fit their columns', () => {
		it.each([
			['barcode type', ItemBarcodeType, 16],
			['attribute kind', ItemAttributeKind, 16],
			['bundle kind', ItemBundleKind, 8],
			['default owner type', ItemDefaultOwnerType, 16],
			['default field', ItemDefaultField, 64],
			['variant basis', ProductVariantBasis, 16],
			['translation draft status', ItemTranslationDraftStatus, 12]
		])('%s fits %i characters', (_name: string, values: Record<string, string>, length: number) => {
			expect(longestValue(values)).toBeLessThanOrEqual(length);
		});
	});

	describe('unit conversion scope key', () => {
		it('scopes a conversion to its variant first, then to its item, else to the whole organization', () => {
			expect(unitConversionScopeKey({ productId: PRODUCT_ID, variantId: VARIANT_ID })).toBe(
				`variant:${VARIANT_ID}`
			);
			expect(unitConversionScopeKey({ productId: PRODUCT_ID })).toBe(`product:${PRODUCT_ID}`);
			expect(unitConversionScopeKey({})).toBe(UNIT_CONVERSION_ORGANIZATION_SCOPE);
			expect(unitConversionScopeKey({ productId: null, variantId: null })).toBe('*');
		});

		it('fits the 48 characters of the column for a variant id', () => {
			expect(unitConversionScopeKey({ variantId: VARIANT_ID }).length).toBeLessThanOrEqual(48);
		});

		it('describes a case of twelve pieces for one item', () => {
			const conversion: IUnitConversion = {
				productId: PRODUCT_ID,
				unitId: UNIT_ID,
				factor: '12',
				isWholeNumber: true,
				scopeKey: unitConversionScopeKey({ productId: PRODUCT_ID })
			};

			expect(conversion.scopeKey).toBe(`product:${PRODUCT_ID}`);
		});
	});

	describe('units and lookups', () => {
		it('reads a unit stored before the common code existed', () => {
			const unit: IUnit = {
				categoryId: UNIT_ID,
				code: 'PIECE',
				name: 'Piece',
				factor: '1',
				isReference: true,
				decimalPlaces: 0,
				isSystem: true
			};

			expect(unit.commonCode).toBeUndefined();
		});

		it('answers several matches without choosing one', () => {
			const result: IItemLookupResult = {
				candidates: [
					{
						productId: PRODUCT_ID,
						variantId: VARIANT_ID,
						quantity: '1',
						matchedBy: ItemLookupMatch.ITEM_CODE
					},
					{
						productId: OTHER_PRODUCT_ID,
						variantId: OTHER_VARIANT_ID,
						quantity: '1',
						matchedBy: ItemLookupMatch.ITEM_CODE
					}
				]
			};

			expect(result.variantId).toBeUndefined();
			expect(result.candidates).toHaveLength(2);
		});
	});

	it('states the limits of variant generation and duplicate detection', () => {
		expect(ITEM_VARIANT_GENERATION_LIMIT).toBe(1000);
		expect(ITEM_VARIANT_GENERATION_INLINE_LIMIT).toBe(50);
		expect(ITEM_DUPLICATE_DEFAULT_THRESHOLD).toBe(0.85);
	});
});
