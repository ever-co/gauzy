import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAuthTools } from './auth';
import { registerTimerTools } from './timer';
import { registerProjectTools } from './projects';
import { registerTaskTools } from './tasks';
import { registerEmployeeTools } from './employees';
import { registerDailyPlanTools } from './daily-plan';
import { registerOrganizationContactTools } from './organization-contact';
import { registerTestTools } from './test-connection';
import { registerProductTools } from './products';
import { registerProductCategoryTools } from './product-categories';
import { registerInvoiceTools } from './invoices';
import { registerExpenseTools } from './expenses';
import { registerGoalTools } from './goals';
import { registerKeyResultTools } from './key-results';
import { registerDealTools } from './deals';
import { registerCandidateTools } from './candidates';
import { registerPaymentTools } from './payments';
import { registerMerchantTools } from './merchants';
import { registerIncomeTools } from './incomes';
import { registerEquipmentTools } from './equipment';
import { registerCommentTools } from './comments';
import { registerReportTools } from './reports';
import { registerTimeOffTools } from './time-off';
import { registerEmployeeAwardTools } from './employee-awards';
import { registerActivityLogTools } from './activity-logs';
import { registerWarehouseTools } from './warehouses';
import { registerPipelineTools } from './pipelines';
import { registerSkillTools } from './skills';
import { registerTaxTools } from './tax';
import { registerPurchasingTools } from './purchasing';
import { registerTimesheetTools } from './timesheets';
import { registerPayrollProcessingTools } from './payroll-processing';
import { registerPricingTools } from './pricing';
import { registerPromotionTools } from './promotions';
import { registerStockTools } from './stock';
import { registerSubscriptionTools } from './subscriptions';
import { registerAdminConsoleTools } from './admin-console';
import { registerHubstaffSyncTools } from './hubstaff-sync';
import { registerCollaborationTools } from './collaboration';
import { collaborationScopesOf } from './collaboration/scopes';
import {
	EXISTING_TOOL_GROUPS,
	ExistingToolGroupKey,
	McpToolGroup,
	McpToolGroupAccess,
	OPT_IN_TOOL_GROUPS,
	OptInToolGroupKey,
	registerToolGroup,
	toolGroupAccess
} from './tool-groups';
import { acceptLegacyPreviews } from './tool-conventions';
import { everyGroupGrant, sessionToolGroupGrant, ToolGroupGrant } from './tool-group-grants';

type RegisterGroup = (server: McpServer, sessionId?: string) => void;

/** The function that registers each group that exists today. */
const REGISTER_EXISTING_GROUP: Readonly<Record<ExistingToolGroupKey, RegisterGroup>> = {
	auth: registerAuthTools,
	timer: registerTimerTools,
	projects: registerProjectTools,
	tasks: registerTaskTools,
	employees: registerEmployeeTools,
	'daily-plans': registerDailyPlanTools,
	'organization-contacts': registerOrganizationContactTools,
	test: registerTestTools,
	products: registerProductTools,
	'product-categories': registerProductCategoryTools,
	invoices: registerInvoiceTools,
	expenses: registerExpenseTools,
	goals: registerGoalTools,
	'key-results': registerKeyResultTools,
	deals: registerDealTools,
	candidates: registerCandidateTools,
	payments: registerPaymentTools,
	merchants: registerMerchantTools,
	incomes: registerIncomeTools,
	equipment: registerEquipmentTools,
	comments: registerCommentTools,
	reports: registerReportTools,
	'time-off': registerTimeOffTools,
	'employee-awards': registerEmployeeAwardTools,
	'activity-logs': registerActivityLogTools,
	warehouses: registerWarehouseTools,
	pipelines: registerPipelineTools,
	skills: registerSkillTools
};

/** The function that registers each group added since, off unless switched on. */
const REGISTER_OPT_IN_GROUP: Readonly<Record<OptInToolGroupKey, RegisterGroup>> = {
	tax: registerTaxTools,
	purchasing: registerPurchasingTools,
	timesheets: registerTimesheetTools,
	payroll: registerPayrollProcessingTools,
	pricing: registerPricingTools,
	promotions: registerPromotionTools,
	stock: registerStockTools,
	subscriptions: registerSubscriptionTools,
	'admin-console': registerAdminConsoleTools,
	'hubstaff-sync': registerHubstaffSyncTools
};

/**
 * The scopes the groups are granted under: a server made for one session registers under that session's scopes, the
 * shared server (no session) registers every enabled group and leaves each request to its transport.
 */
function sessionScopesOf(sessionId: string | undefined): ReadonlySet<string> | undefined {
	if (sessionId === undefined) {
		return undefined;
	}
	return collaborationScopesOf(sessionId);
}

/**
 * What a server registers of the groups added since: a server made for one session what that session's scope list
 * grants (see {@link sessionToolGroupGrant}); the shared server (no session) every group, its transports checking
 * each request.
 */
function addedGroupGrantOf(sessionId: string | undefined): ToolGroupGrant {
	if (sessionId === undefined) {
		return everyGroupGrant;
	}
	return sessionToolGroupGrant(sessionId);
}

/**
 * Registers each group the deployment enables, under what `accessOf` allows the session for it. Its writing tools that
 * predate the write conventions accept `preview` from here on.
 */
function registerGroups<K extends string>(
	server: McpServer,
	groups: ReadonlyArray<McpToolGroup & { key: K }>,
	registerOf: Readonly<Record<K, RegisterGroup>>,
	accessOf: (group: McpToolGroup) => McpToolGroupAccess,
	sessionId: string | undefined
): void {
	for (const group of groups) {
		const access = accessOf(group);
		const register = (target: McpServer) => registerOf[group.key](target, sessionId);
		const names = registerToolGroup(server, group, register, access);
		acceptLegacyPreviews(server, group.key, names);
	}
}

/**
 * Register every MCP tool module on the given server.
 * Shared by production server bootstrap and schema regression tests.
 */
export function registerAllMcpTools(server: McpServer, sessionId?: string): void {
	// The groups that exist today: each on unless its switch (GAUZY_MCP_TOOLS_<GROUP>) is exactly `false`, and all of
	// them for a session whose scopes name none of their `<group>:read|write` scopes.
	const scopes = sessionScopesOf(sessionId);
	const existingAccessOf = (group: McpToolGroup) => toolGroupAccess(group, scopes, EXISTING_TOOL_GROUPS);
	registerGroups(server, EXISTING_TOOL_GROUPS, REGISTER_EXISTING_GROUP, existingAccessOf, sessionId);
	// The collaboration groups (chat, docs, inbox): each enabled per deployment, each under the session's scopes.
	registerCollaborationTools(server, sessionId);
	// The groups added since: each registered only once its switch is exactly `true`, for a session as its configured
	// scope list grants them (a list naming none of their scopes, none). The groups of today are granted as before.
	registerGroups(server, OPT_IN_TOOL_GROUPS, REGISTER_OPT_IN_GROUP, addedGroupGrantOf(sessionId), sessionId);
}
