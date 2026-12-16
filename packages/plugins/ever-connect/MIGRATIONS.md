<!-- markdownlint-disable MD013 -- tables and paragraphs are kept on one line each (prettier formats the tables) -->

# Migrations of @gauzy/plugin-ever-connect

Plugins cannot carry their own migrations yet, so the tables of this plugin are created by a migration in `packages/core/src/lib/database/migrations/`. Move it here once plugins can own migrations.

| Migration                                         | Creates                                                                                                                                                                | Notes                                                                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `1790000021000-EverInstance.ts`                   | `ever_instance`                                                                                                                                                        | Owned by `@gauzy/plugin-ever-instance`; the connection key lives in its `connect*` columns.                                                      |
| `1790000021200-EverConnect.ts`                    | `ever_connect_connection`, `ever_connect_link`, `ever_connect_integration`, `ever_connect_policy`, `ever_connect_audit`, `ever_connect_lookup_cache` and their indexes | This plugin.                                                                                                                                     |
| `1791000003500-EverConnectIdentity.ts`            | `ever_connect_person_link_report`, `ever_connect_person_request` and their indexes; the column `ever_connect_connection.publicUrlCheckUntil`                           | This plugin (Sign in with Ever ID and a person's requests). `down` drops the two tables and the column.                                          |
| `1791000003950-EverConnectProvision.ts`           | `ever_connect_provision_intent`, `ever_connect_provision_result` and their indexes                                                                                     | This plugin (creating a workspace from Ever). `down` drops the two tables.                                                                       |
| `1791000019900-EverConnectMembershipResyncDue.ts` | the column `ever_connect_connection.membershipResyncDueAt`                                                                                                             | This plugin (a membership resync that failed stays owed across a lease takeover). One nullable column, added only when missing; `down` drops it. |
| `1791000094500-EverConnectTitleWatch.ts` | `ever_connect_title_watch` and its due-time index | Optional Company SI title withdrawals. Apply before enabling the monitor. |

It is hand-written for Postgres, MySQL and SQLite, uses `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` (MySQL: the indexes are part of the table), so running `up` twice is harmless, creates new empty tables only (no foreign key, no change to an existing table, no statement per tenant or per row), and takes a transaction-scoped advisory lock on Postgres so two API processes booting together run it one after the other. The `down` method of `1790000021200-EverConnect.ts` drops its six tables. The separate `1791000094500-EverConnectTitleWatch.ts` migration drops only `ever_connect_title_watch` on `down`. It runs whether or not the plugin is loaded; the tables stay empty when it is not.

Values are checked by the plugin, not by `CHECK` constraints, so a later state needs no table rebuild. Times are epoch milliseconds (`bigint`).

## `ever_connect_connection` (one row, `id = 'self'`)

`platformInstanceId` (the Registry id, a ULID), `kid`, `ownerOrgId`, `ownerHandle`, `apiUrl`, `publicUrl`, `status` (`connected`, `pending_approval`, `revoked`, `disconnected`), `connectedAt`, `connectedByUserId`, `lastHeartbeatAt`, `nextHeartbeatAt`, `leasedBy` / `leaseUntil` (the API process that runs the heartbeat and the feed), `feedCursor`, `envCodeConsumedHash` / `envCodeAttempts` / `envCodeNextAttemptAt` (`EVER_CONNECT_CODE`), `lastError` (a code, never a value), `revokedAt`, `instanceEntitlementJwsEncrypted` (AES-256-GCM) and its `Seq`, `Iat`, `Exp`, `FetchedAt`, `createdAt`, `updatedAt`. No credential column.

`publicUrlCheckUntil` (added by `EverConnectIdentity`): until when Ever Platform's check of `publicUrl` is pending; `/.well-known/ever-connect` answers only until then.

`membershipResyncDueAt` (added by `EverConnectMembershipResyncDue`): a membership resync that failed is owed again from this time, by whichever API process holds the lease then; empty when none is owed. Written by the lease holder only, cleared by a resync that worked.

## `ever_connect_link`

One row per Gauzy organization linked to an Ever organization: `tenantId`, `organizationId`, `integrationTenantId` (Gauzy's `integration_tenant` record of the link), `linkId` (unique), `everOrgId`, `everHandle`, `status` (`linked`, `suspended`, `orphaned`, `unlinked`), `entitlementJwsEncrypted` and its `Seq`, `Iat`, `Exp`, `FetchedAt`, `linkedByUserId`, `createdAt`, `updatedAt`, `unlinkedAt`, `liveKey` (`<tenantId>|<organizationId>` while the link is live, NULL once unlinked; unique, so one Gauzy organization has at most one live link, also under concurrent requests). Index on (`tenantId`, `organizationId`). There is no foreign key to the core tables: the rows of a deleted Gauzy tenant or organization are removed by the plugin (see the README, "What is stored").

## `ever_connect_integration`

The local state of an integration, installation-wide (`scope = 'instance'`) or per link (`scope` = the link id); unique on (`scope`, `name`): `tenantId`, `organizationId`, `integrationTenantId`, `scopeVersion`, `enabled`, `state` (`available`, `enabled`, `disabled`, `denied_by_policy`, `revoked_remote`, `coming_soon`, `pending_operator`), `operatorAccept`, `consentId`, `consentedAt`, `consentedByLabel`, `consentSource`, `termsVersion`, `dpaVersion`, `revokedAt`, `revokeSource` (`instance`, `platform`, `env`, `policy`, `operator`), `pendingRemoteRevoke`, `configEncrypted`, `createdAt`, `updatedAt`.

## `ever_connect_policy`

`integration` (primary key), `allowed`, `source` (`ui`, `default`), `changedByUserId`, `changedAt`.

## `ever_connect_audit`

Append-only: `at`, `tenantId` / `organizationId` (empty for an action on the installation), `actorUserId`, `actorLabel`, `action`, `integration`, `details` (JSON of ids and states only). Indexes on (`tenantId`, `organizationId`, `at`) and (`at`).

## `ever_connect_person_link_report`

One row per Ever ID link (`op = 'link'`) or unlink (`op = 'unlink'`) of a Gauzy user to report to Ever Platform: `origin` (`event`, `backfill`, `repair`), `userId`, `tenantId`, `tenantName` (the tenant's display name, never a person's name), `issuer`, `subject`, `subjectHash` (`sha256(<issuer>#<subject>)`), `linkMethod` (`explicit`, `confirmed`), `state` (`pending`, `sent`, `failed`, `dropped`), `attempts`, `nextAttemptAt`, `lastError` (a code), `sentAt`, `seq` (one more than the user's previous report; with `createdAt`, the order one user's reports are sent in), `createdAt`, `updatedAt`. Indexes on (`state`, `nextAttemptAt`), (`subjectHash`) and (`userId`, `state`). No e-mail address.

## `ever_connect_person_request`

One row per deletion or export request of a person (`id` = the event id): `kind` (`deletion`, `export`), `jobId`, `respondBy`, `subjectHashes` (JSON: the identities the request names), `userIds` (JSON: the Gauzy users linked to them, kept before any link is removed), `claimedBy` / `claimedUntil` (the handling working on it holds it until then, renewed while it runs; only that handling writes the answer), `result`, `reasonCode`, `legalBasis`, `exportUrlEncrypted` (AES-256-GCM), `state` (`pending`, `answered`, `rejected`), `attempts`, `nextAttemptAt`, `lastError` (a code), `answeredAt`, `createdAt`, `updatedAt`. Indexes on (`state`, `nextAttemptAt`) and (`jobId`).

## `ever_connect_provision_intent`

One row per signed request from Ever Platform to create a workspace (`jti`, the request's id): `intent` (the verified claims as JSON: the Ever organization's ids and public details (handle, display and legal name, country, website), the person's Ever ID subject, the plan, the job and step, the callback and return addresses and, when present, a billing customer reference; never an e-mail address), `keyHash` (unique: the SHA-256 of the one-time key the browser holds while the person signs in and confirms; the key itself is never stored), `idempotencyKey`, `status` (`pending`, `accepted`, `rejected`, `expired`), `result` (JSON of the ids created), `receivedAt`, `expiresAt` (the request's own expiry), `updatedAt`. Index on (`expiresAt`). A row is removed a day after the request ended, unless the report of its workspace is still open.

## `ever_connect_provision_result`

One row per idempotency key of a workspace creation (`idempotencyKey`, primary key; `jti` unique, so one request never creates under two keys): `status` (`pending`, `created`, `failed`), `everOrgId`, `everOrgKey` (unique: the Ever organization while the creation holds it, pending or created, NULL once it failed, so two keys never create a workspace for one Ever organization at once), `productTenantId`, `productOrgId`, `productUserId`, `employeeId`, `teamId` (filled step by step, so a creation that stopped is finished by its retry), `integrationTenantId` (Gauzy's record of the organization link), `errorCode` (a code), `claimedBy` / `claimedUntil` (the attempt creating it right now, renewed after each step), `completionState` (`pending`, `done`, `failed`), `completionAttempts`, `completionNextAt`, `completionError` (a code), `completedAt` (when Ever Platform answered), `tenantLinkId` (Ever Platform's id of the link, from its answer), `createdAt`, `updatedAt`. Index on (`completionState`, `completionNextAt`). No e-mail address.

## `ever_connect_lookup_cache`

The counterparty check's answers ("Check on Ever Platform" on a contact), per organization: `tenantId`, `organizationId`, `kind` (`vat`, `registration`, `email`), `hash` (the salted hash, never a value), `saltVersion`, `result` (the handle and features of a match as JSON; empty for "none found"), `expiresAt` (a match for a day, "none found" for an hour; expired rows are removed at the organization's next check); unique on (`organizationId`, `kind`, `hash`). Emptied for an organization when the integration is switched off.

## `ever_connect_title_watch`

Each approved publication under the monitoring switch registers one expiring obligation before
sending. The primary key authenticates the binding, revision and proof. The row contains the
tenant, organization and membership identifiers, source selector, hashed preview, revision,
observation and expiry in seconds, next due time in milliseconds and state (`watch`, `retract`
or `done`). The worker prunes expired queue metadata while enabled. The table is excluded from
exports. It stores no article or page text, usable approval, URL or bearer. Leave the migration
in place when disabling the feature. Dropping this table would lose pending withdrawals.
