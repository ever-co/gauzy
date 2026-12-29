/**
 * The ids the purchasing rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`). A buyer and a
 * receiver have checks of their own, which also refuse a user of no tenant.
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** The settlement schedule of an order. */
export const PURCHASE_ORDER_REFERENCES: PlainReferenceColumns = {
	paymentTermId: 'payment_term'
};

/** What a line orders, the unit it is counted in and the supplier term it was priced from. */
export const PURCHASE_ORDER_LINE_REFERENCES: PlainReferenceColumns = {
	variantId: 'product_variant',
	unitId: 'unit',
	vendorTermId: 'vendor_product_term'
};

/** Where received units are put away. The variant of a receipt line is read from its order line. */
export const GOODS_RECEIPT_LINE_REFERENCES: PlainReferenceColumns = {
	warehouseBinId: 'warehouse_bin'
};
