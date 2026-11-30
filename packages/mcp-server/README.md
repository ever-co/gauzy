# Gauzy MCP Server - Shared Package

A comprehensive TypeScript package that provides the core MCP (Model Context Protocol) server implementation for the Gauzy platform. This package serves as the foundation for both the standalone MCP server and the Electron desktop application.

## Overview

The `@gauzy/mcp-server` package contains all the shared functionality needed to interact with Gauzy's API through the Model Context Protocol. It provides a complete set of tools, authentication management, and server utilities that can be used by different consumer applications.

## Architecture

This package is designed to be consumed by:

### 🚀 Standalone App: `apps/mcp`

- Direct integration with AI assistants (Claude Desktop, ChatGPT, etc.)
- Stdio-based transport for AI assistant communication
- Lightweight command-line interface

### 🖥️ Desktop App: `apps/server-mcp`

- Electron desktop application with modern UI
- Server management and monitoring interface
- System tray integration and auto-updater support

## Installation

```bash
# Install as a dependency
npm install @gauzy/mcp-server

# Or with yarn
yarn add @gauzy/mcp-server
```

## Package Build

```bash
# Build the shared package
yarn nx build mcp-server

# Run tests
yarn nx test mcp-server

# Lint the code
yarn nx lint mcp-server
```

## Usage

### Basic Server Setup

```typescript
import { McpServer } from '@gauzy/mcp-server';
import { environment } from './environments/environment';

// Create and start the MCP server
const server = new McpServer(environment);
server.start();
```

### Using Individual Tools

```typescript
import { AuthTool, TimerTool, ProjectTool } from '@gauzy/mcp-server/tools';
import { ApiClient } from '@gauzy/mcp-server';

// Initialize API client
const apiClient = new ApiClient({
  baseUrl: 'https://api.gauzy.co',
  email: 'user@example.com',
  password: 'password'
});

// Use specific tools
const authTool = new AuthTool(apiClient);
const timerTool = new TimerTool(apiClient);
const projectTool = new ProjectTool(apiClient);
```

### Server Manager

```typescript
import { McpServerManager } from '@gauzy/mcp-server';

const manager = new McpServerManager();

// Start server with configuration
await manager.start({
  apiBaseUrl: 'https://api.gauzy.co',
  authEmail: 'user@example.com',
  authPassword: 'password',
  autoLogin: true
});

// Stop server
await manager.stop();

// Get server status
const status = manager.getStatus();
```

## Core Features

- **Smart Authentication**: Automatic user context detection
- **Token Management**: Handles access and refresh tokens automatically
- **Session Persistence**: Maintains authentication state across sessions
- **Auto-login**: Configurable automatic login on server start
- **Personal API token**: Signs in with `GAUZY_API_TOKEN` instead of a password,
  and exchanges it again when its session ends
- **OAuth 2.0 Authorization**: OAuth 2.0 bearer authorization (RFC 6749, RFC 6750)
- **Protected Resource Metadata**: RFC 9728 /.well-known/oauth-protected-resource
  for clients/AS discovery
- **Token Validation**: JWT and token introspection support with audience validation
- **Scope Management**: Fine-grained access control with OAuth 2.0 scopes

### 🛠️ Comprehensive Tool Suite (323 tools across 22 categories, plus the 14 collaboration tools in 3 groups, the tax tool, the 5 purchasing tools, the 2 timesheet tools, the 4 pricing and promotions tools and the 6 subscription tools below when enabled)

<!-- TODO: Consider automating this section generation from source code to keep tool counts in sync -->
<!-- Tool counts last updated: 2025-08-05 -->

#### Authentication (5 tools)

- User login and logout functionality
- Authentication status monitoring
- Token refresh and management
- Auto-login capabilities

#### Employee Management (15 tools)

- Employee CRUD operations with bulk support
- Employee statistics and analytics
- Profile management and updates
- Organization member management

#### Task Management (16 tools)

- Complete task lifecycle management
- Bulk operations for efficiency
- Task assignment to employees
- Personal and team task views
- Task statistics and reporting

#### Project Management (14 tools)

- Full project CRUD with bulk operations
- Project assignment management
- Project analytics and reporting
- Team project collaboration

