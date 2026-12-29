import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

export type McpToolAccess = 'read' | 'write';

/** A group of MCP tools: switched per deployment by `GAUZY_MCP_TOOLS_<GROUP>`, granted per session by its scopes. */
export interface McpToolGroup {
	/** Lower kebab case: names the switch (`daily-plans` is `GAUZY_MCP_TOOLS_DAILY_PLANS`) and the scopes. */
	key: string;
	/** On while its switch is unset, as the groups that exist today are; a new group is off until switched on. */
	enabledByDefault: boolean;
	/**
	 * Its tools that write are granted to a bearer token only by the group's own write scope: the general scopes
	 * (`mcp.write`, `mcp.admin`) of a token that names no group scope reach its reads only.
	 */
	writesNeedGroupScope?: boolean;
}

export interface McpToolGroupAccess {
	read: boolean;
	write: boolean;
}

export const TOOL_GROUP_SWITCH_PREFIX = 'GAUZY_MCP_TOOLS_';

/** The groups that exist today, in the order the server registers them: each on unless switched off. */
export const EXISTING_TOOL_GROUP_KEYS = [
	'auth',
	'timer',
	'projects',
	'tasks',
	'employees',
	'daily-plans',
	'organization-contacts',
	'test',
	'products',
	'product-categories',
	'invoices',
	'expenses',
	'goals',
	'key-results',
	'deals',
	'candidates',
	'payments',
	'merchants',
	'incomes',
	'equipment',
	'comments',
	'reports',
	'time-off',
	'employee-awards',
	'activity-logs',
	'warehouses',
	'pipelines',
	'skills'
] as const;

export type ExistingToolGroupKey = (typeof EXISTING_TOOL_GROUP_KEYS)[number];

export const EXISTING_TOOL_GROUPS: ReadonlyArray<McpToolGroup & { key: ExistingToolGroupKey }> = Object.freeze(
	EXISTING_TOOL_GROUP_KEYS.map((key) => Object.freeze({ key, enabledByDefault: true }))
);

/** The groups added after the groups of today, registered after them in this order: each off unless switched on. */
export const OPT_IN_TOOL_GROUP_KEYS = [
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
] as const;

export type OptInToolGroupKey = (typeof OPT_IN_TOOL_GROUP_KEYS)[number];

/**
 * The groups added since whose writes are granted only by their own write scope: the subscription writes bill a
 * customer or start what bills one, the console writes act on the whole installation for its operator, and a Hubstaff
 * sync run imports time into the organization's records and can join its time entries.
 */
const GROUPS_WHOSE_WRITES_NEED_THEIR_SCOPE: ReadonlySet<OptInToolGroupKey> = new Set([
	'subscriptions',
	'admin-console',
	'hubstaff-sync'
]);

function optInToolGroupOf(key: OptInToolGroupKey): McpToolGroup & { key: OptInToolGroupKey } {
	const group = { key, enabledByDefault: false };
	if (!GROUPS_WHOSE_WRITES_NEED_THEIR_SCOPE.has(key)) {
		return Object.freeze(group);
	}
	return Object.freeze({ ...group, writesNeedGroupScope: true });
}

export const OPT_IN_TOOL_GROUPS: ReadonlyArray<McpToolGroup & { key: OptInToolGroupKey }> = Object.freeze(
	OPT_IN_TOOL_GROUP_KEYS.map(optInToolGroupOf)
);

/** The groups an added group is granted among: the scopes of a session that names any of them decide. */
export const GROUPS_GRANTED_WITH_OPT_IN: readonly McpToolGroup[] = Object.freeze([
	...EXISTING_TOOL_GROUPS,
	...OPT_IN_TOOL_GROUPS
]);

/** The switch of a group: `daily-plans` is `GAUZY_MCP_TOOLS_DAILY_PLANS`. */
export function toolGroupSwitch(key: string): string {
	const upper = key.toUpperCase();
	const name = upper.replace(/-/g, '_');
	return `${TOOL_GROUP_SWITCH_PREFIX}${name}`;
}

