import { AI_AGENT_LIMITS } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The settings the plugin declares. */
export const AI_AGENTS_SETTING_KEYS = {
	/** Entries are `<recordType>` for a whole record type or `<recordType>.<field>` for one field. */
	MASKED_FIELDS: 'ai.maskedFields',
	WEB_TOOLS_ENABLED: 'ai.webToolsEnabled',
	CONFIRMATION_EXPIRY_HOURS: 'ai.confirmationExpiryHours',
	MCP_ENABLED: 'ai.mcp.enabled',
	MCP_SERVER_NAME: 'ai.mcp.serverName',
	MCP_INSTRUCTIONS: 'ai.mcp.instructions',
	MCP_GROUPS: 'ai.mcp.groups',
	MCP_PREVIEW_BY_DEFAULT: 'ai.mcp.previewByDefault',
	MCP_HIDE_FAILING_TOOLS: 'ai.mcp.hideFailingTools'
} as const;

export type AiAgentsSettingKey = (typeof AI_AGENTS_SETTING_KEYS)[keyof typeof AI_AGENTS_SETTING_KEYS];

const KEYS = AI_AGENTS_SETTING_KEYS;

/**
 * The settings this plugin declares, resolved through the platform settings store: the organization's value, else the
 * tenant's, else the default here. Each `ai.mcp.*` default keeps what the MCP server does today: access stays on, the
 * server keeps its own name, instructions and tool groups, and existing tools write as they do now.
 */
export const AI_AGENTS_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: KEYS.MASKED_FIELDS,
		type: 'string[]',
		scope: 'ORGANIZATION',
		description:
			'Record types and fields removed before an AI model reads anything, as recordType or recordType.field.'
	},
	{
		key: KEYS.WEB_TOOLS_ENABLED,
		type: 'boolean',
		default: true,
		scope: 'ORGANIZATION',
		description: 'Let agents that have the web tools search the web and read web pages.'
	},
	{
		key: KEYS.CONFIRMATION_EXPIRY_HOURS,
		type: 'number',
		default: AI_AGENT_LIMITS.confirmationExpiryHours,
		scope: 'ORGANIZATION',
		description: 'How long an agent waits for a confirmation or an answer, in hours, before its run expires.'
	},
	{
		key: KEYS.MCP_ENABLED,
		type: 'boolean',
		default: true,
		scope: 'ORGANIZATION',
		description: 'Let MCP clients connect.'
	},
	{
		key: KEYS.MCP_SERVER_NAME,
		type: 'string',
		scope: 'ORGANIZATION',
		description: "The name MCP clients see. Empty keeps the server's own."
	},
	{
		key: KEYS.MCP_INSTRUCTIONS,
		type: 'string',
		scope: 'ORGANIZATION',
		description: 'Instructions every MCP client receives when it connects. Empty adds none.'
	},
	{
		key: KEYS.MCP_GROUPS,
		type: 'string[]',
		scope: 'ORGANIZATION',
		description: 'The tool groups offered to MCP clients. Empty keeps the groups offered today.'
	},
	{
		key: KEYS.MCP_PREVIEW_BY_DEFAULT,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Answer a writing MCP tool with a preview unless the call asks to commit.'
	},
	{
		key: KEYS.MCP_HIDE_FAILING_TOOLS,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Keep tools whose route check failed out of the tools offered to agents.'
	}
];
