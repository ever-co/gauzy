import { PlainReferenceColumns } from '../core/crud/plain-reference-ownership.helper';

/** The ids a product variant holds of rows it has no relation to: its tax class and the units it is counted in. */
export const PRODUCT_VARIANT_REFERENCES: PlainReferenceColumns = {
	taxCategoryId: 'tax_category',
	stockUnitId: 'unit',
	salesUnitId: 'unit',
	purchaseUnitId: 'unit',
	weightUnitId: 'unit'
};
