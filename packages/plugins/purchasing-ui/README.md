# @gauzy/plugin-purchasing-ui

The purchasing pages of the Ever Gauzy app, over the REST routes of
[`@gauzy/plugin-purchasing`](../purchasing/README.md) (spec
[`docs/specs/features/procurement`](../../../docs/specs/features/procurement/)).

- **Purchase orders** (`/pages/purchasing/purchase-orders`): the list with its filters, the form with its lines, and the
  page of an order with the steps open in its status (approve, mark as sent, mark as confirmed, record a receipt, close,
  cancel, delete), how much of each line arrived, and the receipts and bills written for it.
- **Goods receipts** (`/pages/purchasing/receipts`): the list, the page of a receipt, and canceling it.
- **Vendor terms** (`/pages/purchasing/vendor-terms`): what each vendor charges for a product; one term at a time, or a
  whole price list (`/bulk`).

Marking an order as sent records it and counts its goods as on their way. The API sends no email and no PDF, and the
pages say so.

## Who sees it

`FEATURE_PURCHASING` is off by default. While it is off for the selected organization the menu has no Purchasing group
and `/pages/purchasing` leads to the dashboard (`purchasingFeatureGuard`, and `PurchasingShellComponent` for a page
opened by its address, before the organization is known). While it is on:

| Page            | Permission to view     | Permission to change                                                                                |
| --------------- | ---------------------- | --------------------------------------------------------------------------------------------------- |
| Purchase orders | `PURCHASE_ORDERS_VIEW` | `PURCHASE_ORDERS_CREATE`, `PURCHASE_ORDERS_EDIT`, `PURCHASE_ORDERS_APPROVE`, `PURCHASE_ORDERS_SEND` |
| Goods receipts  | `GOODS_RECEIPTS_VIEW`  | `GOODS_RECEIPTS_CREATE`                                                                             |
| Vendor terms    | `VENDOR_TERMS_VIEW`    | `VENDOR_TERMS_EDIT`                                                                                 |

The product and warehouse pickers read the inventory, which needs `ORG_INVENTORY_VIEW`.

## Numbers

Quantities, rates and amounts are exact decimal strings with up to six decimals, from the API to the field and back
(`purchasing-ui.helpers.ts`). They are never turned into a JavaScript number, except by `Intl` for display.

A typed comma is a decimal separator, except in a form such as `1,200`: that may mean twelve hundred, so it is refused
instead of read as 1.2.

## Dates and retries

- Expected, expiry and validity dates are days, stored as midnight UTC. They are shown with `dueDateShown` of
  `@gauzy/ui-core/common`, so every reader sees the same day.
- A new order and a receipt are sent with an `Idempotency-Key` (`WriteAttempt`). The key is kept only while the outcome
  is unknown (no answer, a gateway error, the first try still running). The API repeats a refusal under its key, so the
  try after a refusal gets a new one.

Registered in `apps/gauzy/src/plugin-ui.config.ts`. Tests:

```bash
node node_modules/jest/bin/jest.js -c packages/plugins/purchasing-ui/jest.config.ts
```
