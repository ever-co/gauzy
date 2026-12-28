# @gauzy/plugin-tax-ui

The settings pages of the [tax plugin](../tax): Settings → Tax categories, Tax rates, Tax regimes and Tax test bench.

| Page           | Route                              | Permission to see     | Permission to change  |
| -------------- | ---------------------------------- | --------------------- | --------------------- |
| Tax categories | `/pages/settings/taxes/categories` | `TAX_CATEGORIES_VIEW` | `TAX_CATEGORIES_EDIT` |
| Tax rates      | `/pages/settings/taxes/rates`      | `TAX_RATES_VIEW`      | `TAX_RATES_EDIT`      |
| Tax regimes    | `/pages/settings/taxes/regimes`    | `TAX_REGIMES_VIEW`    | `TAX_REGIMES_EDIT`    |
| Tax test bench | `/pages/settings/taxes/test-bench` | `TAX_RATES_VIEW`      | changes nothing       |

The pages and their menu entries show only while `FEATURE_TAX` is on for the organization. Someone who may see a page
but not change it opens every form locked.

- **Rates** are edited as percentages; the API stores fractions. The parts of a rate are written as one list, and their
  shares have to add up to 100%. A rate that becomes a fixed one gets its fixed part first, because the API checks one
  against the other. A share of a fixed rate charges nothing, so the form warns about a tax line that is one.
- **Regimes** need at least one rate. A rate that is in a regime applies only to documents of that regime, and the form
  names the rates a save would narrow like that.
- **A save in two requests** (a rate and its parts, a regime and its rates) takes the first one back when the second
  fails; a new record is deleted again. Between the two requests the first one applies to documents. If the first one
  cannot be taken back it stays, and the form says that only a part was saved and stays open; the next save then states
  everything. The same goes for a new regime when no answer came for its rates.
- **Deleting a regime** leaves its rates limited to it, so a rate that is in no other regime applies to no document. The
  question before the delete says so.
- **Test bench** asks the routes that exist (`POST /tax-regimes/resolve`, `/tax-rates/resolve`, `/tax-rates/calculate`)
  and stores nothing. `/tax-rates/resolve` selects no regime, so the page shows its answer as the general rates and takes
  the rates of a regime from the calculation.
- **Deleting** keeps the record, because documents already taxed name it; it can be restored from the same list.

The texts are the `TAX_ENGINE` keys of the app's locale files (`packages/ui-core/i18n/assets/i18n`). The plugin is
registered in `apps/gauzy/src/plugin-ui.config.ts`.

```bash
yarn nx test plugin-tax-ui
```
