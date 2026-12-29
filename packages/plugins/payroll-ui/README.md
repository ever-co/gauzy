# @gauzy/plugin-payroll-ui

The payroll pages of the Gauzy web app, over the `/payroll-run` routes of the API.

| Page                      | What it does                                                                        | Permission         |
| ------------------------- | ----------------------------------------------------------------------------------- | ------------------ |
| `/pages/payroll/runs`     | The pay runs of the organization with filters, and what was paid per currency       | `ORG_PAYROLL_VIEW` |
| `/pages/payroll/runs/new` | The period, the pay date, the frequency and the currency of a new run               | `ORG_PAYROLL_EDIT` |
| `/pages/payroll/runs/:id` | One run: its lines, what each employee takes home, and the steps open in its status | `ORG_PAYROLL_VIEW` |

Lines are added, changed and removed while a run is a draft. Submitting and canceling a run ask for `ORG_PAYROLL_EDIT`,
approving it and marking it as paid for `ORG_PAYROLL_APPROVE`. Marking a run as paid records the payment; no money is sent.

The menu group and the route appear only where `FEATURE_PAYROLL` is on for the selected organization. The feature is off
by default and comes with the API plugin `@gauzy/plugin-payroll`. The `/payroll-run` routes do not depend on it.

## Code

- `payroll-ui.plugin.ts` and `payroll-ui.routes.ts` register the menu group and the pages.
- `services/payroll-run-api.service.ts` is the only place that talks to `/payroll-run`.
- `runs/` holds the screens, `components/` what they share.

## Tests

```bash
yarn nx test plugin-payroll-ui
```
