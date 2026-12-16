# @gauzy/plugin-integration-ai

<!-- cspell:words SPKI RGBA PLTE -->

This library was generated with [Nx](https://nx.dev). It contains the AI
Integration Plugin for the Gauzy platform.

## Building

Run `nx build plugin-integration-ai` to build the library.

## Running unit tests

Run `nx test plugin-integration-ai` to execute the unit tests via
[Jest](https://jestjs.io).

## Optional protected self-review

This separate API lets an employee request a proposal draft, a screening answer,
a skills comparison, or a description of a newly supplied image. It is disabled
by default. It requires a compatible Gauzy AI protected-analysis endpoint. The
original integration, its API key, automatic screenshot events and standard chat
do not enable these routes. The review inbox cannot update an application,
employee, time log or screenshot.

### Operator setup

Keep both services off until the following are ready.

1. Use a single Gauzy API replica for this pilot. It keeps at most 128 entries
   in memory, with at most three per employee over the two-minute grant
   lifetime. A restart loses the inbox and denies pending callbacks. Route each
   callback to the issuing replica. No background replay occurs.
2. Generate **separate Ed25519 key pairs** for Gauzy and Gauzy AI. Provide the
   local private key as base64url PKCS#8 DER without padding in
   `GAUZY_ANALYSIS_SIGNING_KEY` and the peer public key as base64url
   SPKI DER without padding in `GAUZY_ANALYSIS_PEER_KEY`. Supply secrets through your secret
   manager. On each side, pin `GAUZY_ANALYSIS_PEER_ORIGIN` to the other
   service's exact HTTPS origin without a trailing slash. Scope network access
   to this pair. Do not send session cookies, API keys, forwarded origins or
   user credentials on callbacks.
3. On both services, set `GAUZY_ANALYSIS_RULES` to a JSON array with one record
   per approved identity. The example is expired. Replace the sample IDs with
   the authorized tenant, organization, user and employee IDs. Use a short
   Unix-seconds expiry, explicitly select purposes, and increase the revision on
   any change. An image additionally requires `"images":true`, approval of the
   `image` purpose and a vision-capable deployment at the peer.
4. Configure the peer's deployment and dispatch method. Exclude both routes,
   authorization headers and bodies from proxy and application capture. Enable
   `GAUZY_ANALYSIS_ENABLED=true` on both services. To withdraw approval, disable
   the feature or remove the rule and restart the services. Rotate both keys on
   suspected exposure.

```json
[
  {
    "tenant": "tenant-id",
    "org": "organization-id",
    "actor": "user-id",
    "employee": "employee-id",
    "revision": 1,
    "expires": 1700000000,
    "purposes": ["proposal", "screening", "score"]
  }
]
```

### Employee requests

Send the Gauzy bearer token, matching tenant-id and organization-id headers
on every employee request, including submission, polling and handoff. Start at
`POST /api/integration/ai/analysis/jobs`. Only the employee's own active
organization membership can authorize the request. Confirm that the proposed
input is approved for the configured processing destination. Do not include
personal contact information or confidential material.

```json
{
  "employee": "employee-id",
  "purpose": "proposal",
  "confirm": true,
  "brief": "Design an accessible onboarding form."
}
```

| Purpose | Current role permission | Submitted data | Review output |
| --- | --- | --- | --- |
| `proposal` | `ORG_JOB_SEARCH` | `brief` | `draft` |
| `screening` | `ORG_JOB_SEARCH` | `brief`, `question` | `answer` |
| `score` | `ORG_JOB_MATCHING_VIEW` | `brief` | `score` (0–100), `reason` |
| `image` | `TIME_TRACKER` + image approval | `image` only | `description` |

Text requests require active job search, a nonempty stored profile of up to
200 characters and a nonempty brief of up to 2,400 characters. Only screening
requires a question. It must contain 1 to 500 characters. Blank fields, email
addresses, web links, bearer credentials, key headers, image data URLs and
control characters other than tabs and line breaks are rejected. Check the
stored profile as well as submitted fields if the API returns 404.

Images use canonical base64
PNG without a data URL prefix, at most 64,000 characters, 1,024 pixels per side,
8-bit RGB or RGBA, non-interlaced. Only IHDR, IDAT and IEND chunks are
accepted. Omit palettes (PLTE) and all ancillary chunks. The route has no
access to stored screenshots.

Access checks conservatively invalidate a two-minute grant on any edit to
an authorization row, including organization metadata. Submit again after
such an edit. On SQLite, wait until the second after a change before
submitting. A temporary lookup error hides a returned review until the next
successful check or expiry.

Submission returns `{job,state}`. Read
`GET /api/integration/ai/analysis/jobs/{job}` with the same user and
organization before the grant expires. Only a verified `returned` job has a
`result`. Render all returned strings as plain text for human review. Never use
an output to take employment, financial or desktop actions. Expired and
unauthorized jobs are unavailable. A failed worker may leave a pending status
until expiry.

The worker receives a signed grant containing a random job and sample reference,
a digest, the allowed field names and a purpose-specific prompt revision. Input
can be read once at `POST /api/integration/ai/analysis/read`. The peer returns a
typed result at `POST /api/integration/ai/analysis/return`. Each call needs an
Ed25519 `X-Analysis-Proof` bound to the action, job, grant digest, JSON body
digest and issuance time. Keep service clocks synchronized. Authorization
queries current tenant, organization, membership, employee, role and permission
records on submission, read, return and review. A detected transfer, removal,
permission change or profile change invalidates delivery.

### One-use review handoff

The employee can authorize a client to open the exact result already displayed
in their
private inbox. This additional control is off by default. It requires the
protected
self-review route, the same signed-in employee session and
`GAUZY_REVIEW_HANDOFF_ENABLED=true`.
The existing single-replica restriction also applies to the handoff.

1. Read the returned job. When enabled the response includes a `target` with the
   owner,
   resource, policy revision and a digest of the result bound to this job and
   access version.
2. After an explicit employee confirmation, send
   `{ "target": <unchanged target>, "confirm": true }`
   to `POST /api/integration/ai/analysis/jobs/{job}/review-approvals`. Only one
   approval
   is issued per job. It expires in at most 30 seconds and never outlives the
   job.
3. Pass the reply in memory to the trusted client. It redeems the ticket once at
   `POST /api/integration/ai/analysis/jobs/{job}/open-review` with the owner's
   bearer token.
   The server consumes it before waiting on a fresh permission check. The
   response identifies the view to open. Fetch the result through
   GET /api/integration/ai/analysis/jobs/{job} and verify its version again.
   The inbox lists only unclaimed review metadata.

Keep tickets and credentials out of URLs, logs, local storage and model prompts.
Loss, expiry, an uncertain response or a restart requires fresh review. A
handoff
cannot apply for a job, execute a desktop command or authorize a personnel
decision.

### Employee inbox

With both switches enabled, the authenticated employee can send
`{"employee":"employee-id"}`
to `POST /api/integration/ai/analysis/inbox`. The ID must match their current
employee record.
The server takes the tenant, organization and user from the active session. It
checks access
to each matching returned result again. The private, non-cacheable response
lists at most
three unclaimed reviews, newest first. Each entry contains only `purpose`,
`expiresAt` and
the exact `target`. It includes no uploaded samples, job brief, profile or
generated text.

A review disappears from this index when a handoff is issued. An empty index
does not
grant access. Use the existing authenticated read to preview the current version
and
the separate confirmation route to open it. An expired or revoked job cannot be
read.
No client can extend the lifetime by keeping the page open.
