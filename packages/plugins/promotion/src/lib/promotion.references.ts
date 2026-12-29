/**
 * The ids the promotion rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns.
 * `TenantScopedCrudService` holds them, and the relations, to the caller's tenant on every create and update.
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** The plain id columns of the package's rows. A column has one meaning wherever it appears. */
export const PROMOTION_REFERENCES: PlainReferenceColumns = {
	cartId: 'commerce_cart',
	channelId: 'channel',
	customerGroupId: 'contact_group',
	customerId: 'organization_contact',
	orderId: 'order',
	sellerId: 'seller'
};
