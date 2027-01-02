# @gauzy/plugin-ever-connect-ui

**Integrations > Ever Platform** (`/pages/integrations/ever-connect`), the web part of [`@gauzy/plugin-ever-connect`](../ever-connect/README.md).

The page asks the API first. Where the API's Ever Platform module is not loaded (the default: `EVER_CONNECT_ENABLED` unset), it only says so and makes no other request.

| Tab                 | Who                                                                                          | What                                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection          | the operator of the installation ("Operated by Ever Cloud" with `EVER_INSTALL_SOURCE=cloud`, where only the super admins listed in `EVER_CONNECT_CLOUD_OPERATOR_USER_IDS` get the rest of the tab) | what connecting sends, the connect code, the state of the connection (**Check again** while it waits for approval, **Replace key**, the last heartbeat), the installation's address (typed by the operator, reported only once **Installation address** is enabled in app.ever.co and accepted; **Withdraw**), the installation's linked organizations, the approvals requested for installation-wide integrations (Accept / Decline, with what would start moving), the instance policy, Disconnect |
| Organization link   | administrators of the organization                                                           | link it with a link code from app.ever.co, or remove the link                                                                                                                                                                          |
| Integrations & data | everyone with `INTEGRATION_VIEW`                                                             | each integration, its state, **Show scope** (what leaves the installation, why, how often, what Ever Platform keeps), **Enable in app.ever.co…** (opens the consent screen; the page reads the result when you come back), **Disable** |
| Entitlements        | everyone with `INTEGRATION_VIEW`                                                             | the verified entitlement documents of the organization and of the installation, Refresh                                                                                                                                                |
| Audit               | everyone with `INTEGRATION_VIEW`                                                             | what happened to the connection, the links and the integrations                                                                                                                                                                        |

Nothing is enabled from this page: an owner or administrator of the linked Ever organization consents in app.ever.co.