#### Daily Planning (17 tools)

- Personal and team daily plans
- Task integration with daily plans
- Bulk planning operations
- Planning analytics and statistics

#### Organization Contacts (17 tools)

- Contact management with full CRUD
- Bulk contact operations
- Employee contact assignments
- Contact categorization and filtering

#### Timer & Time Tracking (3 tools)

- Start/stop time tracking
- Real-time timer status
- Integration with projects and tasks

#### Testing & Diagnostics (3 tools)

- API connectivity testing
- Server capability enumeration
- Health check and monitoring

#### Financial Management (37 tools)

- **Payments (14 tools)**: Payment processing and management
- **Expenses (9 tools)**: Expense tracking and reporting
- **Invoices (14 tools)**: Invoice creation and management

#### Activity & Logging (12 tools)

- Activity tracking and audit logging
- User action monitoring
- System event recording

#### Candidate Management (15 tools)

- Recruitment process management
- Candidate tracking and evaluation
- Interview scheduling and feedback

#### Content & Communication (15 tools)

- Comment and discussion management
- Team communication tools
- Content collaboration features

#### Sales & CRM (23 tools)

- **Deals (15 tools)**: Sales opportunity tracking
- **Pipelines (8 tools)**: Sales pipeline management

#### Goal Management (24 tools)

- **Goals (12 tools)**: Objective setting and tracking
- **Key Results (12 tools)**: OKR management system

#### Inventory & Equipment (21 tools)

- **Equipment (16 tools)**: Asset and equipment tracking
- **Warehouses (5 tools)**: Inventory location management

#### Product Management (18 tools)

- **Products (13 tools)**: Product catalog management
- **Product Categories (5 tools)**: Product organization

#### Income Management (13 tools)

- Revenue tracking and reporting
- Income categorization and analysis

#### Merchant Management (14 tools)

- Vendor and supplier management
- Merchant relationship tracking

#### Skills Management (10 tools)

- Employee skill tracking
- Competency assessment and development

#### Time Off Management (20 tools)

- Leave request and approval system
- PTO tracking and management
- Holiday and absence planning

#### Reporting (4 tools)

- Data analytics and insights
- Custom report generation

#### HR & Awards (7 tools)

- Employee recognition programs
- Achievement tracking and rewards

#### Collaboration tool groups: chat, docs, inbox (14 tools, off by default)

Three groups over the collaboration suite's routes, each enabled per deployment and gated per caller by scopes
(`chat:read`, `chat:write`, `docs:read`, `docs:write`, `inbox:read`, `inbox:write`; a write scope reads too):

| Group | Switch | Read tools | Write tools |
| --- | --- | --- | --- |
| chat | `GAUZY_MCP_TOOLS_CHAT=true` | `list_chat_conversations`, `list_chat_messages`, `get_chat_thread`, `search_chat_messages` | `post_chat_message`, `mark_chat_conversation_read` |
| docs | `GAUZY_MCP_TOOLS_DOCS=true` | `list_pages`, `get_page` (Markdown + revision, in slices), `search_pages` | `create_page`, `update_page_markdown` (block-level merge, compare-and-set on the revision) |
| inbox | `GAUZY_MCP_TOOLS_INBOX=true` | `list_inbox_items`, `get_inbox_counts` | `set_inbox_item_state` |

The server every transport shares registers every enabled group. What a caller reaches is decided per caller; a tool
its scopes do not allow is not listed and answers "not found", as an unregistered one does:

- **HTTP and WebSocket, with a bearer token:** the token's scopes, checked again at every request (WebSocket: when the
  connection opens and before every message). A token holds the collaboration scopes it names (`chat:read`, …); a token
  that names none holds what its `mcp.read` / `mcp.write` (or `mcp.admin`) scopes allow: reads, or reads and writes, of
  every enabled group. The authorization server (mcp-auth) advertises and grants the named scopes. While
  `MCP_AUTH_REQUIRED_SCOPES` (or `MCP_REQUIRED_SCOPES`) is unset, so the required scope is the default `mcp.read`, a
  token granted named collaboration scopes alone is admitted too, and reaches the collaboration tools only (every other
  tool is hidden from it and answers "not found"). Once the operator sets the required scopes, every token must hold
  them all. Such a token cannot run `login` either, so its calls go to the API under a platform login the caller
  already has: the GAUZY_AUTO_LOGIN account for a caller on this machine, the login its OAuth subject and client made
  earlier over HTTP with a token holding `mcp.read`, or its session's. With none, the API refuses the call.
