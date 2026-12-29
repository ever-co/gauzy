/**
 * The grant of the groups added since the groups of today: a bearer token holds the group scopes it names, else what
 * its general scopes allow; a caller without a token holds exactly the scopes its session's or the deployment's list
 * names of the group, and the whole group when no list is configured. A tool of such a
 * group is reached only as the grant allows, a writing one only under its group's write scope; every other tool is
 * reached as before.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { sessionManager } from '../session/session-manager';
import { registerAdminConsoleTools } from './admin-console';
import { registerHubstaffSyncTools } from './hubstaff-sync';
import { registerPricingTools } from './pricing';
import { registerPromotionTools } from './promotions';
import { registerPurchasingTools } from './purchasing';
import { registerStockTools } from './stock';
import { registerSubscriptionTools } from './subscriptions';
import { registerTaxTools } from './tax';
import { EXISTING_TOOL_GROUPS, OPT_IN_TOOL_GROUPS, toolGroupAccess } from './tool-groups';
import {
	filterGrantedTools,
	grantsTool,
	refuseToolNotGranted,
	requestToolGroupGrant,
	sessionToolGroupGrant,
	tokenToolGroupGrant
} from './tool-group-grants';

const optInGroup = (key: string) => OPT_IN_TOOL_GROUPS.find((group) => group.key === key);
const PURCHASING = optInGroup('purchasing');
const TAX = optInGroup('tax');
const PRICING = optInGroup('pricing');
const PROMOTIONS = optInGroup('promotions');
const STOCK = optInGroup('stock');
const NOTHING = { read: false, write: false };
const READS = { read: true, write: false };
const EVERYTHING = { read: true, write: true };

describe('the grant of the groups added since', () => {
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of the purchasing tools, which says their group and whether each writes.
		registerPurchasingTools(
			new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } })
		);
	});

	beforeEach(() => {
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('gives a bearer token the purchasing scopes it names, though it also holds mcp.write', () => {
		expect(tokenToolGroupGrant(['mcp.write', 'purchasing:read'])(PURCHASING)).toEqual(READS);
		expect(tokenToolGroupGrant(['purchasing:write'])(PURCHASING)).toEqual(EVERYTHING);
		expect(tokenToolGroupGrant(['mcp.write', 'tasks:write'])(PURCHASING)).toEqual(NOTHING);
	});

	it('gives a bearer token that names no group scope what its general scopes allow', () => {
		expect(tokenToolGroupGrant(['mcp.read'])(PURCHASING)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read', 'mcp.write'])(PURCHASING)).toEqual(EVERYTHING);
		expect(tokenToolGroupGrant(['mcp.admin'])(PURCHASING)).toEqual(EVERYTHING);
		expect(tokenToolGroupGrant(['chat:write'])(PURCHASING)).toEqual(NOTHING);
		expect(tokenToolGroupGrant([])(PURCHASING)).toEqual(NOTHING);
	});

	it("gives a caller without a token exactly what the deployment's list names, every group without a list", () => {
		const grantUnder = (scopes?: string) => {
			if (scopes !== undefined) {
				process.env['GAUZY_MCP_TOOLS_SCOPES'] = scopes;
			}
			return sessionToolGroupGrant()(PURCHASING);
		};

		expect(grantUnder()).toEqual(EVERYTHING);
		expect(grantUnder('chat:read')).toEqual(NOTHING);
		expect(grantUnder('purchasing:read')).toEqual(READS);
		expect(grantUnder('tasks:read')).toEqual(NOTHING);
	});

	it("gives a session the purchasing scopes its recorded list names, before the deployment's", () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'purchasing:write';
		const recorded = jest.spyOn(sessionManager, 'getSession');

		recorded.mockReturnValue({ metadata: { oauthScopes: ['chat:read'] } } as never);
		const chatOnly = sessionToolGroupGrant('session-marie')(PURCHASING);
		recorded.mockReturnValue({ metadata: { oauthScopes: ['purchasing:read'] } } as never);
		const reads = sessionToolGroupGrant('session-marie')(PURCHASING);
		recorded.mockReturnValue(undefined as never);
		const deployment = sessionToolGroupGrant('session-marie')(PURCHASING);
		recorded.mockRestore();

		expect(chatOnly).toEqual(NOTHING);
		expect(reads).toEqual(READS);
		expect(deployment).toEqual(EVERYTHING);
	});

	it('leaves the access of the groups of today to every scope list as before', () => {
		const tasks = EXISTING_TOOL_GROUPS.find((group) => group.key === 'tasks');
		const lists = [undefined, new Set(['chat:read']), new Set(['purchasing:read']), new Set(['tasks:read'])];

		expect(lists.map((scopes) => toolGroupAccess(tasks, scopes, EXISTING_TOOL_GROUPS))).toEqual([
			EVERYTHING,
			EVERYTHING,
			EVERYTHING,
			READS
		]);
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'chat:read';
		expect(['create_task', 'get_task'].every((name) => grantsTool(name, sessionToolGroupGrant()))).toBe(true);
	});

	it("grants a request by its bearer token's scopes when it has a token, else by the deployment's", () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'purchasing:read';

		expect(requestToolGroupGrant(['purchasing:write'])(PURCHASING)).toEqual(EVERYTHING);
		expect(requestToolGroupGrant(undefined)(PURCHASING)).toEqual(READS);
	});

	it('lets a read grant reach the purchasing reads and refuses its writes as not found', () => {
		const reads = tokenToolGroupGrant(['purchasing:read']);
		const tools = [
			{ name: 'purchasing_order_status' },
			{ name: 'purchasing_send_order' },
			{ name: 'purchasing_record_receipt' },
			{ name: 'create_task' }
		];

		expect(filterGrantedTools(tools, reads).map((tool) => tool.name)).toEqual([
			'purchasing_order_status',
			'create_task'
		]);
		expect(() => refuseToolNotGranted('purchasing_send_order', reads)).toThrow(
			"Tool 'purchasing_send_order' not found"
		);
		expect(() => refuseToolNotGranted('purchasing_order_status', reads)).not.toThrow();
	});

	it('reaches every tool of today whatever the grant, as before', () => {
		const none = tokenToolGroupGrant([]);

		expect(['create_task', 'get_task', 'post_chat_message', 'login'].every((name) => grantsTool(name, none))).toBe(
			true
		);
		expect(grantsTool(undefined, none)).toBe(true);
	});
});

describe('the grant of the tax group', () => {
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of tax_determine, which says its group and that it only reads.
		registerTaxTools(new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } }));
	});

	beforeEach(() => {
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('gives a bearer token the tax scopes it names, and none to one that names only other groups', () => {
		expect(tokenToolGroupGrant(['tax:read'])(TAX)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.write', 'tax:write'])(TAX)).toEqual(EVERYTHING);
		expect(tokenToolGroupGrant(['mcp.read', 'tasks:read'])(TAX)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['mcp.read', 'purchasing:read'])(TAX)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['tax:read'])(PURCHASING)).toEqual(NOTHING);
	});

	it('keeps tax_determine for a bearer token that names no group scope, under mcp.read', () => {
		expect(tokenToolGroupGrant(['mcp.read'])(TAX)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read', 'chat:read'])(TAX)).toEqual(READS);
		expect(grantsTool('tax_determine', tokenToolGroupGrant(['mcp.read']))).toBe(true);
	});

	it('gives a caller without a token the whole group without a list', () => {
		expect(sessionToolGroupGrant()(TAX)).toEqual(EVERYTHING);
	});

	it.each([
		['tax:read', READS],
		['chat:read', NOTHING],
		['tasks:write', NOTHING]
	])('gives a caller without a token under the list %s only the tax scopes it names', (scopes, access) => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = scopes;

		expect(sessionToolGroupGrant()(TAX)).toEqual(access);
	});

	it('refuses tax_determine as not found to a grant that names no tax scope', () => {
		const tasksOnly = tokenToolGroupGrant(['mcp.read', 'tasks:read']);
		const tools = [{ name: 'tax_determine' }, { name: 'create_task' }];

		expect(filterGrantedTools(tools, tasksOnly).map((tool) => tool.name)).toEqual(['create_task']);
		expect(() => refuseToolNotGranted('tax_determine', tasksOnly)).toThrow("Tool 'tax_determine' not found");
		expect(() => refuseToolNotGranted('tax_determine', tokenToolGroupGrant(['tax:read']))).not.toThrow();
	});
});

describe('the grant of the pricing and promotions groups', () => {
	const saved = { ...process.env };
	const newServer = () => new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } });

	beforeAll(() => {
		// Declares the metadata of the pricing and promotion tools, which says their group and that each only reads.
		registerPricingTools(newServer());
		registerPromotionTools(newServer());
	});

	beforeEach(() => {
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('gives a bearer token the pricing and promotions scopes it names, each group under its own scope only', () => {
		expect(tokenToolGroupGrant(['pricing:read'])(PRICING)).toEqual(READS);
		expect(tokenToolGroupGrant(['pricing:read'])(PROMOTIONS)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['promotions:read'])(PROMOTIONS)).toEqual(READS);
		expect(tokenToolGroupGrant(['promotions:read'])(PRICING)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['mcp.write', 'purchasing:write'])(PRICING)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['mcp.read', 'tasks:read'])(PROMOTIONS)).toEqual(NOTHING);
	});

	it('gives a bearer token that names no group scope what mcp.read allows', () => {
		expect(tokenToolGroupGrant(['mcp.read'])(PRICING)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read'])(PROMOTIONS)).toEqual(READS);
		expect(tokenToolGroupGrant([])(PROMOTIONS)).toEqual(NOTHING);
	});

	it.each([
		[undefined, EVERYTHING, EVERYTHING],
		['promotions:read', NOTHING, READS],
		['pricing:read', READS, NOTHING],
		['chat:read', NOTHING, NOTHING]
	])('gives a caller without a token under the list %s only the scopes it names', (scopes, pricing, promotions) => {
		if (scopes !== undefined) {
			process.env['GAUZY_MCP_TOOLS_SCOPES'] = scopes;
		}

		expect(sessionToolGroupGrant()(PRICING)).toEqual(pricing);
		expect(sessionToolGroupGrant()(PROMOTIONS)).toEqual(promotions);
	});

	it('lists and calls the tools of the granted group only, refusing the others as not found', () => {
		const promotionsOnly = tokenToolGroupGrant(['promotions:read']);
		const tools = [
			{ name: 'simulate_price_list' },
			{ name: 'list_promotions' },
			{ name: 'validate_coupon' },
			{ name: 'get_gift_card_balance' },
			{ name: 'create_task' }
		];

		expect(filterGrantedTools(tools, promotionsOnly).map((tool) => tool.name)).toEqual([
			'list_promotions',
			'validate_coupon',
			'get_gift_card_balance',
			'create_task'
		]);
		expect(() => refuseToolNotGranted('simulate_price_list', promotionsOnly)).toThrow(
			"Tool 'simulate_price_list' not found"
		);
		expect(() => refuseToolNotGranted('get_gift_card_balance', tokenToolGroupGrant(['pricing:read']))).toThrow(
			"Tool 'get_gift_card_balance' not found"
		);
		expect(() => refuseToolNotGranted('simulate_price_list', tokenToolGroupGrant(['pricing:read']))).not.toThrow();
	});
});

describe('the grant of the stock group', () => {
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of the stock tools, which says their group and that each only reads.
		registerStockTools(new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } }));
	});

	beforeEach(() => {
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('gives a bearer token the stock scope it names, and nothing to one that names only other groups', () => {
		expect(tokenToolGroupGrant(['stock:read'])(STOCK)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read', 'stock:read'])(STOCK)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.write', 'purchasing:write'])(STOCK)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['stock:read'])(PURCHASING)).toEqual(NOTHING);
		expect(tokenToolGroupGrant([])(STOCK)).toEqual(NOTHING);
	});

	it.each([
		[undefined, EVERYTHING],
		['stock:read', READS],
		['chat:read', NOTHING],
		['tasks:write', NOTHING]
	])('gives a caller without a token under the list %s only the stock scopes it names', (scopes, access) => {
		if (scopes !== undefined) {
			process.env['GAUZY_MCP_TOOLS_SCOPES'] = scopes;
		}

		expect(sessionToolGroupGrant()(STOCK)).toEqual(access);
	});

	it('lists and calls the stock tools under their scope only, refusing them as not found otherwise', () => {
		const stockOnly = tokenToolGroupGrant(['stock:read']);
		const purchasingOnly = tokenToolGroupGrant(['purchasing:read']);
		const tools = [
			{ name: 'find_item_locations' },
			{ name: 'list_stock_transfers' },
			{ name: 'purchasing_order_status' },
			{ name: 'create_task' }
		];

		expect(filterGrantedTools(tools, stockOnly).map((tool) => tool.name)).toEqual([
			'find_item_locations',
			'list_stock_transfers',
			'create_task'
		]);
		expect(() => refuseToolNotGranted('find_item_locations', purchasingOnly)).toThrow(
			"Tool 'find_item_locations' not found"
		);
		expect(() => refuseToolNotGranted('find_item_locations', stockOnly)).not.toThrow();
	});
});

describe('the grant of the subscriptions group', () => {
	const SUBSCRIPTIONS = optInGroup('subscriptions');
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of the subscription tools, which says their group and whether each writes.
		registerSubscriptionTools(
			new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } })
		);
	});

	beforeEach(() => {
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('gives a bearer token the subscriptions scopes it names, and none to one that names only other groups', () => {
		expect(tokenToolGroupGrant(['subscriptions:read'])(SUBSCRIPTIONS)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.write', 'subscriptions:read'])(SUBSCRIPTIONS)).toEqual(READS);
		expect(tokenToolGroupGrant(['subscriptions:write'])(SUBSCRIPTIONS)).toEqual(EVERYTHING);
		expect(tokenToolGroupGrant(['mcp.write', 'purchasing:write'])(SUBSCRIPTIONS)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['subscriptions:write'])(PURCHASING)).toEqual(NOTHING);
	});

	it.each([
		['subscriptions:read', READS],
		['subscriptions:write', EVERYTHING],
		['chat:read', NOTHING],
		['tax:read', NOTHING]
	])('gives a caller without a token under the list %s only the subscriptions scopes it names', (scopes, access) => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = scopes;

		expect(sessionToolGroupGrant()(SUBSCRIPTIONS)).toEqual(access);
	});

	it('lets a read grant reach the subscription reads, and hides and refuses its writes as not found', () => {
		const reads = tokenToolGroupGrant(['subscriptions:read']);
		const tools = [
			{ name: 'subscriptions_get' },
			{ name: 'subscription_plans_list' },
			{ name: 'subscriptions_create' },
			{ name: 'subscriptions_billing_run' },
			{ name: 'create_task' }
		];

		expect(filterGrantedTools(tools, reads).map((tool) => tool.name)).toEqual([
			'subscriptions_get',
			'subscription_plans_list',
			'create_task'
		]);
		expect(() => refuseToolNotGranted('subscriptions_create', reads)).toThrow(
			"Tool 'subscriptions_create' not found"
		);
		expect(() => refuseToolNotGranted('subscriptions_billing_run', reads)).toThrow(
			"Tool 'subscriptions_billing_run' not found"
		);
		expect(() => refuseToolNotGranted('subscriptions_get', reads)).not.toThrow();
	});

	it('reaches the subscription writes under subscriptions:write', () => {
		const writes = tokenToolGroupGrant(['subscriptions:write']);

		expect(grantsTool('subscriptions_create', writes)).toBe(true);
		expect(grantsTool('subscriptions_billing_run', writes)).toBe(true);
	});

	it('gives a bearer token that names no group scope the subscription reads, never its writes', () => {
		expect(tokenToolGroupGrant(['mcp.read'])(SUBSCRIPTIONS)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.write'])(SUBSCRIPTIONS)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read', 'mcp.write', 'mcp.admin'])(SUBSCRIPTIONS)).toEqual(READS);
		expect(grantsTool('subscriptions_get', tokenToolGroupGrant(['mcp.write']))).toBe(true);
		expect(grantsTool('subscriptions_create', tokenToolGroupGrant(['mcp.write']))).toBe(false);
		expect(grantsTool('subscriptions_create', tokenToolGroupGrant(['mcp.admin']))).toBe(false);
		expect(grantsTool('subscriptions_billing_run', tokenToolGroupGrant(['mcp.write']))).toBe(false);
		expect(() => refuseToolNotGranted('subscriptions_create', tokenToolGroupGrant(['mcp.admin']))).toThrow(
			"Tool 'subscriptions_create' not found"
		);
		expect(() => refuseToolNotGranted('subscriptions_billing_run', tokenToolGroupGrant(['mcp.admin']))).toThrow(
			"Tool 'subscriptions_billing_run' not found"
		);
	});

	it.each(['tax', 'purchasing', 'timesheets', 'payroll', 'pricing', 'promotions', 'stock'])(
		'leaves the general scopes of the %s group as they were',
		(key) => {
			const group = optInGroup(key);

			expect(tokenToolGroupGrant(['mcp.read'])(group)).toEqual(READS);
			expect(tokenToolGroupGrant(['mcp.write'])(group)).toEqual(EVERYTHING);
			expect(tokenToolGroupGrant(['mcp.admin'])(group)).toEqual(EVERYTHING);
		}
	);
});

describe('the grant of the admin console group', () => {
	const ADMIN_CONSOLE = optInGroup('admin-console');
	const CONSOLE_WRITES = [
		'admin_dead_letter_discard',
		'admin_dead_letter_replay',
		'admin_installation_settings_update',
		'admin_job_control',
		'admin_job_run_now'
	];
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of the console tools, which says their group and whether each writes.
		registerAdminConsoleTools(
			new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } })
		);
	});

	beforeEach(() => {
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('gives a bearer token the console scopes it names, and none to one that names only other groups', () => {
		expect(tokenToolGroupGrant(['admin-console:read'])(ADMIN_CONSOLE)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.admin', 'admin-console:read'])(ADMIN_CONSOLE)).toEqual(READS);
		expect(tokenToolGroupGrant(['admin-console:write'])(ADMIN_CONSOLE)).toEqual(EVERYTHING);
		expect(tokenToolGroupGrant(['mcp.admin', 'subscriptions:write'])(ADMIN_CONSOLE)).toEqual(NOTHING);
		expect(tokenToolGroupGrant(['admin-console:write'])(PURCHASING)).toEqual(NOTHING);
	});

	it.each([
		['admin-console:read', READS],
		['admin-console:write', EVERYTHING],
		['tasks:write', NOTHING],
		['subscriptions:write', NOTHING]
	])('gives a caller without a token under the list %s only the console scopes it names', (scopes, access) => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = scopes;

		expect(sessionToolGroupGrant()(ADMIN_CONSOLE)).toEqual(access);
	});

	it('lets admin-console:read reach the console reads, and hides and refuses every console write as not found', () => {
		const reads = tokenToolGroupGrant(['admin-console:read']);
		const tools = [
			{ name: 'admin_jobs_list' },
			{ name: 'admin_dead_letters' },
			...CONSOLE_WRITES.map((name) => ({ name })),
			{ name: 'create_task' }
		];

		expect(filterGrantedTools(tools, reads).map((tool) => tool.name)).toEqual([
			'admin_jobs_list',
			'admin_dead_letters',
			'create_task'
		]);
		for (const name of CONSOLE_WRITES) {
			expect(() => refuseToolNotGranted(name, reads)).toThrow(`Tool '${name}' not found`);
		}
		expect(() => refuseToolNotGranted('admin_jobs_list', reads)).not.toThrow();
	});

	it('reaches every console write under admin-console:write', () => {
		const writes = tokenToolGroupGrant(['admin-console:write']);

		expect(CONSOLE_WRITES.every((name) => grantsTool(name, writes))).toBe(true);
	});

	it('gives a bearer token that names no group scope the console reads, never its writes', () => {
		expect(tokenToolGroupGrant(['mcp.read'])(ADMIN_CONSOLE)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.write'])(ADMIN_CONSOLE)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read', 'mcp.write', 'mcp.admin'])(ADMIN_CONSOLE)).toEqual(READS);
		expect(grantsTool('admin_jobs_list', tokenToolGroupGrant(['mcp.read']))).toBe(true);
		for (const name of CONSOLE_WRITES) {
			expect(grantsTool(name, tokenToolGroupGrant(['mcp.write']))).toBe(false);
			expect(() => refuseToolNotGranted(name, tokenToolGroupGrant(['mcp.admin']))).toThrow(
				`Tool '${name}' not found`
			);
		}
	});

	it('leaves the subscription writes to their own scope, as before', () => {
		const subscriptions = optInGroup('subscriptions');

		expect(tokenToolGroupGrant(['mcp.admin'])(subscriptions)).toEqual(READS);
		expect(tokenToolGroupGrant(['admin-console:write'])(subscriptions)).toEqual(NOTHING);
	});
});

describe('the grant of the Hubstaff sync group', () => {
	const HUBSTAFF_SYNC = optInGroup('hubstaff-sync');

	beforeAll(() => {
		// Declares the metadata of the Hubstaff sync tools, which says their group and whether each writes.
		registerHubstaffSyncTools(
			new McpServer({ name: 'grants-spec', version: '0.0.0' }, { capabilities: { tools: {} } })
		);
	});

	it('gives a bearer token that names no group scope the run reads, never the start of a run', () => {
		expect(tokenToolGroupGrant(['mcp.read'])(HUBSTAFF_SYNC)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.write'])(HUBSTAFF_SYNC)).toEqual(READS);
		expect(tokenToolGroupGrant(['mcp.read', 'mcp.write', 'mcp.admin'])(HUBSTAFF_SYNC)).toEqual(READS);
		expect(grantsTool('hubstaff_sync_list_runs', tokenToolGroupGrant(['mcp.write']))).toBe(true);
		expect(grantsTool('hubstaff_sync_start', tokenToolGroupGrant(['mcp.write']))).toBe(false);
		expect(() => refuseToolNotGranted('hubstaff_sync_start', tokenToolGroupGrant(['mcp.admin']))).toThrow(
			"Tool 'hubstaff_sync_start' not found"
		);
	});

	it('gives a bearer token the Hubstaff sync scopes it names, and none to one that names only other groups', () => {
		expect(tokenToolGroupGrant(['hubstaff-sync:read'])(HUBSTAFF_SYNC)).toEqual(READS);
		expect(tokenToolGroupGrant(['hubstaff-sync:write'])(HUBSTAFF_SYNC)).toEqual(EVERYTHING);
		expect(grantsTool('hubstaff_sync_start', tokenToolGroupGrant(['hubstaff-sync:write']))).toBe(true);
		expect(tokenToolGroupGrant(['mcp.admin', 'admin-console:write'])(HUBSTAFF_SYNC)).toEqual(NOTHING);
	});
});