**Settings > Ever Platform** (a link to this page) is added to the menu only once the API's menu probe (`GET /api/ever-connect/probe`) answers: where the Ever Platform module is loaded, for the operator of the installation's connection (on Ever's cloud, a listed operator). Everyone else, and every installation where the module is not loaded (the default), sees the menu exactly as before; the probe is asked once per signed-in user.

## Check on Ever Platform

On a contact (**Contacts > a contact**, in the header), for everyone with `INTEGRATION_VIEW`, shown only while **Check contacts on Ever Platform** is enabled for the organization in app.ever.co and its entitlement includes the feature. Otherwise nothing is rendered; where the API's Ever Platform module is not loaded, its 404 hides the button too.

- **Check on Ever Platform** opens a check of the contact: its e-mail (from the contact), a VAT number and a registration number (typed; the contact's fiscal information is offered as a suggestion to edit) and the country they belong to. The result shows, for each identifier, the `ever.co/<handle>` of an organization that chose to be discoverable and what it offers, "No discoverable organization found", or why it cannot be checked. Nothing is written back to the contact.
- The browser sends the values to this installation's API only (`POST /api/ever-connect/lookup`); the API hashes them and sends Ever Platform the hashes. The web app never calls Ever Platform.
- **Check a contact automatically when it is opened**, on the integration's row of **Integrations & data** (`INTEGRATION_EDIT`), is off by default. When on, opening a contact checks its e-mail once; when off, nothing is checked until the button is clicked.

The button is contributed to the contact page through the extension slot `contact-view-actions` of `@gauzy/plugin-ui`, so the contact page itself does not depend on this plugin.

## Licence and members suggestions (self-hosted installations)

A self-hosted installation works in full with no account, no licence and no connection. This plugin only **suggests** connecting to Ever Platform and buying members, to the people who run the installation. Nothing in the web app is disabled, hidden or limited by any of it.

**Who sees them**: the owners and administrators of the workspace (roles `SUPER_ADMIN` and `ADMIN`). Never a regular member: for anyone else the summary is not asked for and nothing is rendered.

**Where they are never shown**: on an installation Ever operates. The web app decides that before it asks anything: the page, `API_BASE_URL` or `CLIENT_BASE_URL` is on one of Ever's domains (`gauzy.co`, `ever.team`, `ever.works`, `ever.co`), or the installation sells subscriptions itself (billing is on). The API decides the same on its side (`state: "cloud"`), so there are two locks on the same door.

What they read is one request to this installation's own API, once per signed-in owner or administrator: `GET /api/ever-connect/licence-summary` (see [`@gauzy/plugin-ever-connect`](../ever-connect/README.md#licence-and-members-suggestions-self-hosted-installations)). It is answered also where the Ever Platform module is not loaded. Any other answer than a self-hosted summary (an older API, 403, 404, a failure) means nothing is shown. The web app never calls Ever Platform; a button is a plain link, opened in a new tab, and a link from the answer is used only if it is an `https` address on one of Ever's domains.

### Licence section

At the top of **Integrations > Ever Platform**, also where the page says the connection is not switched on:

- **Ever Platform**: Connected, or Not connected.
- **Membership**: the certificate ids and the plan of the installation's entitlement document; "None (free and open source)" when it is connected without a membership. While it is not connected, the line says that a membership you bought shows once it is connected.
- **Members**: "27 of 25 members" when the licence covers a number, "27 members" otherwise (no licence, an unlimited plan, an expired document), with the active employees and active agents counted.

| State                               | Buttons                                                    |
| ----------------------------------- | ---------------------------------------------------------- |
| not connected                       | **Connect to Ever Platform** (app.ever.co), **See memberships** |
| connected, no licence               | **See memberships** (the product's pricing page)              |
| a licence that covers the members   | **Add members** (app.ever.co), outlined                    |
| more members than the licence covers | **Add members**, filled                                    |

### The notice

One thin strip above the page of the signed-in layout (extension slot `layout-notices`), in the layout's neutral colours, with one button and **Dismiss**:

- more members than the licence covers: "You have 27 members. Your membership covers 25. Add 2 members: $5 per member per month." with **Add members**;
- more than 25 members and no licence: "You have 31 members. Free and open source. Running it for your business? Membership of Ever Platform covers 25 members, and $5 per additional member per month." with **See memberships**;
- at or under the number: nothing.

**Dismiss** hides it for at least 30 days, and after that it comes back only if the gap (members above what is covered) is larger than it was when it was dismissed. That is remembered per person and per kind of notice in this browser's `localStorage` (`ever-connect.members-notice.<user id>`), nowhere else. In a browser that keeps nothing, it is hidden for the page.

### The optional "Connect to Ever Platform" card

On the first-run page (`/onboarding/tenant`, extension slot `onboarding-tenant`), above the form, for the person who sets the installation up: what connecting brings (work with other organizations, a public profile and handle, free credits, sign in with Ever ID, licences and members in one place) and two buttons of the same weight, **Connect** (opens app.ever.co in a new tab) and **Not now** (removes the card). Either answer is remembered in this browser (`ever-connect.connect-card`), so the card is shown once. The form never waits for it, and there is no licence-key or code field.

The desktop setup wizard shows a card with the same benefits in its last step, only where it installs a server of the person's own (never in the Timer and Agent apps, nor for a custom or live server). It is a copy in `packages/desktop-ui-lib/src/lib/setup` (`connect-card.ts`, strings under `TIMER_TRACKER.SETUP.CONNECT_CARD`), because the desktop library does not import this plugin. Being core code, it names no address and opens nothing: its buttons are **Connect after setup** (one line says to connect under Integrations > Ever Platform, and the card above is offered once the app runs) and **Not now** (which also answers the card above, where the two share storage).

Every address the three pieces lead to is opened from a button (`openEverPage`, a new tab). None is rendered as a link: the browser leg of `tools/egress-audit` fails when a page of the installation renders a link to an Ever host.

### Pieces

`src/lib/licence/`: `licence.logic.ts` (the rules, plain functions), `licence.service.ts` (the one request, made again after an action on the Ever Platform page changed the connection), `licence-section.component.ts`, `members-notice.component.ts`, `connect-card.component.ts`. The notice and the card are contributed through extension slots of `@gauzy/plugin-ui`, so the layout and the onboarding page do not depend on this plugin.

Translations are the plugin's own (`src/i18n/en.json`, namespace `EVER_CONNECT`); it ships English, and every other language falls back to it.