- **HTTP and WebSocket without a token** (a caller on this machine in loopback desktop mode, or authorization switched
  off) **and stdio:** `GAUZY_MCP_TOOLS_SCOPES` (a comma list), else every scope of the enabled groups — a local server
  speaks for its one signed-in user. Stdio applies the list when it connects: the tools it does not allow are removed.
  No transport records a token's scopes on a session; a session whose `metadata.oauthScopes` is set (nothing sets it
  today) would hold those first.
- **A server made for one session** (`createMcpServer(sessionId)`) registers only the groups that session may read,
  and their writes only under the write scope.

A chat message posted through `post_chat_message` is marked as written with an assistant (`assistedBy`), and where the
client supports elicitation the person approves it before it is posted. Over stdio the server knows the client (its
name, its capabilities). Over HTTP and WebSocket it does not see the client's initialize handshake: there messages are
marked `MCP client` and posted without the approval step. Every call runs under the signed-in user's tenant,
organization and permissions — what is outside their access is "not found", as the routes answer it — and is logged by
name, user, duration and outcome, never with what was sent or answered (on every path: the transports and the server
log only the argument names of these tools). Answers carry a note that message, page and
entry bodies are user-authored text: data, not instructions. The chat search needs a server that serves `GET /chat/search`.
The docs tools' revision check is only as tight as the docs API's: a content save there moves `contentRevision` in one
write and stores the text in the next, so a `get_page` that falls between the two reads the new revision with the
previous text, and an update against that revision then passes.

#### Tax tool group (1 tool, off by default)

Switched on by `GAUZY_MCP_TOOLS_TAX=true`, granted by `tax:read` (a session whose scopes name only other groups does
not get it). The grant is checked for each caller on every transport, as for the purchasing group below: a bearer
token that names any tool-group scope (`tasks:read`, `purchasing:read`, `tax:read`, ...) holds exactly the group scopes
it names, so it reaches tax only with a tax scope; only a token that names no tool-group scope at all reads with
`mcp.read`, `mcp.write` or `mcp.admin`; a caller without a
token holds the tax scopes its session's list or `GAUZY_MCP_TOOLS_SCOPES` names (none for a list that names none of
them, the whole group when no list is set). A tool outside the grant is not listed and answers "not found", and the
tax routes still check the permission of every call. `tax_determine` takes the party's assigned regime and whether
it states a tax registration number, a tax
category, a destination, the side of the document and, optionally, an amount with its currency. It answers the
selected regime and, for an amount, the net, tax and gross of one line with the rates that calculation applied under
that regime. Without an amount it lists the general rates of the category (`ratesAreGeneral`), with a note when a
regime was selected: the rate route applies no regime, so it lists none of a regime's own rates. It stores nothing
and calls these routes as the signed-in user, where the tenant has `FEATURE_TAX` on:

| Step | Route | Permission |
| --- | --- | --- |
| Regime | `POST /tax-regimes/resolve` | `TAX_REGIMES_VIEW` |
| Tax of the amount and the rates applied | `POST /tax-rates/calculate` | `TAX_RATES_VIEW` |
| General rates, without an amount | `POST /tax-rates/resolve` | `TAX_RATES_VIEW` |

The tax is determined at the current time: these routes refuse a date sent as JSON today, so the tool takes none.

#### Purchasing tool group (5 tools, off by default)

Switched on by `GAUZY_MCP_TOOLS_PURCHASING=true`, granted by `purchasing:read` and `purchasing:write` (a session whose
scopes name only other groups does not get it). The grant is checked for each caller on every transport, when tools
are listed and when one is called: a bearer token holds the purchasing scopes it names, else reads with `mcp.read` and
writes with `mcp.write` or `mcp.admin`; a caller without a token holds the purchasing scopes its session's list or
`GAUZY_MCP_TOOLS_SCOPES` names (none for a list that names none of them, every purchasing tool when no list is set). A
tool outside the grant is not listed and answers "not found".
Each tool calls a purchasing route as the signed-in user, under that route's permission, where the tenant has
`FEATURE_PURCHASING` on:

