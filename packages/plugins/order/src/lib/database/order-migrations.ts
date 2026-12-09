import { CreateOrderTables1791000000220 } from './migrations/1791000000220-CreateOrderTables';
import { AddPaymentOrderForeignKey1791000000230 } from './migrations/1791000000230-AddPaymentOrderForeignKey';
import { CreateOrderLineInvoiceTable1791000000235 } from './migrations/1791000000235-CreateOrderLineInvoiceTable';
import { AddOrderPaymentTermForeignKey1791000000236 } from './migrations/1791000000236-AddOrderPaymentTermForeignKey';
import { AddOrderLineKindShapeCheck1791000000430 } from './migrations/1791000000430-AddOrderLineKindShapeCheck';
import { AddOrderVersionedColumns1791000000560 } from './migrations/1791000000560-AddOrderVersionedColumns';
import { AddOrderCartUniqueIndex1791000000782 } from './migrations/1791000000782-AddOrderCartUniqueIndex';
import { AddOrderTransactionPaymentFactUniqueIndex1791000000793 } from './migrations/1791000000793-AddOrderTransactionPaymentFactUniqueIndex';
import { EnableOrderFeatureForTenantsWithOrders1791000020180 } from './migrations/1791000020180-EnableOrderFeatureForTenantsWithOrders';
import { AddMissingOrderFeatureToggles1791000020185 } from './migrations/1791000020185-AddMissingOrderFeatureToggles';
import { SeedOrderConfirmationEmailTemplate1791000020190 } from './migrations/1791000020190-SeedOrderConfirmationEmailTemplate';

export { CreateOrderTables1791000000220 } from './migrations/1791000000220-CreateOrderTables';
export { AddPaymentOrderForeignKey1791000000230 } from './migrations/1791000000230-AddPaymentOrderForeignKey';
export { CreateOrderLineInvoiceTable1791000000235 } from './migrations/1791000000235-CreateOrderLineInvoiceTable';
export { AddOrderPaymentTermForeignKey1791000000236 } from './migrations/1791000000236-AddOrderPaymentTermForeignKey';
export { AddOrderLineKindShapeCheck1791000000430 } from './migrations/1791000000430-AddOrderLineKindShapeCheck';
export { AddOrderVersionedColumns1791000000560 } from './migrations/1791000000560-AddOrderVersionedColumns';
export { AddOrderCartUniqueIndex1791000000782 } from './migrations/1791000000782-AddOrderCartUniqueIndex';
export { AddOrderTransactionPaymentFactUniqueIndex1791000000793 } from './migrations/1791000000793-AddOrderTransactionPaymentFactUniqueIndex';
export { EnableOrderFeatureForTenantsWithOrders1791000020180 } from './migrations/1791000020180-EnableOrderFeatureForTenantsWithOrders';
export { AddMissingOrderFeatureToggles1791000020185 } from './migrations/1791000020185-AddMissingOrderFeatureToggles';
export { SeedOrderConfirmationEmailTemplate1791000020190 } from './migrations/1791000020190-SeedOrderConfirmationEmailTemplate';

/**
 * The plugin's migration set, in run order.
 *
 * The first file creates the ten tables of the aggregate; the second adds the two foreign keys that
 * point at `order` from tables this package does not own — the kernel's additive `payment.orderId` and
 * the cart's `commerce_cart.orderId` — because the set that creates a target is the set that constrains
 * it. The third creates `order_line_invoice`, adds the per-line registers the invoicing bridge reads
 * and writes, records the order's settlement schedule and its promise, and backfills one `INVOICE` row
 * per non-null `order_line.invoiceItemId` so an installation's existing 1:1 links land in the pivot
 * without anything being invented. The fourth constrains the settlement schedule the third adds, and it
 * is a file of its own because it may only run once the kernel's settlement-term set has created
 * `payment_term` — which is later than every tick this package's own sub-range holds. The fifth states
 * the shape a line that is not an item must have, which is a rule about the table the first file creates
 * and therefore cannot ride along with it. The sixth states the version column the order and the order
 * change carry, which is likewise a rule about two tables the first file creates. The seventh makes
 * `order.cartId` unique over live placed orders (not `DRAFT`, not `CANCELED`), so one cart becomes at most
 * one order (R3-10); it reports existing duplicates instead of deleting anything.
 *
 * All seven files carry all three dialects and a `down()` that reverses what the file changed.
 *
 * The two data steps that follow switch `FEATURE_ORDER` on before the order routes read it: for the tenants that
 * hold orders or carts, then for every live tenant without a tenant-wide toggle. Their `down()` changes nothing,
 * for the reason each file states.
 *
 * The template seed that follows writes the kernel's default `order-confirmation` email template on an installation
 * set up before it existed; its `down()` changes nothing, because a tenant may have edited the template since.
 *
 * The array lives here rather than beside the migration classes so that every file in the `migrations/`
 * directory is a migration and nothing else.
 */
export const ALL_ORDER_MIGRATIONS = [
	CreateOrderTables1791000000220,
	AddPaymentOrderForeignKey1791000000230,
	CreateOrderLineInvoiceTable1791000000235,
	AddOrderPaymentTermForeignKey1791000000236,
	AddOrderLineKindShapeCheck1791000000430,
	AddOrderVersionedColumns1791000000560,
	AddOrderCartUniqueIndex1791000000782,
	// One payment-side money fact is one ledger row (Q7-W1b).
	AddOrderTransactionPaymentFactUniqueIndex1791000000793,
	EnableOrderFeatureForTenantsWithOrders1791000020180,
	AddMissingOrderFeatureToggles1791000020185,
	SeedOrderConfirmationEmailTemplate1791000020190
];
