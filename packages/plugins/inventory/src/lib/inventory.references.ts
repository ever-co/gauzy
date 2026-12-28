/**
 * The ids the inventory rows hold of rows they have no relation to: the channel a location is assigned to, and the zone
 * and bin a count is limited to.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`).
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** The plain id column of a channel's location. */
export const CHANNEL_WAREHOUSE_REFERENCES: PlainReferenceColumns = {
	channelId: 'channel'
};

/** The plain id columns of a count session. */
export const STOCK_COUNT_REFERENCES: PlainReferenceColumns = {
	zoneId: 'warehouse_zone',
	binId: 'warehouse_bin'
};
