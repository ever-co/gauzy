import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * Carries a permission value this plugin declares.
 *
 * The platform's permission catalogue is a closed enumeration this package must not edit: a contributed value is
 * unioned into it at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param value The permission value.
 * @returns The value in the shape the guard reads its metadata in.
 */
function permission(value: string): PermissionsEnum {
	return value as PermissionsEnum;
}

/**
 * The permissions the plugin's routes are guarded with. The assistant and the AI provider settings keep their own,
 * `AI_CHAT_ACCESS` and `AI_CHAT_SETTINGS`, which the plugin reuses.
 */
export const AiAgentsPermissions = {
	AI_AGENT_USE: permission('AI_AGENT_USE'),
	AI_AGENT_MANAGE: permission('AI_AGENT_MANAGE'),
	AI_AGENT_PUBLISH: permission('AI_AGENT_PUBLISH'),
	AI_KNOWLEDGE_MANAGE: permission('AI_KNOWLEDGE_MANAGE'),
	AI_RUN_AUDIT: permission('AI_RUN_AUDIT'),
	AI_EVALUATION_MANAGE: permission('AI_EVALUATION_MANAGE'),
	AI_BUDGET_MANAGE: permission('AI_BUDGET_MANAGE'),
	AI_MCP_SETTINGS_MANAGE: permission('AI_MCP_SETTINGS_MANAGE')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const ADMINISTRATORS_AND_MANAGERS: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER];
const EMPLOYEES_AND_ABOVE: string[] = [...ADMINISTRATORS_AND_MANAGERS, RolesEnum.EMPLOYEE];

/** One administration permission, granted to administrators. */
function administration(value: PermissionsEnum, label: string, description: string): PluginPermissionContribution {
	return { value, label, group: 'ADMINISTRATION', description, defaultFor: ADMINISTRATORS };
}

/**
 * The catalogue entries this plugin contributes, with their default grants. A `defaultFor` role receives the
 * permission when a tenant is provisioned; an existing tenant receives it from the grant step that ships with the
 * first route reading it.
 */
export const AI_AGENTS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: AiAgentsPermissions.AI_AGENT_USE,
		label: 'Use AI agents',
		group: 'GENERAL',
		description: 'Chat with the agents shared with you, run them on records and answer what they ask.',
		defaultFor: EMPLOYEES_AND_ABOVE
	},
	{
		value: AiAgentsPermissions.AI_AGENT_MANAGE,
		label: 'Manage AI agents',
		group: 'GENERAL',
		description: 'Define agents, their instructions, tools, skills, triggers and who may use them.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	administration(
		AiAgentsPermissions.AI_AGENT_PUBLISH,
		'Publish AI agents',
		'Publish, roll back, pause and archive agents, and set whom an agent acts as.'
	),
	{
		value: AiAgentsPermissions.AI_KNOWLEDGE_MANAGE,
		label: 'Manage AI knowledge',
		group: 'GENERAL',
		description: 'Create knowledge bases for agents and choose the documents, records and pages in them.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	administration(
		AiAgentsPermissions.AI_RUN_AUDIT,
		'Audit AI runs',
		'Search the runs of every user, open their full trace, export the list and cancel a run.'
	),
	administration(
		AiAgentsPermissions.AI_EVALUATION_MANAGE,
		'Manage AI evaluation',
		'Build the evaluation suites of agents from past runs and written cases, and run them.'
	),
	administration(
		AiAgentsPermissions.AI_BUDGET_MANAGE,
		'Manage AI budgets',
		'Set model prices and monthly caps, and read the AI usage of the organization.'
	),
	administration(
		AiAgentsPermissions.AI_MCP_SETTINGS_MANAGE,
		'Manage MCP access',
		'Switch MCP access for the tenant, name the server, write its instructions and choose the tool groups.'
	)
];
