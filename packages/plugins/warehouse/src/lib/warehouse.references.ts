/**
 * The ids the warehouse rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`). A substitute
 * variant needs no entry: the stock ledger moves it in the caller's tenant before the pick is recorded.
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** What a pick list and a pack slip serve. */
export const SHIPMENT_REFERENCES: PlainReferenceColumns = {
	orderId: 'order',
	fulfillmentId: 'fulfillment'
};

/** What a pick line collects, and for whom. */
export const PICK_LIST_LINE_REFERENCES: PlainReferenceColumns = {
	orderLineId: 'order_line',
	fulfillmentLineId: 'fulfillment_line',
	variantId: 'product_variant'
};

/** The sales channel a wave was planned for. */
export const PICK_WAVE_REFERENCES: PlainReferenceColumns = {
	channelId: 'channel'
};

/** The units the limits of a bin are stated in. */
export const WAREHOUSE_BIN_REFERENCES: PlainReferenceColumns = {
	capacityUnitId: 'unit',
	maxWeightUnitId: 'unit',
	maxVolumeUnitId: 'unit'
};
