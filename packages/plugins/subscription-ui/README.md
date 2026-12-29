# @gauzy/plugin-subscription-ui

The pages of recurring billing in the Gauzy web app, under **Sales → Subscriptions**:

| Page             | Address                            | What it is for                                                    |
| ---------------- | ---------------------------------- | ----------------------------------------------------------------- |
| Subscriptions    | `/pages/sales/subscriptions`       | Who is on which plan, by state, plan and customer                 |
| One subscription | `/pages/sales/subscriptions/:id`   | Its lines, its billing history, and what may be done with it next |
| Plans            | `/pages/sales/subscriptions/plans` | What customers can subscribe to; `plans/new` and `plans/:id` edit |
| Billing runs     | `/pages/sales/subscriptions/runs`  | Preview what is due, bill it, and see how past runs went          |

The pages call the routes of `@gauzy/plugin-subscription` and import nothing from it.

## When it shows

Everything needs the feature `FEATURE_SUBSCRIPTION`, which is off by default: with it off there is no menu entry, and
the address leads back to the dashboard. The billing runs, and marking a period paid, waived or refunded, also need
`FEATURE_SUBSCRIPTION_BILLING`.

| To                                      | A person needs         |
| --------------------------------------- | ---------------------- |
| see subscriptions and plans             | `SUBSCRIPTIONS_VIEW`   |
| make a plan                             | `SUBSCRIPTIONS_CREATE` |
| change a plan or a subscription         | `SUBSCRIPTIONS_EDIT`   |
| bill, and settle a period               | `SUBSCRIPTIONS_BILL`   |
| see past runs and how far a run is      | `OPERATIONS_VIEW`      |
| read customers' names, and find by them | `ORG_CONTACT_VIEW`     |
| choose what a plan sells                | `ORG_INVENTORY_VIEW`   |

## Commands

```sh
yarn nx test plugin-subscription-ui
yarn build:package:plugin:subscription-ui
```