/**
 * Whether the deployment enables a group. A group on by default is switched off by exactly `false`, a group off by
 * default is switched on by exactly `true`; unset, empty and anything else keep the default.
 */
export function isToolGroupEnabled(
	group: McpToolGroup,
	env: Record<string, string | undefined> = process.env
): boolean {
	const value = env[toolGroupSwitch(group.key)];
	if (group.enabledByDefault) {
		return value !== 'false';
	}
	return value === 'true';
}

/** The scope of an access to a group: `tasks:read`, `tasks:write`. */
export function toolGroupScope(key: string, access: McpToolAccess): string {
	return `${key}:${access}`;
}

/** Whether the scopes allow an access to a group: a write scope allows reading too. */
export function allowsToolGroup(scopes: ReadonlySet<string>, key: string, access: McpToolAccess): boolean {
	if (scopes.has(toolGroupScope(key, 'write'))) {
		return true;
	}
	const reads = access === 'read';
	return reads && scopes.has(toolGroupScope(key, 'read'));
}

/** Whether the scopes name a scope of any of these groups. */
export function namesToolGroupScope(scopes: ReadonlySet<string>, groups: readonly McpToolGroup[]): boolean {
	return groups.some((group) => allowsToolGroup(scopes, group.key, 'read'));
}

/**
 * What a session may do with a group, among the groups it is granted with: what its scopes allow, or everything when
 * they name no scope of those groups, so a session whose token names no group scope keeps every tool it has today.
 */
export function toolGroupAccess(
	group: McpToolGroup,
	scopes: ReadonlySet<string> | undefined,
	groups: readonly McpToolGroup[]
): McpToolGroupAccess {
	const namesGroups = !!scopes && namesToolGroupScope(scopes, groups);
	if (!namesGroups) {
		return { read: true, write: true };
	}
	return { read: allowsToolGroup(scopes, group.key, 'read'), write: allowsToolGroup(scopes, group.key, 'write') };
}

/** A registered tool as the server keeps it: its hints, and how it is removed. */
export interface RegisteredToolEntry {
	annotations?: ToolAnnotations;
	remove?: () => void;
}

/** The tools registered on a server, by name. */
export function registeredToolsOf(server: McpServer): Record<string, RegisteredToolEntry> {
	return (server as unknown as { _registeredTools?: Record<string, RegisteredToolEntry> })._registeredTools ?? {};
}

/** Removes a registered tool: its client no longer sees it, and a call answers "not found". */
export function removeRegisteredTool(server: McpServer, name: string): void {
	const registered = registeredToolsOf(server);
	const tool = registered[name];
	if (typeof tool.remove === 'function') {
		tool.remove();
	} else {
		delete registered[name];
	}
}

const groupOfTool = new Map<string, string>();

/** The group a tool was registered in through {@link registerToolGroup}. */
export function toolGroupOf(name: string): string | undefined {
	return groupOfTool.get(name);
}

function removeWritingTools(server: McpServer, names: readonly string[]): void {
	const registered = registeredToolsOf(server);
	for (const name of names) {
		const tool = registered[name];
		if (tool.annotations?.readOnlyHint === true) {
			continue;
		}
		removeRegisteredTool(server, name);
	}
}

/**
 * Registers a group's tools on a server when the deployment enables the group and the session may read it. A group
 * the session may not read is not registered at all, so its client sees no such tool; one it may only read keeps
 * the tools whose hints say they only read. Answers the names it registered.
 */
export function registerToolGroup(
	server: McpServer,
	group: McpToolGroup,
	register: (server: McpServer) => void,
	access: McpToolGroupAccess,
	env: Record<string, string | undefined> = process.env
): string[] {
	const offered = isToolGroupEnabled(group, env) && access.read;
	if (!offered) {
		return [];
	}
	const before = new Set(Object.keys(registeredToolsOf(server)));
	register(server);
	const added = Object.keys(registeredToolsOf(server)).filter((name) => !before.has(name));
	for (const name of added) {
		groupOfTool.set(name, group.key);
	}
	if (!access.write) {
		removeWritingTools(server, added);
	}
	const registered = registeredToolsOf(server);
	return added.filter((name) => name in registered);
}
