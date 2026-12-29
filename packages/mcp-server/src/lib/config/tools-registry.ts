/**
 * Central registry of all available MCP tools
 * This file serves as the single source of truth for tool definitions
 * and can be imported wherever tool information is needed.
 */
import { TOOL_ROUTE_FAILURES } from './tool-route-availability';

/** The existing tools whose routes the route check did not find, each with why. */
export type ToolRouteFailures = typeof TOOL_ROUTE_FAILURES;

export interface ToolRegistry {
	[category: string]: string[];
}

/**
 * Complete registry of all available tools organized by category
 */
export const TOOLS_REGISTRY: ToolRegistry = {
	authentication: ['login', 'logout', 'get_auth_status', 'refresh_auth_token', 'auto_login'],
	employees: [
		'get_employees',
		'get_employee_count',
		'get_employees_pagination',
		'get_working_employees',
		'get_working_employees_count',
		'get_organization_members',
		'get_employee',
		'get_employee_statistics',
		'get_current_employee',
		'create_employee',
		'update_employee',
		'update_employee_profile',
		'soft_delete_employee',
		'restore_employee',
		'bulk_create_employees'
	],
	tasks: [
		'get_tasks',
		'get_task_count',
		'get_tasks_pagination',
		'get_tasks_by_employee',
		'get_my_tasks',
		'get_team_tasks',
		'create_task',
		'get_task',
		'update_task',
		'delete_task',
		'bulk_create_tasks',
		'bulk_update_tasks',
		'bulk_delete_tasks',
		'get_task_statistics',
		'assign_task_to_employee',
		'unassign_task_from_employee'
	],
	projects: [
		'get_projects',
		'get_project_count',
		'get_projects_pagination',
		'get_projects_by_employee',
		'get_my_projects',
		'get_project',
		'create_project',
		'update_project',
		'delete_project',
		'bulk_create_projects',
		'bulk_update_projects',
		'bulk_delete_projects',
		'get_project_statistics',
		'assign_project_to_employee',
		'unassign_project_from_employee'
	],
	dailyPlans: [
		'get_daily_plans',
		'get_my_daily_plans',
		'get_team_daily_plans',
		'get_employee_daily_plans',
		'get_daily_plans_for_task',
		'get_daily_plan',
		'create_daily_plan',
		'update_daily_plan',
		'delete_daily_plan',
		'add_task_to_daily_plan',
		'remove_task_from_daily_plan',
		'remove_task_from_many_daily_plans',
		'get_daily_plan_count',
		'get_daily_plan_statistics',
		'bulk_create_daily_plans',
		'bulk_update_daily_plans',
		'bulk_delete_daily_plans'
	],
	organizationContacts: [
		'get_organization_contacts',
		'get_organization_contact_count',
		'get_organization_contacts_pagination',
		'get_organization_contacts_by_employee',
		'get_organization_contact',
		'create_organization_contact',
		'update_organization_contact',
		'update_organization_contact_by_employee',
		'delete_organization_contact',
		'bulk_create_organization_contacts',
		'bulk_update_organization_contacts',
		'bulk_delete_organization_contacts',
		'get_organization_contact_statistics',
		'assign_contact_to_employee',
		'unassign_contact_from_employee',
		'get_contact_projects',
		'invite_organization_contact'
	],
	timer: ['timer_status', 'start_timer', 'stop_timer'],
	// The collaboration groups: registered only where enabled (GAUZY_MCP_TOOLS_CHAT / _DOCS / _INBOX) and scoped per session.
	chat: ['list_chat_conversations', 'list_chat_messages', 'get_chat_thread', 'search_chat_messages', 'post_chat_message', 'mark_chat_conversation_read'],
	docs: ['list_pages', 'get_page', 'search_pages', 'create_page', 'update_page_markdown'],
	inbox: ['list_inbox_items', 'get_inbox_counts', 'set_inbox_item_state'],
	// The purchasing group: registered only where enabled (GAUZY_MCP_TOOLS_PURCHASING=true).
	purchasing: [
		'purchasing_order_status',
		'purchasing_list_vendor_terms',
		'purchasing_get_vendor_term',
		'purchasing_send_order',
		'purchasing_record_receipt'
	],
	// The timesheets group: registered only where enabled (GAUZY_MCP_TOOLS_TIMESHEETS=true).
	timesheets: ['timesheets_list', 'timesheets_get'],
	// The payroll group: registered only where enabled (GAUZY_MCP_TOOLS_PAYROLL=true).
	payroll: ['payroll_register_runs_list', 'payroll_register_run_get', 'payroll_register_summary'],
	// The pricing and promotions groups: registered only where enabled (GAUZY_MCP_TOOLS_PRICING / _PROMOTIONS=true).
	pricing: ['simulate_price_list'],
	promotions: ['list_promotions', 'validate_coupon', 'get_gift_card_balance'],
	// The stock group: registered only where enabled (GAUZY_MCP_TOOLS_STOCK=true).
	stock: [
		'get_stock_availability',
		'find_item_locations',
		'list_stock_movements',
		'list_stock_transfers',
		'get_stock_transfer',
		'list_stock_adjustments',
		'list_stock_reservations',
		'list_stock_alerts',
		'list_stock_counts',
		'get_stock_count'
	],
	// The subscriptions group: registered only where enabled (GAUZY_MCP_TOOLS_SUBSCRIPTIONS=true).
	subscriptions: [
		'subscription_plans_list',
		'subscriptions_search',
		'subscriptions_get',
		'subscription_billings_list',
		'subscriptions_create',
		'subscriptions_billing_run'
	],
	// The administration console group: registered only where enabled (GAUZY_MCP_TOOLS_ADMIN_CONSOLE=true).
	adminConsole: [
		'admin_jobs_list',
		'admin_job_get',
		'admin_job_runs',
		'admin_job_run_now',
		'admin_job_control',
		'admin_dead_letters',
		'admin_dead_letter_get',
		'admin_dead_letter_replay',
		'admin_dead_letter_discard',
		'admin_workers',
		'admin_queues',
		'admin_plugins',
		'admin_settings_hub',
		'admin_deployment_switches',
		'admin_installation_settings',
		'admin_installation_settings_update'
	],
	// The Hubstaff sync group: registered only where enabled (GAUZY_MCP_TOOLS_HUBSTAFF_SYNC=true).
	hubstaffSync: ['hubstaff_sync_start', 'hubstaff_sync_list_runs', 'hubstaff_sync_get_run'],
	test: ['test_api_connection', 'get_server_info', 'test_mcp_capabilities']
};

