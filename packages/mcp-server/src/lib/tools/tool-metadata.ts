import { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

/** The methods of the platform's REST routes. */
export type McpToolRouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A REST route of the platform: its method and its path under `/api`, `:name` standing for a value. */
export interface McpToolRoute {
	method: McpToolRouteMethod;
	path: string;
}

/**
 * How a writing tool shows a call before it is made: `domain`, the effects the tool computes itself; `generic`, the
 * request it would send; `none` for a tool that reads.
 */
export type McpToolPreview = 'domain' | 'generic' | 'none';

/** What the catalogue, the route check and the tool gate read of a tool. */
export interface McpToolMetadata {
	/** The group: switched by `GAUZY_MCP_TOOLS_<GROUP>`, granted by the `<group>:read` and `<group>:write` scopes. */
	group: string;
	/** Whether a call writes, sends, posts, confirms or deletes. */
	writes: boolean;
	/** The permissions the route requires of the signed-in user; none stated for a tool that predates this metadata. */
	permissions: readonly string[];
	/** The feature code that gates the route, when one does. */
	feature?: string;
	/** The route a call reaches; unknown for a tool that predates this metadata. */
	route?: McpToolRoute;
	/** Further routes a call reads before it writes, such as the current record. */
	reads?: readonly McpToolRoute[];
	preview: McpToolPreview;
	/**
	 * The route derives further records on the server (postings, generated lines, open items, sends): a generic
	 * preview does not show them, and a dry run never commits such a call from its token.
	 */
	derivedEffects: boolean;
	/** Registered before this metadata existed: derived from the tool's hints, nothing declared. */
	legacy: boolean;
	/**
	 * The arguments or the answer are private, such as a gift card's code and PIN or what people are paid: only the
	 * names of the arguments are logged, never the answer.
	 */
	privateArguments?: boolean;
}

/** What a new tool declares: the rest follows from how it is registered. */
export type McpToolDeclaration = Omit<McpToolMetadata, 'writes' | 'preview' | 'legacy'>;

/** Lower snake case: `agent_runs_get`, `post_chat_message`. */
const TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/**
 * Existing writing tools whose route derives records the request does not name: an email or an invitation sent, the run
 * going ended and the entries it overlaps cut, a key result and its goal moved to the value reported, the account of a
 * candidate, or of an employee who has none, made and welcomed by email, the approval request of a leave or of a sharing
 * filed, a leave balance charged or given back, a project's own statuses, priorities, sizes and issue types made.
 */
export const LEGACY_DERIVED_EFFECT_TOOLS: ReadonlySet<string> = new Set([
	'approve_time_off_request',
	'bulk_create_employees',
	'bulk_create_projects',
	'create_candidate',
	'create_employee',
	'create_key_result_update',
	'create_project',
	'create_time_off_request',
	'delete_time_off_request',
	'deny_time_off_request',
	'invite_organization_contact',
	'request_equipment_sharing',
	'send_invoice_email',
	'start_timer',
	'stop_timer',
	'update_candidate_status',
	'update_time_off_request'
]);

const declaredTools = new Map<string, McpToolMetadata>();

/** Whether a name follows the naming of new tools. */
export function isToolName(name: string): boolean {
	return TOOL_NAME.test(name);
}

/**
 * Records the metadata a new tool declares next to its registration. A server is built per session, so the same
 * declaration comes again and is kept; the same name declared by another group is refused, as is a name that is not
 * lower snake case.
 */
export function declareToolMetadata(name: string, metadata: McpToolMetadata): void {
	if (!isToolName(name)) {
		throw new Error(`MCP tool '${name}': a tool name is lower snake case`);
	}
	const known = declaredTools.get(name);
	const otherGroup = known !== undefined && known.group !== metadata.group;
	if (otherGroup) {
		throw new Error(`MCP tool '${name}' is declared by the group '${known.group}' already`);
	}
	declaredTools.set(name, Object.freeze({ ...metadata, permissions: Object.freeze([...metadata.permissions]) }));
}

/** The metadata a new tool declared, if it declared any. */
export function declaredToolMetadata(name: string): McpToolMetadata | undefined {
	return declaredTools.get(name);
}

/** Whether a tool declared that its arguments hold a secret, so that only their names are logged. */
export function hasPrivateArguments(name: unknown): boolean {
	if (typeof name !== 'string') {
		return false;
	}
	return declaredTools.get(name)?.privateArguments === true;
}

/** The names of the tools that declared their metadata. */
export function declaredToolNames(): string[] {
	return [...declaredTools.keys()].sort();
}

/**
 * The metadata of a tool registered before this metadata existed: it writes unless its hints say it only reads, a
 * writing one is previewed generically, and its permissions are the route's own, checked by the API at each call.
 */
export function legacyToolMetadata(
	name: string,
	annotations: ToolAnnotations | undefined,
	group: string
): McpToolMetadata {
	const writes = annotations?.readOnlyHint !== true;
	let preview: McpToolPreview = 'none';
	if (writes) {
		preview = 'generic';
	}
	return {
		group,
		writes,
		permissions: [],
		preview,
		derivedEffects: LEGACY_DERIVED_EFFECT_TOOLS.has(name),
		legacy: true
	};
}

/** The metadata of any registered tool: what it declared, else what its hints and its group say. */
export function toolMetadataOf(name: string, annotations: ToolAnnotations | undefined, group: string): McpToolMetadata {
	return declaredToolMetadata(name) ?? legacyToolMetadata(name, annotations, group);
}
