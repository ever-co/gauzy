<!-- markdownlint-disable MD013 MD043 -->

# What Ever Gauzy sends to Ever Platform

Ever Gauzy has two optional modules that talk to Ever Platform: the **anonymous usage statistics**
([`@gauzy/plugin-ever-stats`](../../packages/plugins/ever-stats/README.md)) and the **connection**
([`@gauzy/plugin-ever-connect`](../../packages/plugins/ever-connect/README.md)). This page lists every
call either of them can make. Nothing else in Gauzy calls Ever Platform.

This page is published at [docs.gauzy.co](https://docs.gauzy.co/ever-platform/outbound-calls/) from
[`ever-co/gauzy-docs`](https://github.com/ever-co/gauzy-docs). The copy in
`ever-co/gauzy` (`tools/ever-platform/outbound-calls.md`) is the one CI checks against the
pinned contract; a change to it is copied to the published page.

## When nothing is sent

| Setting                                                                   | Effect                                                                                                   |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `EVER_STATS_ENABLED=false`                                                | The statistics module is not loaded: no route (`/api/ever-stats/*` answers 404), no timer, no request.   |
| Statistics switched off in Settings > Anonymous usage statistics          | The module stays loaded for the settings page; it sends nothing.                                         |
| `EVER_CONNECT_ENABLED` unset (the default), or anything but `true`        | The connection module is not loaded: no route (`/api/ever-connect/*` answers 404), no timer, no request. |
| `EVER_CONNECT_ENABLED=true`, not connected                                | Loaded and idle: no request until the operator of the installation connects with a code.                 |
| `ZITADEL_ENABLED=true` with an issuer on an Ever host, the connection off | The sign-in plugin does not use that issuer on a self-hosted installation, so nothing is sent to it.     |

Every call below needs its module on, and every call of the connection needs a connection the
operator made. A call that is listed but whose trigger never happens is never made.

## Every call

The table is generated from the outbound-call rows of the Ever Platform contract, at the exact version
the modules pin; a check in CI fails when the table, the modules' READMEs or the egress audit drift
from it. The row number is the contract's. Where Gauzy calls on a schedule of its own (rows 8, 14, 19 and 20),
the "When" and "How often" columns give Gauzy's.

<!-- generated:version (node tools/ever-platform/outbound-calls.mjs --write, from the pinned contract; do not edit by hand) -->

Contract version: `1.0.0-rc.10` (`@ever-co/connect-contracts` and `@ever-co/connect-tools` at the same version).

<!-- /generated:version -->

<!-- generated:calls (node tools/ever-platform/outbound-calls.mjs --write, from the pinned contract; do not edit by hand) -->

| # | Module | Request | When | What it carries | How often | How to stop it |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | connection | `GET /.well-known/ever-keys.json` | first signature verification; every 24 h; an unknown key id | none (read) | at most every 24 h; at most once per 10 min on an unknown key id | disconnect, or leave EVER_CONNECT_ENABLED unset |
| 3 | connection | `POST /v1/connect/redeem` | the operator submits a connect code; EVER_CONNECT_CODE at first boot | code, product, version, install_source, kind (self_hosted; cloud on deployments Ever operates), serves_products[], public_jwk (the connect key), tenant {product_tenant_id, product_org_id?, display_name}? (absent values are omitted, never sent as null); never the installation's address | once | do not connect |
| 4 | connection | `POST /v1/instances/token` | while connected: before the token expires, and after a 401 | grant_type, client_assertion_type, client_assertion (issuer and subject are the Ever Platform instance id returned at connect, never the statistics instance id) | every 50 min while connected (a token is kept for its hour; at most 60 an hour); on a 401 | disconnect |
| 5 | connection | `POST /v1/instances/me/tenant-links`, `DELETE /v1/instances/me/tenant-links/{link}` | an organization admin submits a link code or removes a link | link_code, product, product_tenant_id, product_org_id?, display_name? of the tenant | on action | do not link |
| 6 | connection | `POST /v1/instances/me/heartbeat`, `GET /v1/instances/me` | while connected; the status read also while an approval is pending and when an admin opens the connection page | version, module_version?, serves_products[]? (heartbeat); none (status read) | within 5 min of boot, then every 24 h | disconnect |
| 7 | connection | `GET /v1/instances/me/events`, `POST /v1/instances/me/events/ack` | while connected | cursor only | continuous long-poll (wait=25), or one read every 15 min with EVER_CONNECT_FEED_MODE=interval | disconnect |
| 8 | connection | `GET /v1/instances/me/entitlement`, `GET /v1/instances/me/tenant-links/{link}/entitlement` | while connected: at connect and at each link, with each heartbeat, on an entitlement notice on the event feed, on demand (Refresh, at most 6 an hour) | none (read; If-None-Match with the cached sequence number) | with the heartbeat (every 24 h); on a notice; on demand | disconnect |
| 9 | connection | `GET /v1/instances/me/integrations`, `GET /v1/instances/me/consent-url` | after a consent notice; on return from app.ever.co; when an admin opens the integrations tab | integration, link, return (query) | on action or notice | disconnect |
| 10 | connection | `PUT /v1/instances/me/integrations/{key}` | an admin disables an integration locally; an operator policy denies it | enabled: false, reason (instance or policy), tenant_link_id? | on action | none needed: this call only ever disables |
| 11 | connection | `POST /v1/instances/me/stats-link` | integration stats_link enabled (self-hosted installations only) | stats_instance_id, stats_public_jwk, statement_sig: a statement signed with the separate statistics key, sent under the connect-key token, so app.ever.co can show the installation's last report | once; again after Reset instance identity | disable stats_link |
| 14 | connection | `POST /v1/instances/me/oidc-client`, `GET /v1/instances/me/oidc-client` | integration ever_id_login enabled; then a status read until the client is ready | redirect_uri, logout_uri (the sign-in callback and back-channel logout addresses); the answer carries the client id and, once, the client secret | once per installation (one client serves every linked organization), when ever_id_login is enabled; a request that did not go through (no answer, or an error other than a 422 refusal, which is final) is sent again by the worker 30 s later, the wait doubling up to every hour; then a read at least 5 s later (on the next 15 s pass of the worker), the wait doubling up to every 5 minutes, until the client is ready | disable ever_id_login (the client is switched off on the Ever Platform side; enabling it again issues a new secret) |
| 16 | connection | `POST /v1/instances/me/disconnect`, `POST /v1/instances/me/keys` | the operator disconnects; the connect key is rotated | none (disconnect); public_jwk of the new connect key with two rotation proofs, one signed with the current connect key and one with the new key (rotation; the statistics key is never rotated by this call) | on action | none needed: operator action only |
| 17 | statistics | `POST /v1/stats/reports` | statistics module loaded and enabled | the ever.stats.v1 document: statistics instance id, product, version, channel, install source, coarse country, month, allow-listed counts, feature flags and integer aggregates | once a day at a jittered time; at boot when the last send is older than 24 h; a final re-send of the previous month on days 1-3 | EVER_STATS_ENABLED=false, or the settings toggle |
| 18 | connection | `PUT /v1/instances/me/public-url`, `DELETE /v1/instances/me/public-url` | integration instance_url enabled in app.ever.co by the organization that owns the connection and accepted by the operator; revoked | base_url (the installation's public address) | once; again when the address changes | disable instance_url (the address is removed from Ever Platform) |
| 19 | connection | `POST /v1/instances/me/person-links`, `DELETE /v1/instances/me/person-links/{ref}` | a user of the installation links or unlinks Ever ID; a one-time sync of links that existed before the installation connected. A link is accepted only for an Ever ID that signed in through this installation's own Ever ID client (otherwise `422 subject_unknown`, nothing stored), so report it after that sign-in | product_user_ref (the product's user id), identity_issuer, identity_subject, link_method, product_tenant_id?, product_org_id?, tenant_link_id?, display_name? of the tenant; never an e-mail or a person's name | on action (a link or an unlink); once for the links that existed before, by the worker once the sign-in client is ready (the linked tenants only, 200 a read); a report that did not reach Ever Platform, or a link just made that was answered 422 subject_unknown, is sent again 30 s later, the wait doubling up to a day, then given up; any other refusal is final (403 drops it: Sign in with Ever ID is off on Ever Platform); a link whose report ended on 422 subject_unknown (at once for a link that existed before) is reported again when its user next signs in with Ever ID | disable ever_id_login |
| 20 | connection | `POST /v1/instances/me/ack` | a deletion or export request for a person arrived on the event feed and was handled | job_id, result (deleted, anonymised, retained_legal, no_account, forwarded_to_controller, exported or failed), and only what that answer needs: detail.reason_code (a machine token, for failed), legal_basis (for retained_legal) or export_url (for exported: the https address of this installation's own export of the person's data, which Ever Platform stores for the person and never fetches) | once per request; an answer Ever Platform did not receive is kept and sent again by the API process holding the connection's lease, 30 s later, the wait doubling up to a day, until it is taken or refused | disconnect |
| 22 | connection | `POST /v1/identity/resolve` | a backend that holds only an Ever ID token needs the Ever Platform context of that sign-in | issuer, subject, id_token? | only on such a sign-in | disable ever_id_login |
| 31 | connection | `POST /v1/instances/me/integrations/{key}/accept` | the operator accepts or declines an installation-wide integration that waits for the local accept | consent_id, accepted | on action | none needed: operator action only |

<!-- /generated:calls -->

One more call exists, off by default and outside the table: with `EVER_CONNECT_PROVISION_ENABLED=true` on a connected installation with `EVER_CONNECT_ENABLED=true` and the Ever ID sign-in plugin loaded (`ZITADEL_ENABLED=true`), after a person created a workspace from Ever, `POST /v1/provision-intents/{jti}/complete` tells Ever Platform the ids of the new tenant, organization and owner and the addresses of this installation's web app and API (row 26 of the contract, one of its phase 3 rows). Without any of those, the routes answer 404 and the call is never made.

One more, off by default and outside the table too: with `EVER_CONNECT_USAGE_REPORTING_ENABLED=true` on a connected installation with `EVER_CONNECT_ENABLED=true`, for an organization whose link has the usage reporting integration (`usage_reporting`) enabled on Ever Platform (a consent in app.ever.co; on Ever Cloud, the cloud terms) and whose entitlement includes `features.usage_reporting`, `POST /v1/instances/me/usage` sends the number of active employees of that organization, once a day (row 27 of the contract). A count only: never a name, an e-mail address or an id of a person. Without any of those, it is never made.

One more, off by default and outside the table too: with `EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED=true` on a connected installation with `EVER_CONNECT_ENABLED=true` and the Ever ID sign-in plugin loaded (`ZITADEL_ENABLED=true`), `GET /v1/instances/me/tenant-links/{link}/memberships` reads the members of each linked Ever organization, page after page of 100, at most 1,000 pages a link (a longer list counts as a failed resync: nobody is removed for that link), once after each start, again after the event feed answered `410 resync_required`, and, after a resync that failed, again on a later read of the feed, no sooner than 30 s after the first failure (the wait doubling with each failure in a row up to 15 min; with `EVER_CONNECT_FEED_MODE=interval` that read can come later) (row 38 of the contract). It carries the link, the page size and the cursor of the previous page. Without any of those, it is never made.

Every request goes to `EVER_PLATFORM_API_URL` (the statistics: `EVER_STATS_API_URL`), both
`https://api.ever.co` by default. No request carries a person's name or e-mail address. The module
READMEs say in detail what each request carries and when.

## Calls of the contract that Gauzy does not make

The contract describes more calls for Gauzy than this release makes. These are never made, unless the table says otherwise:

<!-- generated:not-made (node tools/ever-platform/outbound-calls.mjs --write, from the pinned contract; do not edit by hand) -->

| # | Calls | Why Gauzy does not make them |
| --- | --- | --- |
| 2 | Legal texts | not built in this release |
| 23 | Signed-in person's context | not built in this release |
| 25 | Cloud billing link | not built in this release |
| 27 | Usage reports | made only with EVER_CONNECT_USAGE_REPORTING_ENABLED=true (off by default, see above) |
| 30 | Webhook endpoint | not built in this release |
| 33 | In-product consent | not served by version 1 of the Ever Platform API |
| 35 | Live event stream | not built in this release |
| 38 | Membership resync | made only with EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED=true (off by default, see above) |
| 5 | Tenant links: `PATCH /v1/instances/me/tenant-links/{link}` | not called: it moves the link of a single-organization product to a new organization id; Gauzy links each organization on its own and never moves a link |
| 14 | Ever ID sign-in client: `DELETE /v1/instances/me/oidc-client` | not called: this release never deletes its sign-in client; disabling ever_id_login switches the client off on Ever Platform, as the contract allows |

<!-- /generated:not-made -->

## Older features that call Ever servers

None of Gauzy's other features calls an Ever server by default. The egress audit (below) checks it
on every published build, with both modules off: no Ever host is looked up or requested by the API or
by the web app.

Chat link previews (`GAUZY_CHAT_LINK_PREVIEWS_ENABLED=true`, off by default, and only with chat on)
fetch the page of a link a person posted in chat, on that person's ask, from whatever public host
the link names (and, with `GAUZY_CHAT_LINK_PREVIEW_IMAGES_ENABLED=true` too, the picture that page
names, from its host). That is an Ever site only when an Ever link was posted. The previews never call Ever
Platform on their own, send nothing about the person or the installation (a generic user agent, no
cookie, no credential), and with the setting off make no request at all
([the chat plugin's README](../../packages/plugins/chat/README.md)).

## How it is checked

- **At run time**, the [egress audit](../../tools/egress-audit/README.md) runs the published API and
  web app images on Docker networks with no route out and records every DNS query and connection
  attempt, of the API and of a real browser that opens every page of the web app. With both modules
  off, or loaded but idle, there is none to an Ever host. With a module on, against a mock of Ever
  Platform, every call made is one of the table above.
- **In the code**, `node tools/egress-audit/static-hostnames.mjs` fails when code outside the modules
  names an Ever host (or the Ever Platform address variables) it did not name before, in the sources
  and in the built web app; `node tools/ever-platform/check-import-boundary.mjs` fails when code
  outside the modules imports them.

## How to verify yourself

Run the API with both modules off and capture its traffic (for example `tcpdump -i any host api.ever.co`,
or a Compose network with `internal: true`): there is none to Ever Platform. Or run the egress audit
locally, with Docker, at the root of a checkout of [`ever-co/gauzy`](https://github.com/ever-co/gauzy)
(the audit and its config live there; [its README](../../tools/egress-audit/README.md#running-it) has the
other modes and the route-list check):

```sh
npm ci --prefix tools/egress-audit --ignore-scripts
: > /tmp/api-empty.env
GAUZY_AUDIT_SECRET=$(openssl rand -hex 32) GAUZY_AUDIT_DOTENV=/tmp/api-empty.env \
  GAUZY_API_IMAGE=ghcr.io/ever-co/gauzy-api-demo:latest GAUZY_WEBAPP_IMAGE=ghcr.io/ever-co/gauzy-webapp-demo:latest \
  node tools/egress-audit/node_modules/@ever-co/connect-tools/dist/egress-audit/run.mjs \
  --config tools/egress-audit/egress-audit.config.json --mode off
```
