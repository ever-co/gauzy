/**
 * The tool groups: each switched per deployment by `GAUZY_MCP_TOOLS_<GROUP>` and granted per session by its
 * `<group>:read` and `<group>:write` scopes. The groups that exist today are on unless switched off, the collaboration
 * groups stay off unless switched on, and a session whose scopes name no group keeps every tool.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createMcpServer } from '../mcp-server';
import { COLLABORATION_GROUP_SWITCHES, COLLABORATION_TOOLS, enabledCollaborationGroups } from './collaboration/scopes';
import { TAX_TOOL_GROUP } from './tax';
import { registerTool } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import {
	allowsToolGroup,
	EXISTING_TOOL_GROUPS,
	isToolGroupEnabled,
	McpToolGroup,
	OPT_IN_TOOL_GROUPS,
	registeredToolsOf,
	registerToolGroup,
	toolGroupAccess,
	toolGroupOf,
	toolGroupSwitch
} from './tool-groups';

const ACME_LEDGERS: McpToolGroup = { key: 'acme-ledgers', enabledByDefault: false };
const ACME_NOTES: McpToolGroup = { key: 'acme-notes', enabledByDefault: true };

const answered = async () => ({ content: [{ type: 'text' as const, text: '{}' }] });

/** A new group of two tools: one reads, one writes. */
function registerLedgerTools(server: McpServer): void {
	registerTool(server, 'list_acme_ledgers', 'Lists ledgers', {}, answered, TOOL_HINTS.readOnly);
	registerTool(server, 'create_acme_ledger', 'Creates a ledger', { name: z.string() }, answered, TOOL_HINTS.write);
}

