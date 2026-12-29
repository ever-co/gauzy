/**
 * The ids the tax rows hold of rows they have no relation to, and the table each one names.
 *
 * The platform's cross-tenant check follows the relations of a written row, so it never sees these columns. The
 * services hold them to the caller's tenant with `assertPlainReferencesNotForeign` (`@gauzy/core`).
 */
import { PlainReferenceColumns } from '@gauzy/core';

/** Where a rate or a regime applies. */
export const TAX_ZONE_REFERENCES: PlainReferenceColumns = {
	regionId: 'region'
};
