/**
 * The ids the returns rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`). The order lines of
 * a return and of a claim need no entry: they are matched against the fulfilled lines of an order the caller may read.
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** The order a claim or an exchange is about. */
export const ORDER_REFERENCES: PlainReferenceColumns = {
	orderId: 'order'
};

/** The option the return leg ships with. The order of a return is read before the return is written. */
export const ORDER_RETURN_REFERENCES: PlainReferenceColumns = {
	shippingOptionId: 'shipping_option'
};

/** The order line a replacement stands for. */
export const ORDER_EXCHANGE_LINE_REFERENCES: PlainReferenceColumns = {
	orderLineId: 'order_line'
};
