import { CreateFulfillmentTables1791000000240 } from './migrations/1791000000240-CreateFulfillmentTables';
import { AddCartShippingOptionForeignKey1791000000250 } from './migrations/1791000000250-AddCartShippingOptionForeignKey';
import { AddFulfillmentVersionColumn1791000000610 } from './migrations/1791000000610-AddFulfillmentVersionColumn';
import { AddFulfillmentSellerColumn1791000000654 } from './migrations/1791000000654-AddFulfillmentSellerColumn';
import { EnableFulfillmentForActiveTenants1791000021150 } from './migrations/1791000021150-EnableFulfillmentForActiveTenants';

export { CreateFulfillmentTables1791000000240 } from './migrations/1791000000240-CreateFulfillmentTables';
export { AddCartShippingOptionForeignKey1791000000250 } from './migrations/1791000000250-AddCartShippingOptionForeignKey';
export { AddFulfillmentVersionColumn1791000000610 } from './migrations/1791000000610-AddFulfillmentVersionColumn';
export { AddFulfillmentSellerColumn1791000000654 } from './migrations/1791000000654-AddFulfillmentSellerColumn';
export { EnableFulfillmentForActiveTenants1791000021150 } from './migrations/1791000021150-EnableFulfillmentForActiveTenants';

/**
 * The plugin's migration set, in run order.
 *
 * The first file creates the five tables of the domain; the second adds the two foreign keys whose
 * targets this set creates and whose source columns earlier sets could not constrain — the cart's and
 * the order's chosen shipping option; the third states the version contract the `fulfillment` row
 * carries, on a database that reached the create tick before that contract existed. All three carry
 * all three dialects and a `down()` that is a true inverse.
 *
 * The last file is a data step: it switches `FEATURE_FULFILLMENT` on for every tenant before the
 * fulfilment routes read the code, and its `down()` changes nothing, for the reason the file states.
 *
 * The array lives here rather than beside the migration classes so that every file in the `migrations/`
 * directory is a migration and nothing else.
 */
export const ALL_FULFILLMENT_MIGRATIONS = [
	CreateFulfillmentTables1791000000240,
	AddCartShippingOptionForeignKey1791000000250,
	AddFulfillmentVersionColumn1791000000610,
	AddFulfillmentSellerColumn1791000000654,
	EnableFulfillmentForActiveTenants1791000021150
];
