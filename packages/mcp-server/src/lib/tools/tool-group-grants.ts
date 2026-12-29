import { AsyncLocalStorage } from 'node:async_hooks';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { configuredScopesOf } from './collaboration/scopes';
import {
	allowsToolGroup,
	GROUPS_GRANTED_WITH_OPT_IN,
	McpToolGroup,
	McpToolGroupAccess,
	namesToolGroupScope,
	OPT_IN_TOOL_GROUPS,
	registeredToolsOf,
	removeRegisteredTool,
	toolGroupAccess
} from './tool-groups';
import { declaredToolMetadata } from './tool-metadata';

/**
 * What one caller may do with each group added since the groups of today. The server every transport shares registers
 * those groups whole, so the transports check the grant when they list and when they call a tool; the groups of today
 * are not checked there, as before.
 */
export type ToolGroupGrant = (group: McpToolGroup) => McpToolGroupAccess;

/** The general scopes of a bearer token: `mcp.read` reads every group, `mcp.write` or `mcp.admin` writes too. */
function generalAccessOf(scopes: ReadonlySet<string>): McpToolGroupAccess {
	const writes = scopes.has('mcp.write') || scopes.has('mcp.admin');
	const reads = writes || scopes.has('mcp.read');
	return { read: reads, write: writes };
}

/** What the general scopes of a token allow in a group: its reads only, for a group whose writes need its own scope. */
function generalGroupAccessOf(group: McpToolGroup, access: McpToolGroupAccess): McpToolGroupAccess {
	if (group.writesNeedGroupScope !== true) {
		return access;
	}
	return { read: access.read, write: false };
}

/** A bearer token holds the group scopes it names (`purchasing:read`, …), else what its general scopes allow. */
export function tokenToolGroupGrant(tokenScopes: readonly unknown[]): ToolGroupGrant {
	const scopes = new Set(tokenScopes.map(String));
	if (namesToolGroupScope(scopes, GROUPS_GRANTED_WITH_OPT_IN)) {
		return (group) => toolGroupAccess(group, scopes, GROUPS_GRANTED_WITH_OPT_IN);
	}
	const access = generalAccessOf(scopes);
	return (group) => generalGroupAccessOf(group, access);
}

const EVERYTHING: McpToolGroupAccess = Object.freeze({ read: true, write: true });

/** Every group added since, whole: what a caller holds when no scope list restricts it. */
export const everyGroupGrant: ToolGroupGrant = () => EVERYTHING;

/**
 * A caller without a bearer token (stdio, a loopback caller, a server with authorization off) holds the scope list it
 * is configured with, its session's or the deployment's (`GAUZY_MCP_TOOLS_SCOPES`): exactly the scopes of a group that
 * list names, so a list naming none of them grants nothing of the group. With no list configured it holds every group
 * whole: a local server speaks for its one signed-in user.
 */
export function sessionToolGroupGrant(sessionId?: string): ToolGroupGrant {
	const configured = configuredScopesOf(sessionId);
	if (!configured) {
		return everyGroupGrant;
	}
	return (group) => ({
		read: allowsToolGroup(configured, group.key, 'read'),
		write: allowsToolGroup(configured, group.key, 'write')
	});
}

/** The grant of one HTTP or WebSocket request: its validated bearer token's, else its session's. */
export function requestToolGroupGrant(tokenScopes: unknown, sessionId?: string): ToolGroupGrant {
	if (Array.isArray(tokenScopes)) {
		return tokenToolGroupGrant(tokenScopes);
	}
	return sessionToolGroupGrant(sessionId);
}

const grantContext = new AsyncLocalStorage<{ grant: ToolGroupGrant }>();

/** Runs one tool call under the grant of the request that made it (the HTTP and WebSocket transports call this). */
export function runWithToolGroupGrant<T>(grant: ToolGroupGrant, call: () => T): T {
	return grantContext.run({ grant }, call);
}

/**
 * The grant of the request being served. A call over an SDK transport (stdio) states none: its server holds only the
 * tools its caller is granted (see {@link restrictGrantedTools}).
 */
export function currentToolGroupGrant(): ToolGroupGrant {
	return grantContext.getStore()?.grant ?? everyGroupGrant;
}

/** The group added since that a tool declares, when it belongs to one. */
function addedGroupOf(name: string): McpToolGroup | undefined {
	const group = declaredToolMetadata(name)?.group;
	return OPT_IN_TOOL_GROUPS.find((candidate) => candidate.key === group);
}

/** Whether a caller reaches a tool: every tool outside the groups added since, and theirs as the grant allows. */
export function grantsTool(name: unknown, grant: ToolGroupGrant): boolean {
	if (typeof name !== 'string') {
		return true;
	}
	const group = addedGroupOf(name);
	if (!group) {
		return true;
	}
	const access = grant(group);
	const reads = declaredToolMetadata(name)?.writes === false;
	if (reads) {
		return access.read;
	}
	return access.write;
}

/** The tools a caller may see: every other tool, and the tools of the groups added since that its grant allows. */
export function filterGrantedTools<T extends { name: string }>(tools: readonly T[], grant: ToolGroupGrant): T[] {
	return tools.filter((tool) => grantsTool(tool.name, grant));
}

/** Refuses a call of a tool the grant does not allow as "not found", as for a tool never registered. */
export function refuseToolNotGranted(name: unknown, grant: ToolGroupGrant): void {
	if (grantsTool(name, grant)) {
		return;
	}
	throw new Error(`Tool '${String(name)}' not found`);
}

/**
 * Removes from a server the tools of the groups added since that the grant does not allow, for an SDK transport
 * (stdio), which lists and calls the tools itself. Answers the names removed.
 */
export function restrictGrantedTools(server: McpServer, grant: ToolGroupGrant): string[] {
	const names = Object.keys(registeredToolsOf(server));
	const removed = names.filter((name) => !grantsTool(name, grant));
	for (const name of removed) {
		removeRegisteredTool(server, name);
	}
	return removed;
}