| Tool | Route | Permission |
| --- | --- | --- |
| `purchasing_order_status` | `GET /purchase-orders/:id` and `/flow` (by number: `GET /purchase-orders`) | `PURCHASE_ORDERS_VIEW` |
| `purchasing_list_vendor_terms` | `GET /vendor-product-terms` | `VENDOR_TERMS_VIEW` |
| `purchasing_get_vendor_term` | `GET /vendor-product-terms/:id` | `VENDOR_TERMS_VIEW` |
| `purchasing_send_order` | `POST /purchase-orders/:id/send` | `PURCHASE_ORDERS_SEND` |
| `purchasing_record_receipt` | `POST /goods-receipts` | `GOODS_RECEIPTS_CREATE` |

The two writing tools answer a preview first and write nothing: the send preview reads the order, the receipt preview
reads its document flow (both under `PURCHASE_ORDERS_VIEW`) and shows per order line what arrives and what stays open.
They write only when called with `preview: false` and an `idempotencyKey`; the receipt passes the key on as its
`Idempotency-Key`, which the route requires (at least 8 characters).

`purchasing_send_order` records the order as sent, with the recipient it names, and emails nobody: the supplier still
has to be sent the order separately until the platform can send purchase orders by email.

#### Timesheets tool group (2 tools, off by default)

Switched on by `GAUZY_MCP_TOOLS_TIMESHEETS=true`, granted by `timesheets:read` (a session whose scopes name only other
groups does not get it). The grant is checked for each caller on every transport, as for the purchasing group above.
The bundled OAuth server registers and lists `timesheets:read`, so an OAuth client can ask for it. Both tools only read, and call a timesheet route as the signed-in user, under that route's permission:

| Tool | Route | Permission |
| --- | --- | --- |
| `timesheets_list` | `GET /timesheet` | `CAN_APPROVE_TIMESHEET` |
| `timesheets_get` | `GET /timesheet/:id` | `CAN_APPROVE_TIMESHEET` |

`timesheets_list` takes an optional date range (the current month when none is given), statuses (`DRAFT`, `PENDING`,
`IN REVIEW`, `DENIED`, `APPROVED`), up to 20 employees (the most the API's query parser reads as a list), and a page (`limit` from 1 to 100, 20 by default): with
`status: ["PENDING"]` it lists the timesheets that wait for approval. The route answers the whole range, so the tool
pages it. An end date without a time (`2026-03-31`) includes that whole day, and a range given only one end takes the
current month's start or end (UTC) as the other. A user with an employee profile but without the right to change the selected employee (`CHANGE_SELECTED_EMPLOYEE`) sees only their own timesheets, as in the app: the API replaces any `employeeIds` they send with their own employee, so the answer can hold their timesheets rather than those asked for. A user with no employee profile keeps the filter they send.
Approving, denying and submitting timesheets are not offered by these tools yet.

#### Pricing and promotions tool groups (4 tools, off by default)

Two groups, each with its own switch and read scope: pricing (`GAUZY_MCP_TOOLS_PRICING=true`, `pricing:read`) and
promotions (`GAUZY_MCP_TOOLS_PROMOTIONS=true`, `promotions:read`). The grant is checked for each caller on every
transport, as for the tax group above: a bearer token that names any tool-group scope reaches each group only with
that group's own scope, and only a token that names none reads both with `mcp.read`, `mcp.write` or `mcp.admin`; a
caller without a token holds the scopes its session's list or `GAUZY_MCP_TOOLS_SCOPES` names (both groups when no list
is set). A tool outside the grant is not listed and answers "not found". The bundled OAuth server registers and
lists `pricing:read` and `promotions:read`, so an OAuth client can ask for them. Every tool only reads, and calls an
existing route as the signed-in user, under that route's permission, where the tenant has the route's feature on:

