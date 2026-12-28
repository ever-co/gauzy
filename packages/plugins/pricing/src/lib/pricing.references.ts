/**
 * The ids the pricing rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`).
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** What a price list is restricted to. */
export const PRICE_LIST_REFERENCES: PlainReferenceColumns = {
	channelId: 'channel',
	customerGroupId: 'contact_group',
	regionId: 'region'
};

/** The unit the quantity band of a price is counted in. */
export const PRODUCT_PRICE_REFERENCES: PlainReferenceColumns = {
	unitId: 'unit'
};
