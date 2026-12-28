/**
 * The ids the inventory rows hold of rows they have no relation to: the channel a location is assigned to, the zone
 * and bin a count is limited to, and the document and line a hold belongs to.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`).
 */
import { PlainReferenceColumns } from '@gauzy/core';
import { StockReservationReferenceType } from './inventory.enums';

/** The plain id column of a channel's location. */
export const CHANNEL_WAREHOUSE_REFERENCES: PlainReferenceColumns = {
	channelId: 'channel'
};

/** The plain id columns of a count session. */
export const STOCK_COUNT_REFERENCES: PlainReferenceColumns = {
	zoneId: 'warehouse_zone',
	binId: 'warehouse_bin'
};

/** The document and the line of a hold: its reference type says which tables the two ids are of. */
export const STOCK_RESERVATION_REFERENCES: Record<StockReservationReferenceType, PlainReferenceColumns> = {
	[StockReservationReferenceType.CART]: { referenceId: 'commerce_cart', lineId: 'commerce_cart_line' },
	[StockReservationReferenceType.ORDER]: { referenceId: 'order', lineId: 'order_line' },
	[StockReservationReferenceType.RETURN]: { referenceId: 'order_return', lineId: 'order_return_line' },
	[StockReservationReferenceType.CLAIM]: { referenceId: 'order_claim', lineId: 'order_claim_line' },
	[StockReservationReferenceType.EXCHANGE]: { referenceId: 'order_exchange', lineId: 'order_exchange_line' },
	[StockReservationReferenceType.TRANSFER]: { referenceId: 'stock_transfer', lineId: 'stock_transfer_line' },
	[StockReservationReferenceType.SUBSCRIPTION]: { referenceId: 'subscription', lineId: 'subscription_item' }
};