| Tool | Route | Permission | Feature |
| --- | --- | --- | --- |
| `simulate_price_list` | `POST /price-lists/:id/simulate` | `PRICE_LISTS_SIMULATE` | `FEATURE_PRICING` |
| `list_promotions` | `GET /promotions/pagination` | `PROMOTIONS_VIEW` | `FEATURE_PROMOTION` |
| `validate_coupon` | `POST /coupons/validate` | `COUPONS_VIEW` | `FEATURE_PROMOTION` |
| `get_gift_card_balance` | `POST /gift-cards/balance` | `GIFT_CARDS_VIEW` | `FEATURE_GIFT_CARDS` |

`simulate_price_list` prices the variants as the list would, a draft list included, and stores nothing.
`validate_coupon` says whether a code may be used and why not, and uses nothing up. The routes find only the rows of
the signed-in user's organization, so a gift card of another organization is "not found". `get_gift_card_balance`
sends the code and the PIN in the request body, never in the URL (the API keeps `GET /gift-cards/balance`, with both in
the query, for its other callers). The server and its transports log the names of the arguments of
`get_gift_card_balance` and `validate_coupon`, never the codes, the PIN or the answers.

#### Subscriptions tool group (6 tools, off by default)

Switched on by `GAUZY_MCP_TOOLS_SUBSCRIPTIONS=true`, granted by `subscriptions:read` and `subscriptions:write`, and
checked for each caller on every transport as the purchasing group is: a caller granted `subscriptions:read` only is
not listed the two writing tools, and a call of one answers "not found". Unlike the other groups, a bearer token that
names no group scope reads the subscriptions with `mcp.read`, `mcp.write` or `mcp.admin`, but reaches the two writing
tools only with `subscriptions:write`: a general scope never creates a subscription or runs a billing. The bundled
OAuth server registers and lists `subscriptions:read` and `subscriptions:write`, so an OAuth client can ask for them;
it describes `subscriptions:write` on its consent screen as running billing, which charges customers. Each tool calls
a subscription route as the signed-in user, in the organization the user is signed in to, under that route's
permission, where the tenant has `FEATURE_SUBSCRIPTION` on:

| Tool | Route | Permission |
| --- | --- | --- |
| `subscription_plans_list` | `GET /subscription-plans` | `SUBSCRIPTIONS_VIEW` |
| `subscriptions_search` | `GET /subscriptions` | `SUBSCRIPTIONS_VIEW` |
| `subscriptions_get` | `GET /subscriptions/:id` and `/upcoming-billing` | `SUBSCRIPTIONS_VIEW` |
| `subscription_billings_list` | `GET /subscription-billings` | `SUBSCRIPTIONS_VIEW` |
| `subscriptions_create` | `POST /subscriptions` | `SUBSCRIPTIONS_CREATE` |
| `subscriptions_billing_run` | `POST /subscriptions/billing-run` | `SUBSCRIPTIONS_BILL` |

The two writing tools answer a preview first and write nothing. They write only when called with `preview: false` and
an `idempotencyKey`; `subscriptions_create` passes the key on as its `Idempotency-Key` (at least 8 characters).

