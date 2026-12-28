# @gauzy/plugin-returns-ui

Sales > Returns of the Gauzy web app: returns, claims, exchanges and return reasons, over the API of
[`@gauzy/plugin-returns`](../returns/README.md).

| Page           | Path (under `/pages/sales/returns`) | What it shows                                                                                  | Permission       |
| -------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------- |
| Returns        | `/`                                 | Every return with its state, order, customer, reasons and how much of it arrived               | `RETURNS_VIEW`   |
| Return         | `/:id`                              | One return: its lines with what came back sound, damaged or not yet, and what may be done next | `RETURNS_VIEW`   |
| Claims         | `/claims`, `/claims/:id`            | What customers say is wrong with an order, and the decision about it                           | `CLAIMS_VIEW`    |
| Exchanges      | `/exchanges`, `/exchanges/:id`      | Goods that come back, the goods that go out in their place, and who pays the difference        | `EXCHANGES_VIEW` |
| Return reasons | `/reasons`                          | The reasons a return is filed under; add, edit, activate and deactivate                        | `RETURNS_VIEW`   |

## When it is shown

The Sales entry and the routes need the feature `FEATURE_RETURNS` for the tenant (off by default) and at least one of
the permissions `RETURNS_VIEW`, `CLAIMS_VIEW` and `EXCHANGES_VIEW`. With the feature off the app looks as it does
without the plugin.

## What may be done

An action is offered only when the state of the record and the permissions of the person allow it.

| Action                                        | State                             | Permission                            |
| --------------------------------------------- | --------------------------------- | ------------------------------------- |
| Approve a return                              | open, requested                   | `RETURNS_APPROVE`                     |
| Reject, with a reason                         | open, requested, approved         | `RETURNS_REJECT`                      |
| Cancel                                        | open, requested, approved         | `RETURNS_CREATE`                      |
| Create return shipment                        | approved                          | `RETURNS_CREATE`                      |
| Receive goods                                 | approved, partly received         | `RETURNS_RECEIVE`                     |
| Refund                                        | partly received, received, closed | `RETURNS_RECEIVE`, `REFUNDS_APPROVE`  |
| Close                                         | partly received, received         | `RETURNS_RECEIVE`                     |
| Approve, reject, close a claim or an exchange | as the API allows                 | `CLAIMS_RESOLVE`, `EXCHANGES_RESOLVE` |
| Cancel a claim or an exchange                 | open, requested, approved         | `CLAIMS_CREATE`, `EXCHANGES_CREATE`   |
| Change return reasons                         | any                               | `RETURNS_CREATE`                      |

Approving a claim for money back pays the refund, so it needs `REFUNDS_APPROVE` as well.

## How changes are made

- Every change of a return names the version on screen (`If-Match`). When somebody changed the return meanwhile, the
  dialog says so, keeps what was typed and shows the latest quantities.
- Receiving and refunding carry an `Idempotency-Key`. When no answer came, the dialog says that the change may or may
  not have been made and fixes what was entered: trying again sends the same request under the same key, so goods and
  money are not counted twice.
- When the API failed on the way (500 and above), or when the repeated request is refused, nothing more is sent from
  that dialog. The person goes back, sees the latest state and starts again from there. The same holds for a return
  shipment without an answer, because its route takes no key.
- Receiving takes a quantity for each line and one of three outcomes: return to stock, write off or damaged. An item of
  which only a part is damaged is received in two steps. A line that names a location of its own goes there, whatever
  location is chosen for the others, and the dialog says so.
- The API keeps one note and one reason per record. Where an entered text takes the place of one on record, the dialog
  shows the one that is replaced.
- The number of an order, its customer and the names of its items are read from the orders, for people with
  `ORDERS_VIEW`. Without it the pages work and leave those out.

## Tests

```bash
yarn nx test plugin-returns-ui
```
