# @gauzy/plugin-business-documents-ui

Settings → Numbering for the Ever Gauzy app: every number series of the organization (spec
[`docs/specs/features/business-document-engine`](../../../docs/specs/features/business-document-engine/)).

- **List**: the series with their prefix, digits, next value, step and restarts, and the number the next document gets;
  narrowed by the start of the key. A series that starts at 1 again with its next document says so.
- **Edit** a series, **move its counter forward** or **restart** it. Each dialog shows the next number now and afterwards
  before anything is saved, from the series as it is stored when the dialog opens. The API decides: it refuses to move a
  counter back and to move or restart a series that must stay without gaps, and the dialog shows its reason.
- **One organization**: only the series of the organization selected in the header are listed and changed. The API works
  in the organization of the access token, which can name another one or none, so the page leaves out the rest.
  With no organization selected it only says so.

The page is `/pages/settings/numbering`. It needs the feature `FEATURE_BUSINESS_DOCUMENTS`, which is off by default, and
the permission `SEQUENCES_VIEW`; the actions need `SEQUENCES_EDIT`. While the feature is off there is no Settings entry,
and the route only says that it is off. The page uses the core API (`/api/sequences`), so it works without the
`@gauzy/plugin-business-documents` API plugin.

Registered in `apps/gauzy/src/plugin-ui.config.ts`. Tests:

```bash
node node_modules/jest/bin/jest.js -c packages/plugins/business-documents-ui/jest.config.ts
```
