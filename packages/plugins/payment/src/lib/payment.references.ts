/**
 * The ids the payment rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns.
 * `PaymentScopedCrudService` holds them, and the relations, to the caller's tenant on every create and update.
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** The plain id columns of the package's rows. A column has one meaning wherever it appears. */
export const PAYMENT_REFERENCES: PlainReferenceColumns = {
	cartId: 'commerce_cart',
	claimId: 'order_claim',
	fxRateId: 'exchange_rate',
	orderId: 'order',
	orderLineId: 'order_line',
	paymentMethodTokenId: 'payment_method_token',
	returnId: 'order_return'
};
