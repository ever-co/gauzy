/**
 * Public API Surface of @gauzy/plugin-order
 */
export * from './lib/order.plugin';
export * from './lib/order.module';
export * from './lib/order.permissions';
export * from './lib/order.features';
export * from './lib/order.types';
export * from './lib/entities';
export * from './lib/database/order-migrations';
export * from './lib/graphql';
export * from './lib/graphql/schema-extensions';
export * from './lib/order-state-machine/order-state-machine';
export * from './lib/order-totals/order-totals.service';
export * from './lib/checkout/order-checkout.handler';
export * from './lib/checkout/order-cart-ledger-carryover.service';
export * from './lib/order-payment/order-payment-ledger.service';
export * from './lib/subscription-order/subscription-order.service';
// The bridge from an order to the accounting documents that bill it, and the adapters an installation binds
// the `ORDER_INVOICING` and `ORDER_APPROVAL` ports to — with the module that provides them, which the order
// module itself deliberately does not import.
export * from './lib/order-invoicing/order-invoicing.service';
export * from './lib/order-invoicing/order-invoicing.adapter';
export * from './lib/order-approval/order-approval.adapter';
export * from './lib/order-platform-adapters.module';
// The order confirmation email, its resend route and its GraphQL mutation, which the module above hosts.
export * from './lib/order-confirmation/order-confirmation.service';
export * from './lib/order-confirmation/order-confirmation.controller';
export * from './lib/order-confirmation/order-confirmation.resolver';
export * from './lib/order-confirmation/order-confirmation.module';
export * from './lib/order-confirmation/dto';

export * from './lib/order/order.entity';
export * from './lib/order/order.service';
export * from './lib/order/order-state.reader';
export * from './lib/order/order.controller';
export * from './lib/order/repository/type-orm-order.repository';
export * from './lib/order/repository/mikro-orm-order.repository';

export * from './lib/order-line/order-line.entity';
export * from './lib/order-line/order-line.service';
export * from './lib/order-line/order-line-entitlement';
export * from './lib/order-line/order-line.controller';
export * from './lib/order-line/repository/type-orm-order-line.repository';
export * from './lib/order-line/repository/mikro-orm-order-line.repository';

export * from './lib/order-line-fulfillment/order-line-fulfillment.service';

export * from './lib/order-line-invoice/order-line-invoice.entity';
export * from './lib/order-line-invoice/order-line-invoice.service';
export * from './lib/order-line-invoice/order-line-invoice.controller';
export * from './lib/order-line-invoice/dto';
export * from './lib/order-line-invoice/repository/type-orm-order-line-invoice.repository';
export * from './lib/order-line-invoice/repository/mikro-orm-order-line-invoice.repository';

export * from './lib/order-address/order-address.entity';
export * from './lib/order-address/order-address.service';
export * from './lib/order-address/order-address.controller';
export * from './lib/order-address/repository/type-orm-order-address.repository';
export * from './lib/order-address/repository/mikro-orm-order-address.repository';

export * from './lib/order-shipping-method/order-shipping-method.entity';
export * from './lib/order-shipping-method/order-shipping-method.service';
export * from './lib/order-shipping-method/order-shipping-method.controller';
export * from './lib/order-shipping-method/repository/type-orm-order-shipping-method.repository';
export * from './lib/order-shipping-method/repository/mikro-orm-order-shipping-method.repository';

export * from './lib/order-summary/order-summary.entity';
export * from './lib/order-summary/order-summary.service';
export * from './lib/order-summary/order-summary.controller';
export * from './lib/order-summary/repository/type-orm-order-summary.repository';
export * from './lib/order-summary/repository/mikro-orm-order-summary.repository';

export * from './lib/order-transaction/order-transaction.entity';
export * from './lib/order-transaction/order-transaction.service';
export * from './lib/order-transaction/order-transaction.controller';
export * from './lib/order-transaction/repository/type-orm-order-transaction.repository';
export * from './lib/order-transaction/repository/mikro-orm-order-transaction.repository';

export * from './lib/order-change/order-change.entity';
export * from './lib/order-change/order-change.service';
export * from './lib/order-change/order-change.controller';
export * from './lib/order-change/repository/type-orm-order-change.repository';
export * from './lib/order-change/repository/mikro-orm-order-change.repository';

export * from './lib/order-change-action/order-change-action.entity';
export * from './lib/order-change-action/order-change-action.service';
export * from './lib/order-change-action/order-change-action.controller';
export * from './lib/order-change-action/repository/type-orm-order-change-action.repository';
export * from './lib/order-change-action/repository/mikro-orm-order-change-action.repository';

export * from './lib/order-credit-line/order-credit-line.entity';
export * from './lib/order-credit-line/order-credit-line.service';
export * from './lib/order-credit-line/order-credit-line.controller';
export * from './lib/order-credit-line/repository/type-orm-order-credit-line.repository';
export * from './lib/order-credit-line/repository/mikro-orm-order-credit-line.repository';

export * from './lib/order-history/order-history.entity';
export * from './lib/order-history/order-history.service';
export * from './lib/order-history/order-history.controller';
export * from './lib/order-history/repository/type-orm-order-history.repository';
export * from './lib/order-history/repository/mikro-orm-order-history.repository';