const newServer = () => new McpServer({ name: 'tool-groups-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
const toolNames = (server: McpServer) =>
	Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools).sort();

describe('the switch of a tool group', () => {
	it('is named after the group', () => {
		expect(toolGroupSwitch('daily-plans')).toBe('GAUZY_MCP_TOOLS_DAILY_PLANS');
		expect(toolGroupSwitch('tasks')).toBe('GAUZY_MCP_TOOLS_TASKS');
		expect(COLLABORATION_GROUP_SWITCHES).toEqual({
			chat: 'GAUZY_MCP_TOOLS_CHAT',
			docs: 'GAUZY_MCP_TOOLS_DOCS',
			inbox: 'GAUZY_MCP_TOOLS_INBOX'
		});
	});

	it('turns a group on by default off only on exactly false', () => {
		expect(isToolGroupEnabled(ACME_NOTES, {})).toBe(true);
		expect(isToolGroupEnabled(ACME_NOTES, { GAUZY_MCP_TOOLS_ACME_NOTES: 'FALSE' })).toBe(true);
		expect(isToolGroupEnabled(ACME_NOTES, { GAUZY_MCP_TOOLS_ACME_NOTES: '0' })).toBe(true);
		expect(isToolGroupEnabled(ACME_NOTES, { GAUZY_MCP_TOOLS_ACME_NOTES: 'false' })).toBe(false);
	});

	it('turns a group off by default on only on exactly true, as the collaboration groups', () => {
		expect(isToolGroupEnabled(ACME_LEDGERS, {})).toBe(false);
		expect(isToolGroupEnabled(ACME_LEDGERS, { GAUZY_MCP_TOOLS_ACME_LEDGERS: '1' })).toBe(false);
		expect(isToolGroupEnabled(ACME_LEDGERS, { GAUZY_MCP_TOOLS_ACME_LEDGERS: 'true' })).toBe(true);
		expect(enabledCollaborationGroups({})).toEqual([]);
		expect(enabledCollaborationGroups({ GAUZY_MCP_TOOLS_DOCS: 'true', GAUZY_MCP_TOOLS_CHAT: 'TRUE' })).toEqual([
			'docs'
		]);
	});

	it('keeps the tax group off by default, switched on by exactly GAUZY_MCP_TOOLS_TAX=true', () => {
		expect(toolGroupSwitch(TAX_TOOL_GROUP.key)).toBe('GAUZY_MCP_TOOLS_TAX');
		expect(isToolGroupEnabled(TAX_TOOL_GROUP, {})).toBe(false);
		expect(isToolGroupEnabled(TAX_TOOL_GROUP, { GAUZY_MCP_TOOLS_TAX: 'TRUE' })).toBe(false);
		expect(isToolGroupEnabled(TAX_TOOL_GROUP, { GAUZY_MCP_TOOLS_TAX: 'true' })).toBe(true);
	});

	it('leaves every group that exists today on by default', () => {
		expect(EXISTING_TOOL_GROUPS.length).toBe(28);
		expect(EXISTING_TOOL_GROUPS.every((group) => isToolGroupEnabled(group, {}))).toBe(true);
	});

	it('keeps every group added since off by default, purchasing switched by GAUZY_MCP_TOOLS_PURCHASING', () => {
		expect(OPT_IN_TOOL_GROUPS.map((group) => group.key)).toEqual([
			'tax',
			'purchasing',
			'timesheets',
			'payroll',
			'pricing',
			'promotions',
			'stock',
			'subscriptions',
			'admin-console',
			'hubstaff-sync'
		]);
		expect(OPT_IN_TOOL_GROUPS.some((group) => isToolGroupEnabled(group, {}))).toBe(false);
		expect(toolGroupSwitch('purchasing')).toBe('GAUZY_MCP_TOOLS_PURCHASING');
	});

	it('keeps the pricing and promotions groups off by default, each switched on by exactly true', () => {
		const pricing = OPT_IN_TOOL_GROUPS.find((group) => group.key === 'pricing');
		const promotions = OPT_IN_TOOL_GROUPS.find((group) => group.key === 'promotions');

		expect(toolGroupSwitch('pricing')).toBe('GAUZY_MCP_TOOLS_PRICING');
		expect(toolGroupSwitch('promotions')).toBe('GAUZY_MCP_TOOLS_PROMOTIONS');
		expect(isToolGroupEnabled(pricing, {})).toBe(false);
		expect(isToolGroupEnabled(pricing, { GAUZY_MCP_TOOLS_PRICING: 'TRUE' })).toBe(false);
		expect(isToolGroupEnabled(pricing, { GAUZY_MCP_TOOLS_PRICING: 'true' })).toBe(true);
		expect(isToolGroupEnabled(promotions, {})).toBe(false);
		expect(isToolGroupEnabled(promotions, { GAUZY_MCP_TOOLS_PROMOTIONS: '1' })).toBe(false);
		expect(isToolGroupEnabled(promotions, { GAUZY_MCP_TOOLS_PROMOTIONS: 'true' })).toBe(true);
	});

	it('keeps the subscriptions group off by default, switched on by exactly GAUZY_MCP_TOOLS_SUBSCRIPTIONS=true', () => {
		const subscriptions = OPT_IN_TOOL_GROUPS.find((group) => group.key === 'subscriptions');

		expect(toolGroupSwitch('subscriptions')).toBe('GAUZY_MCP_TOOLS_SUBSCRIPTIONS');
		expect(isToolGroupEnabled(subscriptions, {})).toBe(false);
		expect(isToolGroupEnabled(subscriptions, { GAUZY_MCP_TOOLS_SUBSCRIPTIONS: 'TRUE' })).toBe(false);
		expect(isToolGroupEnabled(subscriptions, { GAUZY_MCP_TOOLS_SUBSCRIPTIONS: 'true' })).toBe(true);
	});

	it('keeps the admin console group off by default, switched on by exactly GAUZY_MCP_TOOLS_ADMIN_CONSOLE=true', () => {
		const adminConsole = OPT_IN_TOOL_GROUPS.find((group) => group.key === 'admin-console');

		expect(toolGroupSwitch('admin-console')).toBe('GAUZY_MCP_TOOLS_ADMIN_CONSOLE');
		expect(adminConsole.enabledByDefault).toBe(false);
		expect(adminConsole.writesNeedGroupScope).toBe(true);
		expect(isToolGroupEnabled(adminConsole, {})).toBe(false);
		expect(isToolGroupEnabled(adminConsole, { GAUZY_MCP_TOOLS_ADMIN_CONSOLE: 'TRUE' })).toBe(false);
		expect(isToolGroupEnabled(adminConsole, { GAUZY_MCP_TOOLS_ADMIN_CONSOLE: '1' })).toBe(false);
		expect(isToolGroupEnabled(adminConsole, { GAUZY_MCP_TOOLS_ADMIN_CONSOLE: 'true' })).toBe(true);
	});
});

describe('the scopes of a tool group', () => {
	const groups = [ACME_LEDGERS, ACME_NOTES];

	it('lets a write scope read, and a read scope read only', () => {
		const scopes = new Set(['acme-ledgers:write', 'acme-notes:read']);

		expect(allowsToolGroup(scopes, 'acme-ledgers', 'read')).toBe(true);
		expect(allowsToolGroup(scopes, 'acme-ledgers', 'write')).toBe(true);
		expect(allowsToolGroup(scopes, 'acme-notes', 'read')).toBe(true);
		expect(allowsToolGroup(scopes, 'acme-notes', 'write')).toBe(false);
	});

	it('grants every group to a session whose scopes name none of them', () => {
		const everything = { read: true, write: true };

		expect(toolGroupAccess(ACME_NOTES, undefined, groups)).toEqual(everything);
		expect(toolGroupAccess(ACME_NOTES, new Set(), groups)).toEqual(everything);
		expect(toolGroupAccess(ACME_NOTES, new Set(['mcp.read', 'chat:read']), groups)).toEqual(everything);
	});

	it('grants exactly what the scopes name once they name a group', () => {
		const scopes = new Set(['acme-ledgers:read']);

		expect(toolGroupAccess(ACME_LEDGERS, scopes, groups)).toEqual({ read: true, write: false });
		expect(toolGroupAccess(ACME_NOTES, scopes, groups)).toEqual({ read: false, write: false });
	});
});

describe('the registration of a tool group', () => {
	const everything = { read: true, write: true };

	it('registers a new group only once the deployment switches it on', () => {
		const off = newServer();
		const on = newServer();

		expect(registerToolGroup(off, ACME_LEDGERS, registerLedgerTools, everything, {})).toEqual([]);
		expect(toolNames(off)).toEqual([]);
		registerToolGroup(on, ACME_LEDGERS, registerLedgerTools, everything, { GAUZY_MCP_TOOLS_ACME_LEDGERS: 'true' });
		expect(toolNames(on)).toEqual(['create_acme_ledger', 'list_acme_ledgers']);
		expect(toolGroupOf('create_acme_ledger')).toBe('acme-ledgers');
	});

	it('keeps the reads of a session that may only read, and nothing of a group it may not read', () => {
		const env = { GAUZY_MCP_TOOLS_ACME_LEDGERS: 'true' };
		const reads = newServer();
		const none = newServer();

		const registered = registerToolGroup(
			reads,
			ACME_LEDGERS,
			registerLedgerTools,
			{ read: true, write: false },
			env
		);
		registerToolGroup(none, ACME_LEDGERS, registerLedgerTools, { read: false, write: false }, env);

		expect(registered).toEqual(['list_acme_ledgers']);
		expect(toolNames(reads)).toEqual(['list_acme_ledgers']);
		expect(toolNames(none)).toEqual([]);
	});
});

/** The tools the server registered before the groups had switches: the route check's list of existing tools. */
const TOOLS_OF_TODAY: string[] = JSON.parse(
	fs.readFileSync(
		path.resolve(__dirname, '../../../../../tools/scripts/mcp-tool-route-check.existing-tools.json'),
		'utf8'
	)
);
const isCollaborationToolName = (name: string) => Object.prototype.hasOwnProperty.call(COLLABORATION_TOOLS, name);

/** The tools of the purchasing group, sorted as `toolNames` answers them. */
const PURCHASING_TOOLS = [
	'purchasing_get_vendor_term',
	'purchasing_list_vendor_terms',
	'purchasing_order_status',
	'purchasing_record_receipt',
	'purchasing_send_order'
];
const isPurchasingToolName = (name: string) => PURCHASING_TOOLS.includes(name);

/** The tools of the pricing and promotions groups, sorted as `toolNames` answers them. */
const PRICING_TOOLS = ['simulate_price_list'];
const PROMOTION_TOOLS = ['get_gift_card_balance', 'list_promotions', 'validate_coupon'];
const isPricingToolName = (name: string) => PRICING_TOOLS.includes(name);
const isPromotionToolName = (name: string) => PROMOTION_TOOLS.includes(name);
const isCommerceToolName = (name: string) => isPricingToolName(name) || isPromotionToolName(name);

/** The tools of the stock group, sorted as `toolNames` answers them: all of them read. */
const STOCK_TOOLS = [
	'find_item_locations',
	'get_stock_availability',
	'get_stock_count',
	'get_stock_transfer',
	'list_stock_adjustments',
	'list_stock_alerts',
	'list_stock_counts',
	'list_stock_movements',
	'list_stock_reservations',
	'list_stock_transfers'
];
const isStockToolName = (name: string) => STOCK_TOOLS.includes(name);

/** The tools of the subscriptions group, sorted as `toolNames` answers them. */
const SUBSCRIPTION_READS = [
	'subscription_billings_list',
	'subscription_plans_list',
	'subscriptions_get',
	'subscriptions_search'
];
const SUBSCRIPTION_TOOLS = [...SUBSCRIPTION_READS, 'subscriptions_billing_run', 'subscriptions_create'].sort();
const isSubscriptionToolName = (name: string) => SUBSCRIPTION_TOOLS.includes(name);

/** The tools of the payroll group, sorted as `toolNames` answers them: all of them only read. */
const PAYROLL_TOOLS = ['payroll_register_run_get', 'payroll_register_runs_list', 'payroll_register_summary'];
const isPayrollToolName = (name: string) => PAYROLL_TOOLS.includes(name);

/** The tools of the administration console group, sorted as `toolNames` answers them. */
const CONSOLE_READS = [
	'admin_dead_letter_get',
	'admin_dead_letters',
	'admin_deployment_switches',
	'admin_installation_settings',
	'admin_job_get',
	'admin_job_runs',
	'admin_jobs_list',
	'admin_plugins',
	'admin_queues',
	'admin_settings_hub',
	'admin_workers'
];
const CONSOLE_WRITES = [
	'admin_dead_letter_discard',
	'admin_dead_letter_replay',
	'admin_installation_settings_update',
	'admin_job_control',
	'admin_job_run_now'
];
const CONSOLE_TOOLS = [...CONSOLE_READS, ...CONSOLE_WRITES].sort();
const isConsoleToolName = (name: string) => CONSOLE_TOOLS.includes(name);

/** The tools of the Hubstaff sync group, sorted as `toolNames` answers them: two reads and the start of a run. */
const HUBSTAFF_SYNC_READS = ['hubstaff_sync_get_run', 'hubstaff_sync_list_runs'];
const HUBSTAFF_SYNC_TOOLS = [...HUBSTAFF_SYNC_READS, 'hubstaff_sync_start'].sort();
const isHubstaffSyncToolName = (name: string) => HUBSTAFF_SYNC_TOOLS.includes(name);

describe('the groups every server registers', () => {
	const saved = { ...process.env };
	const domainToolsOfToday = TOOLS_OF_TODAY.filter((name) => !isCollaborationToolName(name)).sort();

	/** The tools a server registers under these switches and fallback scopes, for a session or for every caller. */
	function registeredUnder(env: Record<string, string>, sessionId?: string): string[] {
		process.env = { ...saved, ...env };
		const { server } = createMcpServer(sessionId);
		return toolNames(server);
	}

	beforeEach(() => {
		for (const name of Object.keys(saved).filter((key) => key.startsWith('GAUZY_MCP_TOOLS_'))) {
			delete saved[name];
		}
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('keeps every tool of today for every caller and for a session, the collaboration groups still off', () => {
		expect(domainToolsOfToday.length).toBeGreaterThanOrEqual(320);
		expect(registeredUnder({})).toEqual(domainToolsOfToday);
		expect(registeredUnder({}, 'session-marie')).toEqual(domainToolsOfToday);
	});

	it('keeps every tool of today for a session whose scopes name only collaboration groups', () => {
		const registered = registeredUnder(
			{ GAUZY_MCP_TOOLS_CHAT: 'true', GAUZY_MCP_TOOLS_SCOPES: 'chat:read' },
			'session-marie'
		);

		expect(registered.filter((name) => !isCollaborationToolName(name))).toEqual(domainToolsOfToday);
		expect(registered.filter(isCollaborationToolName)).toEqual([
			'get_chat_thread',
			'list_chat_conversations',
			'list_chat_messages',
			'search_chat_messages'
		]);
	});

	it('switches a group that exists today off on exactly false, and only that group', () => {
		const withoutTasks = registeredUnder({ GAUZY_MCP_TOOLS_TASKS: 'false' });

		expect(withoutTasks).not.toContain('create_task');
		expect(withoutTasks).toContain('get_projects');
		expect(
			domainToolsOfToday
				.filter((name) => !withoutTasks.includes(name))
				.every((name) => toolGroupOf(name) === 'tasks')
		).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_TASKS: 'FALSE' })).toEqual(domainToolsOfToday);
	});

	it('grants a session that names a group scope exactly that group, its reads only for a read scope', () => {
		const reads = registeredUnder({ GAUZY_MCP_TOOLS_SCOPES: 'tasks:read' }, 'session-omar');
		const writes = registeredUnder({ GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const shared = registeredUnder({ GAUZY_MCP_TOOLS_SCOPES: 'tasks:read' });

		expect(reads).toContain('get_task');
		expect(reads).not.toContain('create_task');
		expect(reads).not.toContain('get_projects');
		expect(writes).toEqual(expect.arrayContaining(['get_task', 'create_task', 'delete_task']));
		expect(writes.every((name) => toolGroupOf(name) === 'tasks')).toBe(true);
		expect(shared).toEqual(domainToolsOfToday);
	});

	it('registers the purchasing tools only once switched on exactly true, every tool of today kept', () => {
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_PURCHASING: 'true' });

		expect(switchedOn.filter(isPurchasingToolName)).toEqual(PURCHASING_TOOLS);
		expect(switchedOn.filter((name) => !isPurchasingToolName(name))).toEqual(domainToolsOfToday);
		expect(PURCHASING_TOOLS.every((name) => toolGroupOf(name) === 'purchasing')).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_PURCHASING: 'TRUE' })).toEqual(domainToolsOfToday);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_PURCHASING: 'true' }, 'session-marie')).toEqual(switchedOn);
	});

	it('grants the purchasing tools under their scopes, and none to a session that names only groups of today', () => {
		const env = { GAUZY_MCP_TOOLS_PURCHASING: 'true' };
		const tasksOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const reads = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'purchasing:read' }, 'session-omar');
		const writes = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'purchasing:write' }, 'session-omar');

		expect(tasksOnly.filter(isPurchasingToolName)).toEqual([]);
		expect(reads.filter(isPurchasingToolName)).toEqual([
			'purchasing_get_vendor_term',
			'purchasing_list_vendor_terms',
			'purchasing_order_status'
		]);
		expect(writes.filter(isPurchasingToolName)).toEqual(PURCHASING_TOOLS);
		expect(reads.filter((name) => !isPurchasingToolName(name))).toEqual(domainToolsOfToday);
	});

	it('registers no purchasing tool for a session whose list names no purchasing scope, every tool of today kept', () => {
		const env = { GAUZY_MCP_TOOLS_PURCHASING: 'true' };
		const chatOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'chat:read' }, 'session-omar');
		const unlisted = registeredUnder(env, 'session-omar');

		expect(chatOnly.filter(isPurchasingToolName)).toEqual([]);
		expect(chatOnly.filter((name) => !isPurchasingToolName(name))).toEqual(domainToolsOfToday);
		expect(unlisted.filter(isPurchasingToolName)).toEqual(PURCHASING_TOOLS);
	});

	it('adds tax_determine and nothing else once the tax group is switched on, for every caller and a session', () => {
		const withoutDetermine = (names: string[]) => names.filter((name) => name !== 'tax_determine');
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_TAX: 'true' });
		const forMarie = registeredUnder({ GAUZY_MCP_TOOLS_TAX: 'true' }, 'session-marie');

		expect(switchedOn).toContain('tax_determine');
		expect(withoutDetermine(switchedOn)).toEqual(domainToolsOfToday);
		expect(forMarie).toEqual(switchedOn);
		expect(toolGroupOf('tax_determine')).toBe('tax');
		expect(registeredUnder({ GAUZY_MCP_TOOLS_TAX: 'TRUE' })).toEqual(domainToolsOfToday);
	});

	it('grants tax_determine under tax:read, never to a session whose scopes name only groups of today', () => {
		const tasksOnly = registeredUnder(
			{ GAUZY_MCP_TOOLS_TAX: 'true', GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' },
			'omar'
		);
		const taxOnly = registeredUnder({ GAUZY_MCP_TOOLS_TAX: 'true', GAUZY_MCP_TOOLS_SCOPES: 'tax:read' }, 'omar');

		expect(tasksOnly).not.toContain('tax_determine');
		expect(tasksOnly.every((name) => toolGroupOf(name) === 'tasks')).toBe(true);
		expect(taxOnly).toEqual([...domainToolsOfToday, 'tax_determine'].sort());
	});

	it('registers no tax tool for a session whose list names no tax scope, every tool of today kept', () => {
		const env = { GAUZY_MCP_TOOLS_TAX: 'true' };
		const chatOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'chat:read' }, 'session-omar');
		const unlisted = registeredUnder(env, 'session-omar');

		expect(chatOnly).not.toContain('tax_determine');
		expect(chatOnly).toEqual(domainToolsOfToday);
		expect(unlisted).toContain('tax_determine');
	});

	it('registers the payroll tools only once switched on exactly true, every tool of today kept', () => {
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_PAYROLL: 'true' });

		expect(toolGroupSwitch('payroll')).toBe('GAUZY_MCP_TOOLS_PAYROLL');
		expect(registeredUnder({}).filter(isPayrollToolName)).toEqual([]);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_PAYROLL: 'TRUE' })).toEqual(domainToolsOfToday);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_PAYROLL: '1' })).toEqual(domainToolsOfToday);
		expect(switchedOn).toEqual([...domainToolsOfToday, ...PAYROLL_TOOLS].sort());
		expect(PAYROLL_TOOLS.every((name) => toolGroupOf(name) === 'payroll')).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_PAYROLL: 'true' }, 'session-marie')).toEqual(switchedOn);
	});

	it('grants the payroll tools under payroll:read, never to a session whose scopes name only other groups', () => {
		const env = { GAUZY_MCP_TOOLS_PAYROLL: 'true' };
		const tasksOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const timesheetsOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'timesheets:read' }, 'session-omar');
		const payrollOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'payroll:read' }, 'session-omar');

		expect(tasksOnly.filter(isPayrollToolName)).toEqual([]);
		expect(timesheetsOnly.filter(isPayrollToolName)).toEqual([]);
		expect(payrollOnly.filter(isPayrollToolName)).toEqual(PAYROLL_TOOLS);
	});

	it('registers the pricing and promotions tools only once each is switched on, every tool of today kept', () => {
		const pricingOn = registeredUnder({ GAUZY_MCP_TOOLS_PRICING: 'true' });
		const promotionsOn = registeredUnder({ GAUZY_MCP_TOOLS_PROMOTIONS: 'true' });
		const bothOn = { GAUZY_MCP_TOOLS_PRICING: 'true', GAUZY_MCP_TOOLS_PROMOTIONS: 'true' };

		expect(pricingOn).toEqual([...domainToolsOfToday, ...PRICING_TOOLS].sort());
		expect(promotionsOn).toEqual([...domainToolsOfToday, ...PROMOTION_TOOLS].sort());
		expect(registeredUnder(bothOn, 'session-marie').filter((name) => !isCommerceToolName(name))).toEqual(
			domainToolsOfToday
		);
		expect(PRICING_TOOLS.every((name) => toolGroupOf(name) === 'pricing')).toBe(true);
		expect(PROMOTION_TOOLS.every((name) => toolGroupOf(name) === 'promotions')).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_PRICING: 'TRUE', GAUZY_MCP_TOOLS_PROMOTIONS: '1' })).toEqual(
			domainToolsOfToday
		);
	});

	it('grants the pricing and promotions tools each under its own read scope, never under scopes of today', () => {
		const env = { GAUZY_MCP_TOOLS_PRICING: 'true', GAUZY_MCP_TOOLS_PROMOTIONS: 'true' };
		const tasksOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const pricingOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'pricing:read' }, 'session-omar');
		const promotionsOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'promotions:read' }, 'session-omar');
		const unlisted = registeredUnder(env, 'session-omar');

		expect(tasksOnly.filter(isCommerceToolName)).toEqual([]);
		expect(pricingOnly.filter(isCommerceToolName)).toEqual(PRICING_TOOLS);
		expect(promotionsOnly.filter(isCommerceToolName)).toEqual(PROMOTION_TOOLS);
		expect(pricingOnly.filter((name) => !isCommerceToolName(name))).toEqual(domainToolsOfToday);
		expect(unlisted.filter(isCommerceToolName)).toEqual([...PROMOTION_TOOLS, ...PRICING_TOOLS].sort());
	});

	it('registers tax_determine before the purchasing tools when both groups are switched on, as before', () => {
		process.env = { ...saved, GAUZY_MCP_TOOLS_TAX: 'true', GAUZY_MCP_TOOLS_PURCHASING: 'true' };
		const { server } = createMcpServer();
		const inOrder = Object.keys(registeredToolsOf(server));
		const determineAt = inOrder.indexOf('tax_determine');
		const firstPurchasingAt = inOrder.findIndex(isPurchasingToolName);

		expect(determineAt).toBeGreaterThanOrEqual(0);
		expect(determineAt).toBeLessThan(firstPurchasingAt);
	});

	it('registers the stock tools only once switched on exactly true, every tool of today kept', () => {
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_STOCK: 'true' });

		expect(toolGroupSwitch('stock')).toBe('GAUZY_MCP_TOOLS_STOCK');
		expect(registeredUnder({ GAUZY_MCP_TOOLS_STOCK: 'TRUE' })).toEqual(domainToolsOfToday);
		expect(switchedOn.filter(isStockToolName)).toEqual(STOCK_TOOLS);
		expect(switchedOn.filter((name) => !isStockToolName(name))).toEqual(domainToolsOfToday);
		expect(STOCK_TOOLS.every((name) => toolGroupOf(name) === 'stock')).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_STOCK: 'true' }, 'session-marie')).toEqual(switchedOn);
	});

	it('grants the stock tools under stock:read, never to a session whose scopes name only other groups', () => {
		const env = { GAUZY_MCP_TOOLS_STOCK: 'true' };
		const tasksOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const purchasingOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'purchasing:write' }, 'session-omar');
		const stockOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'stock:read' }, 'session-omar');

		expect(tasksOnly.filter(isStockToolName)).toEqual([]);
		expect(purchasingOnly.filter(isStockToolName)).toEqual([]);
		expect(stockOnly.filter(isStockToolName)).toEqual(STOCK_TOOLS);
		expect(stockOnly.filter((name) => !isStockToolName(name))).toEqual(domainToolsOfToday);
	});

	it('registers the subscription tools only once switched on exactly true, every tool of today kept', () => {
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_SUBSCRIPTIONS: 'true' });

		expect(registeredUnder({})).toEqual(domainToolsOfToday);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_SUBSCRIPTIONS: 'TRUE' })).toEqual(domainToolsOfToday);
		expect(switchedOn.filter(isSubscriptionToolName)).toEqual(SUBSCRIPTION_TOOLS);
		expect(switchedOn.filter((name) => !isSubscriptionToolName(name))).toEqual(domainToolsOfToday);
		expect(SUBSCRIPTION_TOOLS.every((name) => toolGroupOf(name) === 'subscriptions')).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_SUBSCRIPTIONS: 'true' }, 'session-marie')).toEqual(switchedOn);
	});

	it('grants the subscription reads under subscriptions:read and the writes under subscriptions:write only', () => {
		const env = { GAUZY_MCP_TOOLS_SUBSCRIPTIONS: 'true' };
		const tasksOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const purchasingOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'purchasing:write' }, 'session-omar');
		const reads = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'subscriptions:read' }, 'session-omar');
		const writes = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'subscriptions:write' }, 'session-omar');

		expect(tasksOnly.filter(isSubscriptionToolName)).toEqual([]);
		expect(purchasingOnly.filter(isSubscriptionToolName)).toEqual([]);
		expect(reads.filter(isSubscriptionToolName)).toEqual(SUBSCRIPTION_READS);
		expect(writes.filter(isSubscriptionToolName)).toEqual(SUBSCRIPTION_TOOLS);
		expect(reads.filter((name) => !isSubscriptionToolName(name))).toEqual(domainToolsOfToday);
	});

	it('registers the admin console tools only once switched on exactly true, every tool of today kept', () => {
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_ADMIN_CONSOLE: 'true' });

		expect(registeredUnder({})).toEqual(domainToolsOfToday);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_ADMIN_CONSOLE: 'TRUE' })).toEqual(domainToolsOfToday);
		expect(switchedOn.filter(isConsoleToolName)).toEqual(CONSOLE_TOOLS);
		expect(switchedOn.filter((name) => !isConsoleToolName(name))).toEqual(domainToolsOfToday);
		expect(CONSOLE_TOOLS.every((name) => toolGroupOf(name) === 'admin-console')).toBe(true);
		expect(registeredUnder({ GAUZY_MCP_TOOLS_ADMIN_CONSOLE: 'true' }, 'session-marie')).toEqual(switchedOn);
	});

	it('grants the console reads under admin-console:read and its writes under admin-console:write only', () => {
		const env = { GAUZY_MCP_TOOLS_ADMIN_CONSOLE: 'true' };
		const tasksOnly = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'tasks:write' }, 'session-omar');
		const otherGroup = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'subscriptions:write' }, 'session-omar');
		const reads = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'admin-console:read' }, 'session-omar');
		const writes = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'admin-console:write' }, 'session-omar');

		expect(tasksOnly.filter(isConsoleToolName)).toEqual([]);
		expect(otherGroup.filter(isConsoleToolName)).toEqual([]);
		expect(reads.filter(isConsoleToolName)).toEqual(CONSOLE_READS);
		expect(writes.filter(isConsoleToolName)).toEqual(CONSOLE_TOOLS);
		expect(reads.filter((name) => !isConsoleToolName(name))).toEqual(domainToolsOfToday);
	});

	it('registers the Hubstaff sync tools only once switched on exactly true, every tool of today kept', () => {
		const switchedOn = registeredUnder({ GAUZY_MCP_TOOLS_HUBSTAFF_SYNC: 'true' });

		expect(toolGroupSwitch('hubstaff-sync')).toBe('GAUZY_MCP_TOOLS_HUBSTAFF_SYNC');
		expect(registeredUnder({ GAUZY_MCP_TOOLS_HUBSTAFF_SYNC: '1' })).toEqual(domainToolsOfToday);
		expect(switchedOn.filter(isHubstaffSyncToolName)).toEqual(HUBSTAFF_SYNC_TOOLS);
		expect(switchedOn.filter((name) => !isHubstaffSyncToolName(name))).toEqual(domainToolsOfToday);
		expect(HUBSTAFF_SYNC_TOOLS.every((name) => toolGroupOf(name) === 'hubstaff-sync')).toBe(true);
	});

	it('grants the Hubstaff sync reads under hubstaff-sync:read, and starts runs under its write scope only', () => {
		const env = { GAUZY_MCP_TOOLS_HUBSTAFF_SYNC: 'true' };
		const otherGroup = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'subscriptions:write' }, 'session-omar');
		const reads = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'hubstaff-sync:read' }, 'session-omar');
		const writes = registeredUnder({ ...env, GAUZY_MCP_TOOLS_SCOPES: 'hubstaff-sync:write' }, 'session-omar');

		expect(otherGroup.filter(isHubstaffSyncToolName)).toEqual([]);
		expect(reads.filter(isHubstaffSyncToolName)).toEqual(HUBSTAFF_SYNC_READS);
		expect(writes.filter(isHubstaffSyncToolName)).toEqual(HUBSTAFF_SYNC_TOOLS);
	});
});
