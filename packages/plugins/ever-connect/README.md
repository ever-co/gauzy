<!-- markdownlint-disable MD013 -- tables and paragraphs are kept on one line each (prettier formats the tables) -->

# @gauzy/plugin-ever-connect

Connects an Ever Gauzy installation to Ever Platform, links its organizations to Ever organizations, and keeps the state of each integration the organizations consent to in app.ever.co.

**Off by default.** Unless `EVER_CONNECT_ENABLED=true`, the connection module is not part of the API at all: none of its routes (`/api/ever-connect/*` answers 404), no timer, no HTTP client object, no request. Loaded but not connected, it sends nothing until the operator of the installation submits a connect code.

One route is always there, whatever the setting: the read-only [licence summary](#licence-and-members-suggestions-self-hosted-installations) of a self-hosted installation (`GET /api/ever-connect/licence-summary`). It reads this installation's database and sends nothing anywhere.

The web part is [`@gauzy/plugin-ever-connect-ui`](../ever-connect-ui/README.md): **Integrations > Ever Platform**.

## Optional Company SI consultation

The chat panel can offer a separate **Ask Company SI** question for an approved organization.
The answer and its record references are transient. Closing the panel clears them, changing
organizations resets the panel, and the answer clears after one minute. A missing grant or failed
consultation leaves the regular chat available. Nothing is written to chat history or the ordinary
model context by this control.

The feature is off by default. It requires the existing Ever Connect and AI chat gates, the
`AI_CHAT_ACCESS` permission, `GAUZY_SI_CHAT_ENABLED=true` and an absolute
`GAUZY_SI_CHAT_BINDINGS_FILE` path to a private, read-only operator mount. The mount is a JSON
array of explicitly approved bindings. An empty array grants no access. Each entry names the
current `tenantId`, `organizationId`, `instanceId`, `linkId`, `consentRef`, allowed `sources`
(a nonempty array of source identifiers) and `expiresAt` in Unix seconds. It contains two
exact HTTPS origins, `platformOrigin` and `apiOrigin`, and one separate service `credential`
issued only for that link. HTTP on loopback is limited to tests and development. Never put this
file in source control or expose it to browsers. Bindings must reflect the organization's current
approval. Replace the mount atomically on withdrawal, scope changes or credential rotation.

Both routes require `?organizationId=` and the signed-in member's usual access.
`GET /api/ever-connect/company-consultation` checks local availability only.
`POST /api/ai-chat/conversations/{conversationId}/consultations` accepts a `question` up to
4,000 characters and a fresh UUID `requestId`. Send the authenticated member's matching
`Tenant-Id` and `Organization-Id` headers. The conversation UUID comes from the active
Gauzy chat. A new conversation can use a fresh UUID before its first ordinary message.
An existing conversation must belong to this user, tenant and organization.

The chat tool registry keeps explicit consultations separate from model-selected calls.
The response is a single transient `data-consultation` event on a `text/event-stream`
response. Its `id` matches the request. Its `data` contains only `answer` and structured
`evidence`. Show the result only after the terminal `[DONE]` marker. Discard interrupted
streams and clear results on identity, organization or conversation change. Never import
a browser transcript, replay this event as a chat message or retry through another provider.
Requests with `Last-Event-ID` are refused. Each process rejects reused request IDs from the
same user and organization for five minutes.

Only the active local membership ID and the ask scope go to the
Platform grant endpoint. Only the explicit question goes to the approved Company SI run endpoint.
No browser credentials, chat turns, files, attachments or page contents are forwarded. The
server reads the run on the same origin for up to eight seconds. Only the approved answer and
structured evidence are returned. The deployment must enforce its own request and spending
limits on these optional endpoints. On timeout or disconnect the server requests a stop for
the observed run if the same grant still applies. Delivery of that cancellation is best effort.

### Optional SDK issuance for consultations

Only set `GAUZY_SI_SDK_TOKENS_ENABLED=true` after verifying that the installed Ever Connect SDK
includes `instances.tenantLinks.siAppToken`. With it enabled, the server uses the mapped member
and approved grant for one `si:ask` request. An unavailable or incompatible SDK refuses the
consultation. With the switch off, the existing direct transport remains in use. Both paths
expect only the exact service origin, signed app credential and its Unix expiry in seconds.
The app refuses expired credentials and lifetimes above five minutes. It checks expiry again
after the member and organization checks. Do not copy credentials into browser or chat state.

### Optional administrator controls

These controls require a current organization membership, the Admin or Super Admin role,
and both `AI_CHAT_ACCESS` and `INTEGRATION_EDIT` on their API routes.
Each control is off by default. Opening chat makes no external administrator request.
An administrator explicitly opens **Company profiles**, **Review Help Center title** or **Review Docs title**.

To opt in, add the relevant nested object to an approved binding in the private mount.
Each object requires their own `org` matching the linked Platform organization, `consentRef`,
short-lived `expiresAt` in Unix seconds and dedicated `credential`. Never reuse a credential
across bindings, operations or the instance connection. The browser receives no service secrets.

| Switch | Binding object | Authority |
| --- | --- | --- |
| `GAUZY_SI_PROFILES_ENABLED=true` | `administration` | A Platform administrator grant restricted to this organization |
| `GAUZY_SI_EVIDENCE_ENABLED=true` | `evidence` | A Company SI feed grant restricted to this company and the `gauzy` source with kind `help-center-title` |
| `GAUZY_SI_DOCS_ENABLED=true` | `documents` | A separate Company SI feed grant restricted to this company and the `gauzy` source with kind `docs-title` |

Under the consultation route, `GET profiles` reads approved company profiles and whether
this Gauzy link is enabled. `PUT profiles` accepts only `revision`, `policy`, `enabled` and
`profiles`. The server derives the remote organization and link, reads the current selection
and preserves unrelated applications and personal profiles. Disconnecting removes only this
Gauzy link. A stale selection returns 409 and requires another review. The only external
profile destination is `GET/PUT /v1/inference/organizations/{org}` on the approved Platform origin.

For either title feed, allow `gauzy` in `sources`. On the receiving side, assign a separate
credential to each source and kind. Never grant a title producer a company-wide feed key.
Set `roles` on each enabled binding to a nonempty list of approved Company SI role IDs.
Only one title and audience can be open for review at a time.

A title delivery can retry once when the receiver explicitly refuses a future observation
before writing it. This requires HTTP 422, `future_observation` and a `Retry-After` of one to three
seconds. Gauzy adds two seconds for clock adjustments, stays within the original eight-second
timeout, checks the grant and approval again and reads
the current title before republishing the same bytes. It never advances the expiry or backdates
the observation. Keep the two hosts synchronized. Check the recipient ledger after an uncertain
delivery before taking further action.

**Help Center** requires `ORG_HELP_CENTER_EDIT`. Set `evidence.articleId` to one approved article
UUID. The Help Center
plugin and its tables must be available. `GET title` previews the title and audience locally.
Only active, published, top-level articles and categories in this organization qualify.
Employee-only, project-linked, archived and removed articles are excluded. Review the text
for sensitive information before approving it. Article bodies, author details and attachments
are excluded.

**Docs** requires `DOCS_READ`, `DOCS_MANAGE` and the Docs plugin tables. Bind
`documents.documentId` to a page UUID and `documents.contentRevision` to the positive integer
revision that was reviewed. `GET document-title` previews only the name of a ready, searchable,
approved and indexed organization-wide editor page. Private, nested, team, archived, deleted,
externally sourced, file-backed, linked or individually shared pages are excluded. Bodies,
attachments and version history are never selected. Update the binding for a new revision.
The Docs record ID starts with `doc-` to distinguish identical UUIDs across the two sources.

`POST title` and `POST document-title` accept only the corresponding preview's one-minute
`approval` and an `action` of `publish` or `withdraw`. The server rechecks access, the
source, the approved title and audience, then sends one revision
to `POST /v1/ingest/deliveries` on the approved Company SI origin. The title expires within
five minutes. Review and publish again after edits. To remove an earlier revision, preview
again and choose **Withdraw title**, including after the record was deleted or made private.
This sends an explicit null replacement. Remove the operator grant after withdrawal.
If it has already expired, let the last revision expire or revoke it at the receiving service.

### Automatically withdraw a restricted title

Apply the additive `EverConnectTitleWatch1791000094500` migration first. Set
`GAUZY_SI_TITLE_WITHDRAWALS_ENABLED=true` on all API replicas alongside the existing
connection, consultation and relevant title switches. Without it, withdrawal stays manual.
Only newly approved publications are monitored. Publishing fails if the obligation cannot be saved.
The queue stores local identifiers, timestamps, state and verification hashes. It contains no title,
usable approval, service credential or destination address.

Every five seconds each process can claim up to 32 due checks, four at a time. A restarted
process can reclaim a stalled check after 15 seconds. The worker rechecks the approving membership
and exactly the same title selector as the preview. If the member leaves, the title changes,
the page becomes restricted or the selector cannot verify access, the worker sends a null
replacement under the same approved feed grant. It cannot publish a title. It uses only the next
integer after the original revision so a late withdrawal cannot supersede a newer approval.
An uncertain withdrawal retries the same request until the original expiry. Reopening the
page or restoring membership never republishes it.

This is periodic checking. Queue load, outages, a changed binding or a revoked credential can delay
or prevent withdrawal. The receiving service still enforces the original expiry of at most five
minutes. Before changing the link, record, audience, destination or grant, withdraw manually
and verify the receipt. After a generic recheck warning, verify the migration, link, grant
and service availability. If access must end immediately, revoke it at the receiving service.
Turning the switch off stops further checks. It does not recall a delivered response.

Run the isolated, synthetic browser check with `node packages/plugins/ai-chat-react-ui/verification/company-consultation.cjs`
from the repository root with Playwright Chromium available. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`
to use an installed browser. The script intercepts all requests. Set `SCREENSHOT_DIR` to an
existing directory for optional captures.

## When nothing is sent

| Setting                                              | Effect                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `EVER_CONNECT_ENABLED` unset, or anything but `true` | The module is not loaded. Nothing is sent, nothing is scheduled. Any value other than `true`/`false` is reported once in the log. |
| `EVER_CONNECT_ENABLED=true`, not connected           | Loaded and idle: no request, no timer, until the operator connects (or `EVER_CONNECT_CODE` is set).                               |
| The desktop apps (Gauzy Desktop with its integrated server, Gauzy Server, Gauzy API Server) | They set `EVER_CONNECT_ENABLED=true` for the API they run, unless `EVER_CONNECT_ENABLED` in their additional settings, or else in the environment the app was launched with, switches it off (`false`, `off`, `no`, `0`, `disabled`), so the setup wizard's "Connect after setup" leads to a working **Integrations > Ever Platform**. A blank setting counts as not set: the launch value applies, and with none (or a blank one) it is `true`. Any other value (not `true`, `on`, `yes`, `1`) is passed on as typed, so the first row applies: the module stays off and the log says once that the setting is not valid. Until someone connects, the row above applies: nothing is sent, unless `EVER_CONNECT_CODE` is set (see [Environment variables](#environment-variables)). |
| Connected                                            | Only the requests listed below, each on its own trigger.                                                                          |
| `EVER_APP_LAUNCHER_ENABLED` unset, or anything but `true` | The App Launcher's routes are not registered (404) and none of its reads is ever made, connected or not.                     |
| `EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED` unset, or anything but `true` | The membership sync's handler is not registered: membership events are acknowledged and nothing changes, and the members of linked organizations are never read. |
| `EVER_CONNECT_USAGE_REPORTING_ENABLED` unset, or anything but `true` | The usage report's handler is not registered: usage reporting (`usage_reporting`) reads "coming soon", and no employee is counted or reported, whatever Ever Platform says. |

## Anonymous usage statistics

The anonymous usage statistics are a separate module with their own switch: see [`@gauzy/plugin-ever-stats`](../ever-stats/README.md). Connecting does not change them, and disconnecting does not stop them. The connection uses its own key; the statistics key never signs a connection request.

## Ever Platform connection

### Who can do what

- **The operator of the installation** (an active super admin listed in `EVER_OPERATOR_USER_IDS`, or by address in `EVER_OPERATOR_EMAILS` for an account of the first tenant, or the first super admin of a single-tenant installation; on Ever's cloud, see below): connects and disconnects the installation, checks a connection waiting for approval, replaces the connection key, sets the instance policy, and accepts or declines the installation-wide integrations. Everyone else gets 404 on these routes.
- **On Ever's cloud** (`EVER_INSTALL_SOURCE=cloud`) every tenant's super admin is only that, so none of them is the operator: only an active super admin whose user id is listed in `EVER_CONNECT_CLOUD_OPERATOR_USER_IDS` (by id only, never by address; checked against the database at each request) gets the Connection tab and these routes, for the connection made with `EVER_CONNECT_CODE` or connected again after a disconnect. Unset, nobody, as before. The anonymous statistics' operator routes stay closed on the cloud whatever it lists.
- **The web app's menu probe** (`GET /api/ever-connect/probe`, the operator only): `{ loaded, managed_by, status, connected }`, nothing else and no request to Ever Platform. Everyone else, and every caller where the module is not loaded, gets 404, so **Settings > Ever Platform** is shown only to the operator of an installation where the module is loaded.
- **Organization administrators** (the existing integration permissions `INTEGRATION_VIEW/ADD/EDIT/DELETE`): link their organization with a link code, ask for the consent link of their organization's integrations, switch them off.
- Nobody enables an integration from Gauzy: an owner or administrator of the linked Ever organization consents in app.ever.co. An installation-wide integration (`instance_url`, `stats_link`, `ever_id_login`, `webhooks`) then waits for the operator's accept here, and nothing of it moves before.

### What connecting sends

`POST /v1/connect/redeem`: the connect code, `product` (`gauzy`), the Gauzy version, `install_source` (from `EVER_INSTALL_SOURCE`, never guessed), `kind` (`self_hosted`, or `cloud` with `EVER_INSTALL_SOURCE=cloud`), `serves_products: ["teams"]` when this API also serves Ever Teams (`EVER_STATS_SERVES`), the public part of the connection key this installation makes, the origin of the web app (`CLIENT_BASE_URL`) so app.ever.co can send an administrator back (only an https origin, or plain http on `localhost`, `127.0.0.1` or `[::1]`; Ever Platform keeps only a digest of it), and, when the operator chooses to link their organization at once, its tenant and organization ids. Never an address of the API, a name or an e-mail address. The ids Ever Platform answers (the Registry id, the key id of the key just sent, the link id) are checked before they are kept.

Before the code is used, Ever Platform's key manifest is fetched and verified; after it, the entitlement document is fetched and verified. When either cannot be verified, nothing is stored.

### Requests made while connected

All requests go through the Ever Platform SDK's client (`@ever-co/connect-sdk`, pinned to an exact version), except the App Launcher's reads, which are listed in "App Launcher" below and are made only while it is on: only `EVER_PLATFORM_API_URL`, no redirects followed, no cookies, a 10 s deadline for writes and 6 s for reads, `User-Agent: ever-connect-sdk/<version> (gauzy/<version>)`, an `Idempotency-Key` on writes. The instance token is kept in memory only.

A spec checks this table against the outbound-call rows of the SDK's contracts package (`@ever-co/connect-contracts`, `ROWS`): every request below is one of the SDK's, under its row number.

| #   | Request                                                                                                              | When                                                                                                                                       | What it carries                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 1   | `GET /.well-known/ever-keys.json`                                                                                    | before connecting; every 24 h; an unknown key id                                                                                           | nothing                                                                             |
| 3   | `POST /v1/connect/redeem`                                                                                            | the operator submits a code; `EVER_CONNECT_CODE` once                                                                                      | see above                                                                           |
| 4   | `POST /v1/instances/token`                                                                                           | when a token is needed (one an hour)                                                                                                       | a client assertion signed with the connection key                                   |
| 5   | `POST /v1/instances/me/tenant-links`, `DELETE /v1/instances/me/tenant-links/{link}`                                  | an administrator links or unlinks an organization; a linked Gauzy organization or tenant is deleted                                        | the link code, `gauzy`, the tenant and organization ids                             |
| 6   | `POST /v1/instances/me/heartbeat`, `GET /v1/instances/me`                                                            | a minute after connecting or starting, then every 24 h; **Check again** on a connection waiting for approval                               | the version, the module version, the products served, the integrations denied here |
| 7   | `GET /v1/instances/me/events`, `POST /v1/instances/me/events/ack`                                                    | a long poll (or every 15 min with `EVER_CONNECT_FEED_MODE=interval`)                                                                       | the feed cursor                                                                     |
| 8   | `GET /v1/instances/me/entitlement`, `GET /v1/instances/me/tenant-links/{link}/entitlement`                           | connect, link, each heartbeat, an `entitlement` event, Refresh                                                                             | the stored sequence number (`If-None-Match`)                                        |
| 9   | `GET /v1/instances/me/integrations`, `GET /v1/instances/me/consent-url`                                              | connect, link, an event about a consent, the Integrations & data tab (at most once every 30 s per API process); "Enable in app.ever.co…" | the integration key, the link, the return address                                   |
| 10  | `PUT /v1/instances/me/integrations/{key}`                                                                            | an integration switched off here, or denied by the operator (again at each heartbeat until Ever Platform takes it)                        | `enabled: false`, the reason, the link                                              |
| 11  | `POST /v1/instances/me/stats-link`                                                                                   | once, when `stats_link` is enabled (consent in app.ever.co and the operator's accept); never with `EVER_INSTALL_SOURCE=cloud`              | the anonymous statistics id and public key, signed with the statistics key          |
| 14  | `POST /v1/instances/me/oidc-client`, `GET /v1/instances/me/oidc-client`                                              | once, when Sign in with Ever ID is enabled; then read until the client is ready (5 s, then less often, at most every 5 min)                | the Ever ID callback and back-channel logout addresses of this API                  |
| 16  | `POST /v1/instances/me/disconnect`, `POST /v1/instances/me/keys`                                                     | the operator disconnects; the operator replaces the connection key                                                                         | nothing; the new public key and two proofs (signed with the old and the new key)    |
| 18  | `PUT /v1/instances/me/public-url`, `DELETE /v1/instances/me/public-url`                                              | the operator reports or withdraws the installation's address, only while `instance_url` is enabled (consent in app.ever.co and the operator's accept) | the address the operator typed (`base_url`); never one read from this server's own host or settings |
| 19  | `POST /v1/instances/me/person-links`, `DELETE /v1/instances/me/person-links/{ref}`                                  | a Gauzy user of a linked tenant links or unlinks an Ever ID while Sign in with Ever ID is enabled; the existing links once, when it starts | the Gauzy user id, the Ever ID issuer and subject, how the link was made, the tenant and organization ids, the tenant link, the tenant's name |
| 20  | `POST /v1/instances/me/ack`                                                                                          | a person's deletion or export request arrives on the event feed                                                                           | the request's job id, the answer, and only what that answer needs: a reason code (failed), the legal basis (retained_legal) or the link to this installation's own export (exported) |
| 22  | `POST /v1/identity/resolve`                                                                                          | an Ever ID sign-in whose token carries none of Ever Platform's claims, while Sign in with Ever ID is enabled                               | the Ever ID issuer and subject                                                      |
| 31  | `POST /v1/instances/me/integrations/{key}/accept`                                                                    | the operator accepts or declines an installation-wide integration                                                                          | the consent id, accepted or not                                                     |

Two requests of these rows are never made: `PATCH /v1/instances/me/tenant-links/{link}` (row 5: it moves the link of a single-organization product to a new organization id; Gauzy links each organization on its own) and `DELETE /v1/instances/me/oidc-client` (row 14: disabling Sign in with Ever ID switches the client off on Ever Platform instead).

One more request, only with `EVER_CONNECT_PROVISION_ENABLED=true` (off by default, and not part of the table: it is one of the contract's phase 3 rows): `POST /v1/provision-intents/{jti}/complete` (row 26 of the contract). When: a workspace was created from Ever (`EVER_CONNECT_PROVISION_ENABLED=true`): right away, then again after 1 minute, longer each time, at most 4 hours apart, 8 attempts in all, until Ever Platform has it. What it carries: the request's id, this installation's id, the new tenant, organization and owner ids, the web app and API addresses.

One more, only with `EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED=true` (off by default, and not part of the table; the call goes through the SDK's client like the others, with the operation as the published contract describes it): `GET /v1/instances/me/tenant-links/{link}/memberships` (row 38 of the contract). When: once after each start, after the feed answered `410 resync_required`, and, after a resync that failed, on a later read of the feed, no sooner than 30 seconds after the first failure (the wait doubling up to 15 minutes; with `EVER_CONNECT_FEED_MODE=interval` that read can come later; see "Missed changes" below), for each linked organization, page after page of 100, at most 1,000 pages a link (a longer list counts as a failed resync: nobody is removed for that link). What it carries: the link, the page size and the cursor of the previous page; it answers the members as the membership events name them (Ever ID issuer and subject, the Gauzy user when Ever Platform has a person link, the Ever role).

One more, only with `EVER_CONNECT_USAGE_REPORTING_ENABLED=true` (off by default, and not part of the table): `POST /v1/instances/me/usage` (row 27 of the contract), for an organization whose link has usage reporting enabled. When: once when it is enabled, then once a day (with the heartbeat). What it carries: the meter `employees.reported`, the number of active employees of the linked organization and the day, with the organization's link (`Ever-Link-Id`); never a name, an e-mail address or an id of a person. See "Usage reporting" below.

Two more, only for an organization whose owner or administrator enabled them in app.ever.co (not part of the table either: they are rows of the contract's phase 4, and the identifier upload is not served by version 1 of the Ever Platform API; see "Checking a contact on Ever Platform" and "Being found by your partners" below):

- `GET /v1/lookup/salt` and `POST /v1/lookup` (row 13 of the contract), while the counterparty check is enabled. When: a person clicks **Check on Ever Platform** on a contact (or opens a contact, with the automatic check on); the salts at most once a day. What it carries: the salt version and at most 100 salted hashes, with the organization's link (`Ever-Link-Id`); never a value.
- `PUT /v1/instances/me/tenant-links/{link}/identifiers` and `DELETE /v1/instances/me/tenant-links/{link}/identifiers` (row 12 of the contract), while discoverability is enabled. When: once when it is enabled, again when the organization's tax id changes and under a new salt version (checked at each heartbeat, with one salt read), and the removal when it is switched off. What it carries: the kind (`vat`), the salt version and the salted hash of the organization's tax id; never the tax id.

No request is made on sign-in or when a record changes, except the removal of the link of a Gauzy organization or tenant that was deleted (row 5) and, while Sign in with Ever ID is enabled, the Ever ID links of Gauzy users (row 19) and an Ever ID sign-in whose token carries none of Ever Platform's claims (row 22, at most 6 seconds; the sign-in goes on without an answer); a workspace created from Ever is reported until Ever Platform has it (row 26); while discoverability is enabled, a change of the organization's tax id (row 12). Opening the Integrations & data tab re-reads the states (row 9) at most once every 30 seconds per API process, whoever opens it. No request carries a person's name or e-mail address.

### Integrations in this release

| Integration                           | State here                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Installation address (`instance_url`) | consent in app.ever.co, then the operator's accept; then the operator types the address on the Connection tab (see "The installation's address") |
| Link usage statistics (`stats_link`)  | consent in app.ever.co, then the operator's accept; not offered with `EVER_INSTALL_SOURCE=cloud`    |
| Sign in with Ever ID (`ever_id_login`) | consent in app.ever.co, then the operator's accept; "coming soon" while Ever Platform says so    |
| Check contacts on Ever Platform (`counterparty_lookup`) | consent in app.ever.co, for the organization; needs `features.lookup` in its entitlement |
| Let your partners find you (`counterparty_discoverable`) | consent in app.ever.co only, for the organization; needs `features.discoverability` in its entitlement |
| Usage reporting (`usage_reporting`)   | only with `EVER_CONNECT_USAGE_REPORTING_ENABLED=true` ("coming soon" otherwise): consent in app.ever.co (on Ever Cloud, the cloud terms), for the organization; needs `features.usage_reporting` in its entitlement |
| Every other integration               | "coming soon": nothing of it moves, whatever Ever Platform says                                     |

The definitions (what each one moves, why, how often, what Ever Platform keeps) are the Ever Platform SDK's, the same data app.ever.co shows on its consent screen; **Show scope** shows them read-only.

An integration runs here only when this release has code for it: the three of the connection itself, and those a handler is registered for (the counterparty check and discoverability, and usage reporting with its switch on). Without one an integration reads "coming soon", whatever Ever Platform says: in this release, among others, granting a provider access (`provider_access`) and installs from apps.ever.co (`marketplace_installs`). Registering a handler is all it takes to make one available.

### Checking a contact on Ever Platform

"Is this client or supplier on Ever Platform?", answered without uploading contacts. Off unless an owner or administrator of the linked Ever organization enabled **Check contacts on Ever Platform** in app.ever.co and the organization's entitlement includes the feature (`features.lookup`); otherwise the contact page shows no button and `POST /api/ever-connect/lookup` answers 403 (`integration_disabled` or `entitlement_required`) before anything is sent.

- **The button.** A person who may see integrations (`INTEGRATION_VIEW`) clicks **Check on Ever Platform** on a contact and checks its e-mail address (from the contact), a VAT number and a registration number (typed; the contact's fiscal information is offered as a suggestion to edit) with the country they belong to. Nothing is written back to the contact.
- **What is sent.** The API normalises each value and hashes it with the published salt, with the SDK (`hex(sha256(salt ‖ ":" ‖ kind ‖ ":" ‖ value))`); a value that cannot be normalised (a VAT number without its country prefix and no country, an e-mail address without `@`) is answered "cannot be checked" and never sent. Ever Platform receives the salt version and the hashes, with the organization's link. The values never leave this installation and are never logged; Ever Platform keeps none of the hashes (only rate counters).
- **What comes back.** For each identifier an organization chose to make discoverable: its handle (`ever.co/<handle>`) and what it offers on Ever Platform. Otherwise "No discoverable organization found", which says nothing about whether it uses Ever Platform.
- **Kept here.** Each answer, per organization, in `ever_connect_lookup_cache` (the salted hash and the handle): a match for a day, "none found" for an hour. Switching the integration off removes them. The salts are read at most once a day.
- **Limits.** At most 30 checks a minute per organization ask Ever Platform from one API process; beyond that, and when Ever Platform says so, 429 with `Retry-After`.
- **Automatic check.** "Check a contact automatically when it is opened", on the integration's row of Integrations & data (`INTEGRATION_EDIT`; `PUT /api/ever-connect/integrations/counterparty_lookup/options` with `{ "auto_check": true }`), is **off** by default and part of what is enabled in app.ever.co. When on, opening a contact checks its e-mail once (the kept answer is used for a day); when off, nothing is checked until the button is clicked. It is kept as the `LOOKUP_AUTO_CHECK` setting of the organization's link.

### Being found by your partners

An organization that wants partners who already know its tax id to find its Ever Platform handle turns on **Let your partners find you** in app.ever.co (never from here, Ever Cloud included). Until then, and while its entitlement does not include `features.discoverability`, nothing is computed or sent, whatever changes in the organization.

- **When it is enabled**, the organization's tax id (`taxId`, with the country of the organization's address when the number has no country prefix) is normalised and hashed here, with the SDK, under each active salt, and only the hashes are uploaded. Again on each change of the tax id (in the order the changes were saved), and at each heartbeat when the upload no longer matches what the organization holds (a change made elsewhere, or a new salt version Ever Platform published). A cleared tax id removes the upload. Gauzy has no registration number or billing e-mail on an organization: those can be added in app.ever.co.
- **When it is switched off** (here or in app.ever.co), the upload is removed; if Ever Platform cannot be reached, the integration is off here at once and the removal is sent again at each heartbeat until Ever Platform takes it.
- The tax id and its hashes are never logged; the audit records the upload and its removal with ids and counts only. What is kept here is the salt versions of the last upload and whether a removal is pending (sealed, on the integration's row).

`EVER_CONNECT_INTEGRATIONS_DENY=counterparty_lookup,counterparty_discoverable` (or the instance policy) switches both off for every organization of the installation at once: the button disappears and nothing more is sent.

### Usage reporting

Off unless `EVER_CONNECT_USAGE_REPORTING_ENABLED=true` (exactly), on an installation with `EVER_CONNECT_ENABLED=true`. Then, for each linked organization whose link has **Usage reporting** enabled on Ever Platform (an owner or administrator of the Ever organization consents in app.ever.co; on Ever Cloud it is part of the cloud terms) and whose entitlement includes `features.usage_reporting`:

- **What is counted.** The organization's active employees: people (an agent employee is not one), active, not archived and not deleted. The count is made here; nothing else of the organization is read.
- **What is sent.** `POST /v1/instances/me/usage` with one item, `{ "meter_key": "employees.reported", "quantity": <the count>, "period": "<YYYY-MM-DD>" }` (the day in UTC, five minutes back so a clock slightly ahead never names a day that has not started), and the organization's link in `Ever-Link-Id`. Ever Platform keeps the latest count of each month. The idempotency key names the link, the day and the count, so a report sent again (after a restart) is taken once.
- **When.** Once when it is enabled, then once a day with the heartbeat, by the API process that holds the connection's lease. A report Ever Platform refuses (`422`) is not sent again that day; one it could not take (no answer, a server error, the integration not enabled there yet) is sent again at the next heartbeat. When it answers `429`, the day's pass stops there, and the links it left out go first at the next heartbeat.
- **Switched off** (here, by the instance policy, by `EVER_CONNECT_INTEGRATIONS_DENY=usage_reporting`, or in app.ever.co), unlinked or disconnected: reports stop. What was sent before stays on Ever Platform for the time its consent screen states.
- The audit records each report (`usage.report`) with the link id, the day, the count and whether it was taken; never a person.

### Switching off, disconnecting, revocation

- **Disable** switches an integration off here first, always: nothing of it runs any more, whatever Ever Platform answers (a redirect, a refusal, no answer at all). Ever Platform is then told, and told again at each heartbeat until it takes it.
- An **installation-wide integration** runs only after the operator's accept here, for that consent: when Ever Platform reads one as enabled without that accept (or after a new consent), it waits for the operator.
- The **instance policy** (or `EVER_CONNECT_INTEGRATIONS_DENY`, which wins) denies an integration for every organization of the installation.
- **Disconnect** tells Ever Platform (at most 10 seconds), then, whatever it answered, switches every integration off, archives the links, deletes the entitlement documents, drops the connection key (the next connect makes a new one) and stops the heartbeat and the feed.
- When Ever Platform revokes the installation, the same steps run.
- **Replace key** (Connection tab) makes a new connection key and installs it on Ever Platform with two proofs, one signed with each key; the installation stays connected.
- When `ENCRYPTION_KEY` or `JWT_SECRET` changes, the connection key can no longer be read: nothing can be sent, and the Connection tab says so. Disconnect, then connect again with a new code: a new key is made.

### Sign in with Ever ID

Lets the people of this installation sign in with their Ever ID through this installation's own sign-in client, without the operator creating one by hand. It needs the Ever ID sign-in plugin ([`@gauzy/plugin-auth-zitadel`](../auth-zitadel/README.md)) and an https `API_BASE_URL` (or `ZITADEL_CALLBACK_URL`).

- **What enabling sends:** the Ever ID callback (`ZITADEL_CALLBACK_URL`, else `${API_BASE_URL}/api/auth/zitadel/callback`) and the back-channel logout address next to it (row 14). Nothing else.
- **What it receives:** the Ever ID issuer, the client id and the client secret. The secret is handed over once; it is stored encrypted (AES-256-GCM, like the connection key) and given to the Ever ID sign-in plugin, where settings from the environment win, key by key. If it is lost (`ENCRYPTION_KEY` or `JWT_SECRET` changed, or it was handed over before), the Integrations & data tab says to enable the integration again in app.ever.co.
- **Switching it off**, its revocation in app.ever.co and a disconnect forget the client here (Ever Platform deactivates it); the Ever ID links of Gauzy users stay, and so do their Gauzy accounts.
- **Links:** while it is enabled, a Gauzy user of a tenant linked to an Ever organization who links or unlinks an Ever ID of Ever Platform's issuer is reported (row 19), so that the person's deletion or export request later reaches this installation. Only ids, the issuer and subject, how the link was made and the tenant's name are sent; never an e-mail address or a person's name. The reports of one user are sent in the order they were made. Ever Platform takes a link only for a person who signed in through this installation's own client (`422 subject_unknown` otherwise). A report that does not go through is retried for up to a day, then given up (audited); a link that existed before and is refused that way is final at once, and reported again when its user signs in with Ever ID. Once the client is ready, the links that existed before are reported once, for the linked tenants only (retried until done, also after a restart).
- **Sign-in:** a sign-in whose ID token carries none of Ever Platform's `urn:ever:*` claims asks Ever Platform about that identity (row 22), only for Ever Platform's own issuer, and goes on without the answer after 6 seconds.

### A person's deletion and export requests

When a person whose Ever ID is linked here asks Ever Platform to delete or export their data, the request arrives on the event feed (`ever.registry.person.deletion_requested`, `ever.registry.person.export_requested`) naming the person's identities by digest only (`sha256(<issuer>#<subject>)`). Each request is recorded by its event id, with the identities it names and the Gauzy users linked to them (looked up before anything is removed), and answered once (row 20); a handling that stopped half-way is taken up again for the same accounts, and an answer that cannot be sent is kept and sent again. Answers are not gated by any integration: a request already received stays answerable after Sign in with Ever ID is switched off.

| Request  | Here                                                                                                                                | Answer                                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Deletion | the link reports of those identities are removed, the Ever ID links are removed and the Gauzy sessions opened through them end; then the account-deletion feature | `deleted`, `anonymised` or `retained_legal` (with the legal basis) from that feature; `failed` (`account_deletion_pending`) while none is bound: the links are gone but the accounts still hold the person's data, so the request stays open; `no_account` when nothing is linked |
| Export   | the export feature prepares an export of the linked accounts                                                                          | `exported` with the https link to that export (Ever Platform stores the link and never fetches it); `failed` (`export_not_available`) while none is bound; `no_account` |

### Roles from Ever (membership sync)

Off unless `EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED=true` (exactly), on an installation with the Ever ID sign-in plugin loaded (`ZITADEL_ENABLED=true`); otherwise its handler is not registered at all, and the feed acknowledges these events and changes nothing.

When a person is added to an Ever organization linked to a Gauzy organization here, their role there changes, or they leave it, Ever Platform sends one event per tenant link on this installation's feed (`ever.registry.membership.created`, `.role_changed`, `.removed`): the link, the person's Ever ID (issuer and subject), the Gauzy user when Ever Platform has a person link for them, and the Ever role. Never an e-mail address, a name or a person id. Nothing is sent back.

- **Who:** the one Gauzy user of the link's tenant whose Ever ID link (made by the Ever ID sign-in plugin only after the person proved both sides) is that issuer and subject; when the event names a Gauzy user, it must be that one. Nobody, or two users: nothing changes. **No user is ever created from an event**, and nothing is kept for a person without a linked Gauzy user: their role is applied by the first event that arrives after they linked their Ever ID.
- **Which organization:** the one of the live tenant link the event names (status `linked`); a suspended, orphaned or unknown link changes nothing.
- **Roles.** Gauzy roles are the tenant's, so the user of the link's tenant gets the role:

| Ever role | Gauzy role                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| `owner`   | `ADMIN` (never `SUPER_ADMIN`: that is the tenant owner's, made when the workspace was created)                  |
| `admin`   | `ADMIN`                                                                                                         |
| `member`  | no role from Ever: the user keeps their own; an `ADMIN` the sync granted gives back the role they had before it |
| any other | nothing changes                                                                                                 |

- **Who may agree to that:** an admin of the tenant. A link made by someone who is no `ADMIN` or `SUPER_ADMIN` there (`INTEGRATION_ADD` can be given to any role) makes nobody `ADMIN`; memberships are still applied. The maker of a link is judged by the role they hold, or held when their account was deleted (`by_admin` in the `link.create` audit row), so a link stays good when the admin who made it leaves. For a link made before that was recorded, whose maker's account no longer exists, nothing is known: it still makes an `ADMIN`.
- **Changes.** `created`: the user becomes a member of the organization (an inactive membership is made active again, else one is added) and gets the role. `role_changed`: the role, for an active member only. `removed`: an `ADMIN` the sync granted gives back the role before it, and the user's membership of the organization becomes inactive.
- **Never:** deleting a user, a membership row or anything a person made; changing a `SUPER_ADMIN`; taking away an `ADMIN` given in Gauzy, or a role changed in Gauzy after the sync granted it (only the sync's own `ADMIN`, while the user still has it, is taken back; a role change the sync sees ends its grant for every organization). When the role the grant replaced was deleted meanwhile, the least-privileged role is given instead (`VIEWER`, else `EMPLOYEE`, else none). While another linked organization of the same tenant still holds the sync's current `ADMIN` grant, the `ADMIN` stays; the role given back is always the one that grant replaced (a grant made after the role was changed in Gauzy voids the earlier one).
- **Missed changes (resync):** when the feed has to be resumed past changes it no longer keeps (`410 resync_required`, after a long time offline), and once after each start, the API process holding the lease reads the current members of each linked organization again (`GET /v1/instances/me/tenant-links/{link}/memberships`, 100 a page, every page up to 1,000 a link; after a `410`, before the feed's position moves on, so a process that stops or loses the lease meanwhile leaves the resync to the next lease holder, which is answered `410` again; after a start, before the first read of the feed), checking it still holds the lease before each change, and applies them with the rules above, each right after the last change applied for the person (so the next event of the feed still applies after it, and an older one read again is skipped): someone the sync keeps as a member (its last change left them one) only gets the role, as `role_changed` does (made inactive in Gauzy, they are not made a member again); anyone else joins, as `created` does. Once a link's whole list was read, an active member the sync keeps whom the list no longer names is removed, as `removed` does; nobody else is (not a member who joined in Gauzy and was never named by Ever Platform, not a user with no Ever ID of that issuer here), and an empty list, or one with an entry that cannot be read, removes nobody. A resync that changes nothing writes no audit row; those that apply something say `source: resync` in their row. `404 module_disabled` (Ever Platform sends no membership changes) means there is nothing to make up for, said once in the log; any other failure stops the resync with a warning, and it is owed again: the process holding the lease runs it on a later read of the feed, after a wait that doubles from 30 seconds up to the feed's interval (the feed is read on meanwhile). The debt is kept on the connection row (`membershipResyncDueAt`), so a lease taken over by another process meanwhile still runs it once it is due. With the membership sync off, that column is neither read nor written. Logged by counts of outcome codes only.
- **Unlinking** an organization changes no role and no membership: what the sync applied stays as it is in Gauzy. From then on that organization's grant no longer keeps an `ADMIN` when another linked organization demotes or removes the person, and its events (a link that is no longer `linked`) change nothing.
- **Repeats and order:** each applied event is one `membership.sync` audit row of the organization (ids, the Ever role, the roles before and after and the outcome), which is also how the sync remembers what it did: the same event again changes nothing, and an event older than the last one applied for that person and organization (by its time, then its id) is skipped; an event without its time is not applied. The change and its audit row are written in one transaction: a database failure rolls both back and fails the feed page, which is read again.

### Creating a workspace from Ever

Off unless `EVER_CONNECT_PROVISION_ENABLED=true` (exactly), on a connected installation with the Ever ID sign-in plugin loaded (`ZITADEL_ENABLED=true`); otherwise every route of it answers 404 and nothing of it runs.

A person who starts a company on app.ever.co and chooses Ever Gauzy is sent to `GET /api/ever-connect/provision#intent=<signed request>`. The request is signed by Ever Platform with a key of its root-verified key manifest (`/.well-known/ever-keys.json`, purpose `intent`); it names this installation's product, the Ever organization (its ids and public details: handle, names, country, website), the person's Ever ID, the plan and where to go back, and never an e-mail address. It rides in the URL fragment, which never reaches a server log.

1. The page removes the fragment from the address bar and sends the request to `POST /api/ever-connect/provision/preflight`, which verifies it (signature, issuer, audience, this installation, product, times) and keeps it under a one-time key (only its SHA-256 is stored).
2. The person signs in with Ever ID. The sign-in must be the Ever ID the request names; otherwise nothing is created ("Signed in as a different Ever ID than the one that started this").
3. One confirmation page shows what will be created, the e-mail of the person's own Ever ID, which becomes the owner's address, and the documents Gauzy requires a new account to accept (recorded as on the register form). On **Create**: the tenant, the organization, the owner as `SUPER_ADMIN`, the owner's employee and a team (unless the request says otherwise) are created through Gauzy's own paths, already linked to the Ever ID and to the Ever organization; an `Ever_Connect` record of the link and one `provision.accept` audit row (ids only) are written with the last step.
4. Ever Platform is told (row 26 above, with the instance token) and answers the link it recorded; the link is then kept like one made with a link code. The person is signed in and can go back to Ever.

Repeats are safe: the same request (its idempotency key) answers the workspace already created and never makes a second one; a request used under another key is refused; an Ever organization already linked by another creation is refused. A creation that stopped half way is finished, with the same tenant and organization, by its retry. The plan in the signed request is the entitlement: the check of it calls no payment provider, and Gauzy's own register route and its subscription check are unchanged (the new tenant is otherwise set up as any new tenant is). 10 requests a minute per address on each route.

### App Launcher

Off unless `EVER_APP_LAUNCHER_ENABLED=true` (exactly, read once at start) with the Ever ID sign-in plugin (`ZITADEL_ENABLED=true`) and this plugin (`EVER_CONNECT_ENABLED=true`) loaded; otherwise its routes are not registered (they answer 404), nothing of it runs, and sign-ins keep no Ever ID refresh token. A module registered while `EVER_CONNECT_ENABLED` is off registers none of it either. It shows a signed-in person the Ever apps and "Your apps": what the Ever organization linked to their current Gauzy organization installed from apps.ever.co, and its apps with a live deployment. The web app renders it in its header.

- `GET /api/ever-connect/launcher/config` (signed in, any member): `{enabled, current: "ever-gauzy", worksAppUrl, signInAvailable}`. `signInAvailable` is `true` when the person has no Ever ID session that can read their apps (they signed in some other way): the launcher then offers to sign in with Ever ID.
- `GET /api/ever-connect/launcher/apps?organizationId=` (signed in, a member of that organization, else 403; no new permission): the element's data (`items`, `meta`, as `AppLauncherListResponse`), `signInAvailable`, and `error` (`{section: "works", code}` when "Your apps" could not be read this time; the Ever apps are always there). An organization that is not linked gets an empty "Your apps".
- Both answer only the person's own first-party session: a request with a third-party OAuth app's token (whatever its scopes, an identity-only app included) or a session started from a personal API token gets 403 `first_party_only`, before anything is read.
- Both answer only the browser origins of `EVER_APP_LAUNCHER_ORIGINS` (default: the origin of `CLIENT_BASE_URL`; a request without `Origin` only when the browser marks it `Sec-Fetch-Site: same-origin`), else 403 `origin_not_allowed`. Both send `Cache-Control: no-store`. No answer carries a token.

To read "Your apps" the API exchanges the person's Ever ID token (RFC 8693, at Ever ID, through the Ever ID sign-in plugin, which keeps the refresh token of each Ever ID session while the launcher is on, encrypted by this module as it stores its own documents, under a purpose of its own; see that plugin's README) for a token with the `apps:read` scope and Ever Platform's audience (`EVER_PLATFORM_PROJECT_ID`). Ever Platform answers such a token on the two reads below only, and only for an organization the person belongs to. The token stays in the API's memory, per person and Ever ID session, until a minute before it expires (an hour at most); it is never stored, never sent to the browser, never put in an address and never logged. An answer is reused for 60 seconds per person and organization, in memory.

The launcher's reads, each to a fixed path, under the same rules as the SDK's client (no redirect followed, no cookie, a deadline, a size limit). The two Ever Platform reads are not in the operation table of the SDK release this module pins yet; they move to the SDK's client once it has them.

- `GET <EVER_WORKS_API_URL>/api/app-launcher/platforms`: the public catalog of Ever apps, without any credential, at most once an hour (2 s deadline). When it cannot be read, a bundled list is shown.
- `GET <EVER_PLATFORM_API_URL>/v1/orgs/{org}/installs` and `GET <EVER_PLATFORM_API_URL>/v1/orgs/{org}/apps?limit=100`: when a person opens the launcher for a linked organization (at most once a minute per person and organization), with the delegated token in the `Authorization` header and the Ever organization's id in the path. Nothing else is sent.
- At Ever ID (the sign-in plugin's issuer): a refresh request and the token exchange, at most once per person and Ever ID session while the token lasts.

### `/.well-known/ever-connect`

Registered outside `/api` while this module is loaded. It answers only while Ever Platform checks the installation's address (for 10 minutes after the operator reported it): a short-lived statement signed with the connection key, `{iss: <the installation's id>, aud: "urn:ever:instance-url", url, iat, exp}` with `exp` at most 10 minutes after `iat`. At any other time it answers 404, exactly as an address that does not exist.

### The installation's address

Off until an owner or administrator of the Ever organization that connected the installation enables **Installation address** (`instance_url`) in app.ever.co and the operator accepts it here (on Ever's cloud, a listed operator). Then the Connection tab asks the operator for the installation's public address, and nothing is sent until they type one: it is never read from this server's own host, `API_BASE_URL` or `CLIENT_BASE_URL`.

- `PUT /api/ever-connect/public-url` with `{ "url": "https://…" }` (the operator): an https address with a host name (no IP address, no credentials, query or fragment, at most 255 characters; another port than 443 is kept, for an installation served on one) is normalised (lower-case host, no default port) and sent (row 18); Ever Platform answers it as it keeps it, which is what the tab then shows. 409 `not_connected` or `consent_required` before; 400 `url_invalid` for an address that cannot be published. `/.well-known/ever-connect` answers its statement for 10 minutes after.
- `DELETE /api/ever-connect/public-url` (the operator) withdraws it (row 18). Switching **Installation address** off, here or in app.ever.co, or disconnecting forgets it here; Ever Platform removes its copy when the integration ends.
- The audit records `integration.configure` for `instance_url` with `reported` or `withdrawn`, never the address.

### Entitlements

Ever Platform signs an entitlement document for the installation and one for each linked organization; the module verifies each one (issuer, key, signature, schema, this installation and the expected organization link, never older than the stored one) before it stores it, and refreshes them with the heartbeat, on the feed's entitlement events and on demand (*Refresh*, at most 6 an hour).

- **Grace ladder**: a document is *valid* until it expires (7 days after it was issued), then in *grace* for 30 days (or the `grace_s` it names): its Ever Platform features still apply and the Entitlements tab says since when it could not be refreshed. After that, or without a document, or once the installation was revoked, the Ever Platform features of that organization are *paused*. Nothing else of Gauzy depends on a document: every other feature, route and setting works the same with or without one.
- **Licence line**: each licence certificate id a document names is shown as "Licence EVER-… active". It is shown, never checked by any feature.
- **Offline import**: an installation without a route to Ever Platform imports a downloaded document, from the Entitlements tab (the operator, `POST /api/ever-connect/entitlement/import` with `{ "jws": "…" }`, at most 16 KiB) or with `EVER_ENTITLEMENT_FILE` at start. The same checks apply; the document must name this installation or one of its organization links (otherwise 422), and the installation must have been connected once (otherwise 409). A document is stored only if no other was stored while it was verified (compare and set; otherwise 409 `entitlement_changed`, import again). Stored and refused documents are audited, never the document itself.

### What is stored

Tables `ever_connect_connection`, `ever_connect_link`, `ever_connect_integration`, `ever_connect_policy`, `ever_connect_audit`, `ever_connect_lookup_cache` (the counterparty check's answers, a day at most), `ever_connect_person_link_report` (the Ever ID links waiting to be reported) and `ever_connect_person_request` (a person's requests and the answers given), `ever_connect_provision_intent` and `ever_connect_provision_result` (the requests to create a workspace and the workspaces created, with their reports) (see [MIGRATIONS.md](MIGRATIONS.md)); a link is also recorded as an `integration_tenant` named `Ever_Connect`. The connection key (in `ever_instance`), the entitlement documents, Sign in with Ever ID's client and an export link are stored encrypted (AES-256-GCM, from `ENCRYPTION_KEY`, else from a non-default `JWT_SECRET`); connecting is refused without one of them. The audit holds ids and states only. None of it is included in export archives.

- **After a disconnect** the connection row keeps its ids and times (status `disconnected`, no document, no key), the links stay as archived rows (`unlinked`, no document), and the integration states, the policy and the audit stay, for the operator.
- **When a Gauzy organization or tenant is deleted**, its link is removed on Ever Platform (best effort) and here, and its rows are deleted from `ever_connect_link`, `ever_connect_integration`, `ever_connect_lookup_cache` and `ever_connect_audit`; the audit keeps one row of the installation saying a deleted organization's link was removed, without the organization's ids. The tables have no foreign keys, so this runs when Gauzy deletes the organization through its entities and, for any other deletion, before each heartbeat, each read of the event feed and each re-read of the states.

## Licence and members suggestions (self-hosted installations)

A self-hosted installation needs no account, no licence and no connection: every feature works, for any number of members. This part only **suggests**, to the people who run the installation, connecting to Ever Platform and buying members. It refuses, holds and limits nothing: there is no check where an employee, an agent, a user or an invite is created, no route answers differently above a number of members, and setup asks for no licence key. `licence-no-guard.spec.ts` pins that.

### `GET /api/ever-connect/licence-summary`

Always part of the API, also with `EVER_CONNECT_ENABLED` unset: it is a small module of its own (`EverConnectLicencePlugin`), and the connection module stays unloaded. It reads this installation's database only (the count, and the entitlement document already stored): **it makes no request, to Ever Platform or anywhere else**, writes nothing, and is answered with `Cache-Control: no-store`.

- **Who**: the owners and administrators of the tenant (roles `SUPER_ADMIN` and `ADMIN`); everyone else gets 403. On an installation with more than one tenant only its operator gets it (404 for everyone else): a tenant there does not run the installation.
- **Answer**:

    ```json
    {
    	"selfHosted": true,
    	"connectAvailable": true,
    	"connected": true,
    	"licence": { "ids": ["EVR-…"], "planCode": "…", "tier": "paid", "status": "valid" },
    	"members": { "used": 27, "employees": 25, "agents": 2, "covered": 25 },
    	"state": "over",
    	"notice": { "kind": "over_licence", "members": 27, "covered": 25, "extra": 2 },
    	"pricing": { "includedMembers": 25, "additionalMemberMonthlyUsd": 5 },
    	"links": {
    		"connect": "https://app.ever.co/connect/new?product=gauzy",
    		"addMembers": "https://app.ever.co/o/<handle>/billing",
    		"pricing": "https://gauzy.co/pricing"
    	}
    }
    ```

- **What is counted** (`members.used`): the active employees of the caller's tenant that are neither archived nor deleted, people (`employees`) and agents (`agents`, `employee.kind = 'agent'`) together, with one `COUNT` on `employee`. Inactive, archived and deleted records are not counted. Nothing else uses this number: payroll, the statistics and the usage report count as they did.
- **What a licence covers** (`members.covered`): `limits.members` of the installation's verified entitlement document, when it is a whole number of 0 or more. `-1` (unlimited), no document, or a document that expired: `null`, and then the installation is never said to be over its licence.
- **`connectAvailable`**: `true` where the connection module is loaded (`EVER_CONNECT_ENABLED=true`), so a connect code can be used on **Integrations > Ever Platform**.
- **`state`**:
    - `cloud`: Ever operates the installation (see below). Nothing is counted, nothing is read, nothing is shown.
    - `not_connected`: no connection to Ever Platform, or the connection is switched off, or what is stored of it cannot be read (see `notice`).
    - `no_licence`: connected, and the document names no licence (the free tier, or no document yet).
    - `covered`: a licence, and the members are within what it covers, or what it covers is not known.
    - `over`: a licence that covers fewer members than there are.
- **`notice`**: the one suggestion the web app may show. `over_licence` when `state` is `over`; `no_licence` when there is no licence and there are more than 25 members (`LICENCE_INCLUDED_MEMBERS`, what a licence includes); otherwise `null`. `extra` is `members - covered`. When the stored connection cannot be read (its tables are missing), or a document is stored and cannot be read (the secret that protects it changed, or it is damaged), the answer is `not_connected` with `notice: null`: a licence may be in what could not be read, so the installation is never told it has none, and nothing is suggested on a guess.
- **`links`**: where the buttons lead. `pricing` is the product's own page (`https://ever.team/pricing` when `EVER_STATS_SERVES` is exactly `teams`); `addMembers` carries the handle of the Ever organization the installation is connected to, which Ever Platform already has, and nothing else.

Another web app of the same installation (Ever Teams) shows the same suggestions by reading this route with the person's own token: `state`, `notice`, `members`, `pricing` and `links` are all it needs, and any answer other than 200 means "show nothing".

### Ever-operated installations never get a suggestion

There the answer is `{ "selfHosted": false, "state": "cloud", "notice": null, … }` and the employees are not even counted. An installation is Ever-operated when either holds:

1. its operator declared it: `EVER_INSTALL_SOURCE=cloud`;
2. it answers on one of Ever's own domains (`gauzy.co`, `ever.team`, `ever.works`, `ever.co`, and their subdomains): the host of `API_BASE_URL` or `CLIENT_BASE_URL`, or of the request itself (`Host`, `X-Forwarded-Host`, `Origin`).

The second is a safety net for an Ever deployment that does not declare its install source. It only ever hides the suggestions: it changes nothing else, and not the install source the installation reports. The web app applies the same rule before it asks (see its README), so on Ever's cloud the route is not even called.

### What is shown, to whom, and what is sent

- **Shown** by [`@gauzy/plugin-ever-connect-ui`](../ever-connect-ui/README.md), to owners and administrators only, never to a regular member: a Licence section on **Integrations > Ever Platform**, one notice that can be dismissed, and an optional "Connect to Ever Platform" card on the first-run page and in the desktop setup wizard ("Connect" or "Not now").
- **Blocked**: nothing. No code reads the summary to decide anything.
- **Sent**: nothing new. The summary is made from what the installation already has. While the installation is not connected, nothing about its members, its licence or these suggestions leaves it. Connecting sends what "What connecting sends" lists, as before. The buttons are plain links to app.ever.co or to the product's site, opened in a new tab.

## Environment variables

| Variable                                               | Default               | Meaning                                                                                                                               |
| ------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `EVER_CONNECT_ENABLED`                                 | unset (off)           | `true` loads the module                                                                                                               |
| `EVER_PLATFORM_API_URL`                                | `https://api.ever.co` | Ever Platform's address (https; plain http only for a local or private address, with a warning). An address that cannot be used means nothing is sent |
| `EVER_CONNECT_CODE`                                    | unset                 | a connect code used from the first start; tried again later only after a network failure or a refusal made here before the code is sent (`platform_url_unusable`, `key_material_missing`, `keys_unverifiable`); any other answer, `code_invalid` included, uses it up                                 |
| `EVER_CONNECT_INTEGRATIONS_DENY`                       | unset                 | integration keys denied for every organization (comma separated, or `*`)                                                              |
| `EVER_CONNECT_FEED_MODE`                               | `longpoll`            | `interval`: one read of the event feed every 15 minutes                                                                               |
| `EVER_CONNECT_PROVISION_ENABLED`                       | unset (off)           | `true` (exactly) lets a person create a workspace from Ever (see "Creating a workspace from Ever"); otherwise its routes answer 404 |
| `EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED`                 | unset (off)           | `true` (exactly), with `ZITADEL_ENABLED=true`, applies the Ever roles of linked organizations to their Gauzy users (see "Roles from Ever") |
| `EVER_APP_LAUNCHER_ENABLED`                            | unset (off)           | `true` (exactly), with `ZITADEL_ENABLED=true`, turns on the App Launcher (see "App Launcher"); otherwise its routes answer 404 and nothing of it runs |
| `EVER_APP_LAUNCHER_ORIGINS`                            | the origin of `CLIENT_BASE_URL` | the browser origins the App Launcher's routes answer (comma separated, at most 50)                                          |
| `EVER_PLATFORM_PROJECT_ID`                             | unset                 | Ever Platform's audience, which the App Launcher's token is exchanged for (shared with the Ever ID sign-in plugin); unset, "Your apps" is not read |
| `EVER_WORKS_API_URL`                                   | `https://api.ever.works` | for the App Launcher: where the public catalog of Ever apps is read (https; an address that cannot be used means the bundled list is shown) |
| `EVER_WORKS_APP_URL`                                   | `https://app.ever.works` | for the App Launcher: where its "Manage" link leads                                                                          |
| `EVER_ENTITLEMENT_FILE`                                | unset                 | a downloaded entitlement document (`.jws`), imported once when the connection starts, for an installation without a route to Ever Platform; the operator can also import one on the Entitlements tab |
| `EVER_INSTALL_SOURCE`                                  | `self-hosted`         | how the installation is deployed, declared by the operator; `cloud` means Ever operates it                                            |
| `EVER_OPERATOR_USER_IDS`, `EVER_OPERATOR_EMAILS`       | unset                 | the operators of the installation (shared with the statistics module)                                                                 |
| `EVER_CONNECT_CLOUD_OPERATOR_USER_IDS`                 | unset                 | with `EVER_INSTALL_SOURCE=cloud` only: the user ids (comma separated) of the super admins who operate the connection of Ever's cloud; ignored elsewhere, with one warning |
| `ENCRYPTION_KEY`                                       | unset                 | the key the connection key and documents are stored under (else a non-default `JWT_SECRET`)                                           |
| `CLIENT_BASE_URL`                                      |                       | the web app address app.ever.co may send an administrator back to (only its origin is declared; https, or plain http on `localhost`, `127.0.0.1` or `[::1]`, else not sent) |
| `EVER_PLATFORM_ISSUER`, `EVER_PLATFORM_ROOT_KEYS_FILE` | unset                 | tests against a mock platform only: honoured only when `EVER_PLATFORM_API_URL` is a local or private address (`localhost`, `127.0.0.0/8`, `::1`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), as the SDK honours them; never for a public address |

## How to verify yourself

Run the API with `EVER_CONNECT_ENABLED` unset and capture its traffic (for example `tcpdump -i any host api.ever.co`, or a Compose network with `internal: true`): there is none from this module, and `/api/ever-connect/status` answers 404. `/api/ever-connect/licence-summary` answers an owner or administrator in that state too, and asking for it causes no traffic either. Set `EVER_CONNECT_ENABLED=true` without connecting: still none. After connecting, every request is one of the table above.