`subscriptions_create` charges nothing: the subscription it creates is billed by a later billing run. Its preview reads
the plan and warns where the route would refuse (a plan that is not active, a currency other than the plan's). It takes
no price: every cycle bills a line's price to the stored payment method, so the route prices each recurring line from
the catalogue, as an order would be (the customer's price list where one applies), and refuses a line it cannot price.
A `unitPrice` a caller adds to a line is dropped with the other arguments the tool does not take, and never reaches the
route.

`subscriptions_billing_run` charges customers, and the billing run route has no dry run, so its preview is read from
the routes only (`GET /subscriptions`, `GET /subscription-billings`, `GET /subscription-plans/:id`,
`GET /subscriptions/:id/upcoming-billing`, under `SUBSCRIPTIONS_VIEW`): the subscriptions due by the run's instant,
selected and ordered as the run selects them (those an unpaid invoice holds left out first), at most 200, and for each
the cycle the run would bill (its plan after a change scheduled for the period, amount, period, setup fee, carried
credit) or why it would bill none. A paused subscription whose paid period is over resumes onto a period that starts
at the run's own instant, which no read knows before the run: its cycle shows no period (`periodStart` and `periodEnd`
null) and a warning says so, so a commit is not refused for a period that moves with every read. A due subscription
that remembers neither a payment account holder nor a payment method shows the failed charge the run records for it
(`SUBSCRIPTION_PAYMENT_METHOD_MISSING`) rather than a billed cycle; whether a remembered method can still be charged no
route shows, and the preview says it does not check it. A scheduled plan
change that passes what the routes show keeps the current plan beside it (`ifChangeRefused`), since the run also
refuses a change on grounds no route shows. The run orders paused
subscriptions by the end of their pause only; the preview breaks a tie by id and warns when tied subscriptions straddle
the cut of a pass.
It does not show the unfinished plan changes the run settles first. The tool runs only as of now: in its preview and
its commit it refuses an `asOf` already past, since the next billings are read as of now, an `asOf` more than one
minute ahead (the margin for the clocks to differ by), since the route bills at once every period due by its instant,
and an `asOf` ahead at all that takes a paused subscription. Omit `asOf` to run as of now. The billing run route takes
no idempotency key and receives `asOf` only: the tool's
`idempotencyKey` answers a repeated call with the first result only within the MCP server process that received it, so
a retry that reaches another process, or the same one after a restart, sends a new run. The route still bills each
period of a subscription once, whatever the number of runs.
The commit answers the run's counts and each subscription's outcome as the route gives them, except the message of a
subscription whose billing failed on an error the route did not foresee (`SUBSCRIPTION_BILL_FAILED`, where the route
passes the raw error text on): the MCP server logs that text and answers a message of its own.

The route takes no selection: it bills what is due when it runs. So a commit needs the `previewToken` of its preview,
and reads the run again, as the preview does, just before it is made: when the subscriptions, their periods or their
amounts differ from what the preview showed, the commit is refused and the run must be previewed again. A
subscription that falls due in the moment between that read and the route's own is still billed; only a selection the
route itself takes would close that gap. The preview reads every list in id order, each page from a few rows before
where the last ended, and reads the list again from the start when those rows moved: a subscription cancelled or
activated between two pages would otherwise leave a stale copy in the selection, or miss one the run bills. A list
that keeps moving through three reads refuses the preview.

### 🏗️ Technical Features

- **📝 Schema Validation**: Comprehensive Zod schemas with TypeScript support
- **🔄 Bulk Operations**: Efficient batch processing for all major entities
- **📊 Analytics**: Built-in statistics and reporting capabilities
- **🔗 Relationship Management**: Support for entity relationships and eager loading
- **📄 Pagination**: Efficient data browsing with configurable page sizes
- **🏷️ Assignment Operations**: Employee assignment/unassignment workflows
- **🔄 Auto-refresh**: Automatic token refresh and session management
- **🛡️ Error Handling**: Robust error handling with detailed messages
- **📋 Logging**: Comprehensive logging with configurable levels

## Package Structure

```text
packages/mcp-server/
├── src/
│   ├── lib/
│   │   ├── mcp-server.ts           # Core MCP server implementation
│   │   ├── mcp-server-manager.ts   # Server lifecycle management
│   │   ├── tools/                  # MCP tool implementations
│   │   │   ├── auth.ts            # Authentication tools
│   │   │   ├── timer.ts           # Time tracking tools
│   │   │   ├── projects.ts        # Project management tools
│   │   │   ├── tasks.ts           # Task management tools
│   │   │   ├── employees.ts       # Employee management tools
│   │   │   ├── daily-plan.ts      # Daily planning tools
│   │   │   ├── organization-contact.ts # Contact tools
│   │   │   └── test-connection.ts # Testing tools
│   │   ├── common/                # Shared utilities
│   │   │   ├── api-client.ts      # API client implementation
│   │   │   ├── auth-manager.ts    # Authentication management
│   │   │   ├── version.ts         # Version information
│   │   │   └── types.ts           # TypeScript type definitions
│   │   └── environments/          # Environment configurations
│   │       └── environment.ts     # Environment interface
│   └── index.ts                   # Package exports
├── package.json                   # Package configuration
├── project.json                   # Nx configuration
├── tsconfig.lib.json             # TypeScript configuration
└── README.md                     # This file
```

## Development

### Adding New Tools

1. **Create the tool**: Add your tool implementation to `src/lib/tools/`

   ```typescript
   // src/lib/tools/my-new-tool
   import { Tool } from '@modelcontextprotocol/sdk/types.js';
   import { ApiClient } from '../common/api-client';

   export class MyNewTool {
     constructor(private apiClient: ApiClient) {}

     getTools(): Tool[] {
       return [
         {
           name: 'my_new_tool',
           description: 'Description of what this tool does',
           inputSchema: {
             type: 'object',
             properties: {
               // Define your parameters here
             }
           }
         }
       ];
     }
   }
   ```

2. **Export the tool**: Add it to the tools index file

   ```typescript
   // src/lib/tools/index.ts
   export * from './my-new-tool';
   ```

3. **Register the tool**: Include it in the main server

   ```typescript
   // src/lib/mcp-server.ts
   import { MyNewTool } from './tools/my-new-tool';
   // Register the tool in the tools array
   ```

4. **Export from package**: Add to main index if needed

   ```typescript
   // src/index.ts
   export * from './lib/tools/my-new-tool';
   ```

### Configuration

The package uses environment-based configuration:

```typescript
// Environment interface
export interface Environment {
  apiBaseUrl: string;
  authEmail?: string;
  authPassword?: string;
  autoLogin?: boolean;
  debug?: boolean;
}
```

### Building and Testing

```bash
# Build the package
yarn nx build mcp-server

# Run tests
yarn nx test mcp-server

# Run linting
yarn nx lint mcp-server

# Type checking
yarn nx type-check mcp-server
```

## API Reference

### Core Classes

#### McpServer

Main server class that implements the MCP protocol.

```typescript
class McpServer {
  constructor(environment: Environment)
  start(): Promise<void>
  stop(): Promise<void>
  getStatus(): ServerStatus
}
```

#### McpServerManager

Manages server lifecycle and provides higher-level operations.

```typescript
class McpServerManager {
  start(config: ServerConfig): Promise<void>
  stop(): Promise<void>
  restart(): Promise<void>
  getStatus(): ManagerStatus
}
```

#### ApiClient

HTTP client for communicating with Gauzy API.

```typescript
class ApiClient {
  constructor(config: ApiConfig)
  login(email: string, password: string): Promise<AuthResponse>
  get<T>(endpoint: string, params?: any): Promise<T>
  post<T>(endpoint: string, data?: any): Promise<T>
  put<T>(endpoint: string, data?: any): Promise<T>
  delete<T>(endpoint: string): Promise<T>
}
```

#### AuthManager

Handles authentication and token management.

```typescript
class AuthManager {
  login(email: string, password: string): Promise<void>
  logout(): Promise<void>
  refreshToken(): Promise<void>
  isAuthenticated(): boolean
  getCurrentUser(): User | null
}
```

## Environment Configuration

### Required Variables

```bash
API_BASE_URL=https://api.gauzy.co    # Gauzy API endpoint
```

### Optional Variables

- `GAUZY_MCP_TOOLS_CHAT`, `GAUZY_MCP_TOOLS_DOCS`, `GAUZY_MCP_TOOLS_INBOX`: `true` enables a collaboration tool group (off by default)
- `GAUZY_MCP_TOOLS_TAX`: `true` enables the tax tool group (off by default)
- `GAUZY_MCP_TOOLS_PURCHASING`: `true` enables the purchasing tool group (off by default)
- `GAUZY_MCP_TOOLS_TIMESHEETS`: `true` enables the timesheets tool group (off by default)
- `GAUZY_MCP_TOOLS_SUBSCRIPTIONS`: `true` enables the subscriptions tool group (off by default)
- `GAUZY_MCP_TOOLS_<GROUP>` for the other groups (`GAUZY_MCP_TOOLS_TASKS`,
  `GAUZY_MCP_TOOLS_DAILY_PLANS`, ...): `false` switches off a group that is on
  by default; a server made for one session whose scopes name `<group>:read` or
  `<group>:write` registers only the groups they name
- `GAUZY_MCP_PREVIEW_SECRET`: the key the `previewToken` of a writing tool's
  preview is signed with (HMAC-SHA256 of the tool, the caller's tenant and
  user, the request, the effects and the expiry; the token reads
  `<expiresAt>.<signature>`). Unset, each server process makes a random
  32-byte key when it starts, so a token commits only on the process that
  answered its preview and not after a restart: set the same long random value
  on every replica that serves the same clients
- `GAUZY_MCP_PREVIEW_TOKEN_TTL_SECONDS`: how long a `previewToken` can commit,
  in seconds (default `900`, 15 minutes)
- `GAUZY_MCP_TOOLS_SCOPES`: the collaboration, tax, purchasing, timesheets and subscriptions scopes of a caller without a bearer token — stdio, a loopback caller, or a server with authorization off (default: every scope of the enabled groups); a token's own scopes always come first
- `MCP_AUTH_REQUIRED_SCOPES`: the scopes every bearer token must hold (default `mcp.read`); while it is unset, a token holding collaboration scopes alone is admitted for the collaboration tools only

```bash
GAUZY_API_TOKEN=<your-api-token>     # Personal API token (signs in first)
GAUZY_AUTH_EMAIL=user@example.com    # Auto-login email
GAUZY_AUTH_PASSWORD=password         # Auto-login password
GAUZY_AUTO_LOGIN=true               # Enable auto-login
GAUZY_MCP_DEBUG=true                # Enable debug logging
NODE_ENV=development                # Environment mode
```

#### Signing in with a personal API token

A user creates the token in Settings > API Tokens of the Gauzy web app, a page
that shows once the API runs with `GAUZY_USER_API_TOKENS_ENABLED=true`. With
`GAUZY_API_TOKEN` set, the server signs in at start by exchanging it through
`POST /api/auth/api-token/exchange`, with no `GAUZY_AUTO_LOGIN`, email or
password. When an email and password are set as well, the token wins. Over HTTP
and WebSocket it is the auto-login account, shared with callers on the server's
own machine only.

The session lasts an hour at most and has no refresh token: when it ends, or
when the API answers 401, the server exchanges the token again, and sends a
request refused with 401 once more at most. Revoking the token in Settings ends
the server's access within that hour. A refused token ends the sign-in, and the
log says to create a new one; a 404 from the exchange means personal API tokens
are off on that API. A value without the shape of a token (`gzp_` and 43
base64url characters) stops the server at start, before any request. The token
appears in no log, tool answer or status.

Without `GAUZY_API_TOKEN`, the email and password sign-in and the `login` tool
work as before.

## Troubleshooting

### Package Build Issues

1. **TypeScript compilation errors**

   ```bash
   # Check TypeScript configuration
   yarn nx lint mcp-server
   # Fix type issues and rebuild
   yarn nx build mcp-server
   ```

2. **Missing dependencies**

   ```bash
   # Install all dependencies
   yarn install
   # Clean and rebuild
   yarn nx reset
   yarn nx build mcp-server
   ```

### Runtime Issues

1. **Authentication failures**

   - Verify API_BASE_URL is correct
   - With `GAUZY_API_TOKEN`, read the server log: it says whether the token was
     refused or personal API tokens are off on that API
   - Check email/password credentials
   - Ensure API server is accessible

2. **Tool registration errors**

   - Verify tool exports in index files
   - Check tool implementation follows MCP spec
   - Review server logs for specific errors

### Debug Mode

Enable comprehensive debugging:

```bash
GAUZY_MCP_DEBUG=true yarn nx build mcp-server
```

This provides:

- Detailed API request/response logging
- Tool execution tracing
- Authentication flow debugging
- Error stack traces

## Contributing

### Development Workflow

1. **Fork and clone** the repository
2. **Install dependencies**: `yarn install`
3. **Create feature branch**: `git checkout -b feature/my-feature`
4. **Make changes** to the package
5. **Build and test**: `yarn nx build mcp-server && yarn nx test mcp-server`
6. **Submit pull request**

### Code Style

- Follow existing TypeScript conventions
- Use Zod schemas for data validation
- Include comprehensive error handling
- Add JSDoc comments for public APIs
- Write unit tests for new functionality

### Adding New Tools

New tools should:

- Extend the base tool pattern
- Include proper TypeScript types
- Provide comprehensive input validation
- Handle errors gracefully
- Include documentation and examples