/**
 * Get all tools in a specific category
 */
export const getToolsByCategory = (category: string): string[] => {
	return TOOLS_REGISTRY[category] || [];
};

/**
 * Get all available categories
 */
export const getToolCategories = (): string[] => {
	return Object.keys(TOOLS_REGISTRY);
};

/**
 * The registry with only the tools `isOffered` accepts, such as the ones a caller can call. A category left without a
 * tool is left out.
 */
export const getOfferedTools = (isOffered: (toolName: string) => boolean): ToolRegistry => {
	const offered: ToolRegistry = {};
	for (const [category, tools] of Object.entries(TOOLS_REGISTRY)) {
		const kept = tools.filter(isOffered);
		if (kept.length > 0) {
			offered[category] = kept;
		}
	}
	return offered;
};

/**
 * Get tool counts by category
 */
export const getToolCounts = (registry: ToolRegistry = TOOLS_REGISTRY): Record<string, number> => {
	return Object.keys(registry).reduce((counts, category) => {
		counts[category] = registry[category].length;
		return counts;
	}, {} as Record<string, number>);
};

/**
 * Get total number of tools across all categories
 */
export const getTotalToolCount = (registry: ToolRegistry = TOOLS_REGISTRY): number => {
	return Object.values(registry).reduce((sum, categoryTools) => sum + categoryTools.length, 0);
};

/**
 * Check if a tool exists in the registry
 */
export const isToolRegistered = (toolName: string): boolean => {
	return Object.values(TOOLS_REGISTRY).some((tools) => tools.includes(toolName));
};

/**
 * Get the category of a specific tool
 */
export const getToolCategory = (toolName: string): string | null => {
	for (const [category, tools] of Object.entries(TOOLS_REGISTRY)) {
		if (tools.includes(toolName)) {
			return category;
		}
	}
	return null;
};

/**
 * Get all tools as a flat array
 */
export const getAllTools = (): string[] => {
	return Object.values(TOOLS_REGISTRY).flat();
};

/** Why the route check did not find the routes of an existing tool; nothing when it found them. */
export const toolRouteFailures = (
	toolName: string,
	failures: ToolRouteFailures = TOOL_ROUTE_FAILURES
): readonly string[] => {
	if (!Object.prototype.hasOwnProperty.call(failures, toolName)) {
		return [];
	}
	return failures[toolName];
};

/** Whether the route check found the routes a tool calls. */
export const isToolRouteAvailable = (toolName: string, failures: ToolRouteFailures = TOOL_ROUTE_FAILURES): boolean => {
	return toolRouteFailures(toolName, failures).length === 0;
};

/**
 * Whether agents are offered a tool: every tool, except one whose routes the check did not find where the tenant
 * turned `ai.mcp.hideFailingTools` on. MCP clients are offered every registered tool either way.
 */
export const isToolOfferedToAgents = (
	toolName: string,
	settings: { hideFailingTools: boolean },
	failures: ToolRouteFailures = TOOL_ROUTE_FAILURES
): boolean => {
	if (!settings.hideFailingTools) {
		return true;
	}
	return isToolRouteAvailable(toolName, failures);
};
