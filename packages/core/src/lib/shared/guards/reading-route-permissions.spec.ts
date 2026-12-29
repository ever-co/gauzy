import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

/**
 * Every GET route of core and the plugins that states no permission is named here, with a reason.
 *
 * `PermissionGuard.canActivate()` answers `true` when a route carries no permission metadata, so a read that
 * forgets `@Permissions(...)` is served to every signed-in member of the tenant, VIEWER and CANDIDATE included.
 * `CrudController` and `CrudFactory` declare four reads with no guard and no permission (`GET /count`,
 * `GET /pagination`, `GET /` and `GET /:id`), and Nest exposes them on EVERY subclass that does not override them.
 *
 * `mutating-route-permissions.spec.ts` holds the writes to the same rule. This suite covers the reads: it parses the
 * controllers' sources, for the reason given there, and fails when a new read has no permission and is on neither
 * list below.
 *
 * A route counts as GATED when the permission metadata `PermissionGuard` resolves is non-empty (the handler's, else
 * the class's), or when it is opened another way on purpose: `@Public()`, or `@Roles()` with a `RoleGuard` in its
 * chain. That a stated permission is really checked is what `declared-permissions-enforced.spec.ts` asserts.
 *
 *   - `DELIBERATELY_OPEN`: reviewed, and open by design. The reason says what bounds the answer.
 *   - `AWAITING_TRIAGE`: the inventory of 2026-12-28. Any member of the tenant reaches these routes and nobody has
 *     decided yet whether that is right. A route leaves this list when it gets a permission, or moves to the list
 *     above with a reason. Nothing may be ADDED here.
 */

const DELIBERATELY_OPEN: ReadonlyArray<string> = Object.freeze([
	// SharedEntityController: the tenant's share links. A row says which record is shared and which of its fields, never
	// what they hold: the token that opens the link, and its hashes, are answered to its author or an ALL_ORG_EDIT holder
	// only (shared-entity.service.ts withTokenForManager), and no caller may filter, sort or select on them
	// (caller-restricted-columns.config.ts)
	'SharedEntityController.findAll',
	'SharedEntityController.findById',
	'SharedEntityController.getCount',
	'SharedEntityController.pagination',
	// EmbedSiteGrantController: the caller's own site grants, without tokens. With an organizationId it answers every
	// member's, and then asks for ALL_ORG_EDIT (embed-site-grant.service.ts listGrants)
	'EmbedSiteGrantController.grants',
	// PerformanceSetupController (performance-reviews plugin): the focus areas, criteria and rating scales that forms,
	// goals and reviews show to every member. PerformanceScopeService refuses an organization the caller is not in
	'PerformanceSetupController.getCriterion',
	'PerformanceSetupController.getFocusArea',
	'PerformanceSetupController.getScale',
	'PerformanceSetupController.listCriteria',
	'PerformanceSetupController.listFocusAreas',
	'PerformanceSetupController.listScales',
	// BillingController: whether this deployment sells plans, and in live or test mode. Nothing of a tenant's
	'BillingController.config',
	// WakatimeController (integration-wakatime plugin): own heartbeats: WakatimeService sums the heartbeats of the
	// caller's employee only, and refuses a caller with no employee (wakatime.service.ts getSummaries)
	'WakatimeController.getData',
	// EverConnectHealthController (ever-connect plugin): one boolean, whether this installation is connected, which the
	// Ever Teams web app asks for any signed-in person; no record, account or address is in the answer
	'EverConnectHealthController.health',
	// EverConnectLauncherController (ever-connect plugin): the header's App Launcher, for the caller only. config says
	// whether the caller has an Ever ID session; apps refuses an organization the caller is not an active member of
	// (ever-connect-request.ts organizationScope) and reads the rest with the caller's own delegated token. A third-party
	// app's token and an API token session are refused (launcher-first-party.guard.ts)
	'EverConnectLauncherController.apps',
	'EverConnectLauncherController.config',
	// AuthController: the caller's own role and permissions, answered yes or no, and the accounts that share the caller's
	// address, which needs a first-party session and a confirmed address (auth.service.ts getUserWorkspaces)
	'AuthController.getUserWorkspaces',
	'AuthController.hasPermissions',
	'AuthController.hasRole',
	// EmailVerificationController: whether the caller's own address is confirmed, and whether a link went out to it
	'EmailVerificationController.getVerificationStatus',
	// TwoFactorController: the caller's own state, and whether an organization of the caller's tenant requires it
	'TwoFactorController.status',
	// UserApiTokenController: whether the server has API tokens on, and the caller's own tokens without their secrets
	// (user-api-token.service.ts listOwn)
	'UserApiTokenController.config',
	'UserApiTokenController.list',
	// UserSessionController: the caller's own sessions (user-session.service.ts listOwn)
	'UserSessionController.list',
	// InviteController: the invitations sent to the caller's own address, as an id, an expiry and team names, never the
	// token or the code; those of another workspace only once the address is confirmed (invite.service.ts
	// getCurrentUserInvites)
	'InviteController.getCurrentUserInvites',
	// RolePermissionController: the permissions of the caller's own role, which every client reads to draw its menu
	'RolePermissionController.findMePermissions',
	// TenantUiPreferencesController: which web interface the tenant prefers, needed to render the first page
	'TenantUiPreferencesController.getUiPreferences',
	// TenantController: the caller's own tenant, by the credential's tenant id and with no relation: its name, logo,
	// standard hours and the opaque id it bills through, which opens nothing by itself. The route takes no parameter
	'TenantController.findById',
	// TermsAcceptanceController: the published documents the caller has not accepted yet; everyone has to be told, also
	// under a role that may not edit its own profile
	'TermsAcceptanceController.getPendingDocuments',
	// UserController: the caller's own account, found by the id of the credential; relations go through the check of
	// every CRUD read (crud.service.ts assertRelationsPermitted)
	'UserController.findMe',
	// AuthZitadelController (auth-zitadel plugin): the Ever ID links of the caller's own account
	'AuthZitadelController.identities',
	// UserOrganizationController: the memberships of the tenant. The organization switcher reads the caller's own, and the
	// people pickers name colleagues: without ORG_USERS_VIEW or ORG_USERS_EDIT the account of somebody else's membership
	// is kept to its name, email and picture (user-organization/member-directory-view.ts)
	'UserOrganizationController.findAll',
	'UserOrganizationController.findById',
	'UserOrganizationController.findOrganizationCount',
	'UserOrganizationController.getCount',
	'UserOrganizationController.pagination',
	// ReportController, ReportCategoryController: the platform's own list of reports, the same for every tenant, and which of
	// them the caller's organization shows in its menu. Every screen draws that menu. No relation, filter or sort of these
	// reads leaves the catalogue (report-catalogue-scope.ts)
	'ReportCategoryController.findAll',
	'ReportController.findAllReports',
	'ReportController.getMenuItems',
	// ActivityLogController: a member reads the entries of their own employee; a caller with no employee record reads
	// those of the kinds of record their grants read (activity-log/activity-log-read-access.ts), and time entries are
	// read through the time log routes only
	'ActivityLogController.getActivityLogs',
	// IssueTypeController, TaskPriorityController, TaskRelatedIssueTypeController, TaskSizeController, TaskStatusController,
	// TaskVersionController, TaskMetadataBootstrapController: names, colors and icons that every task screen, the desktop
	// timer and the mobile app draw a task with. What such a row belongs to asks for its own permission
	// (task-row-sensitive-relations.config.ts)
	'IssueTypeController.findAll',
	'IssueTypeController.findAllIssueTypes',
	'IssueTypeController.findById',
	'IssueTypeController.getCount',
	'IssueTypeController.pagination',
	'TaskMetadataBootstrapController.bootstrap',
	'TaskPriorityController.fetchAll',
	'TaskPriorityController.findAll',
	'TaskPriorityController.findById',
	'TaskPriorityController.getCount',
	'TaskPriorityController.pagination',
	'TaskRelatedIssueTypeController.findAll',
	'TaskRelatedIssueTypeController.findById',
	'TaskRelatedIssueTypeController.findTaskRelatedIssueType',
	'TaskRelatedIssueTypeController.getCount',
	'TaskRelatedIssueTypeController.pagination',
	'TaskSizeController.fetchAll',
	'TaskSizeController.findAll',
	'TaskSizeController.findById',
	'TaskSizeController.getCount',
	'TaskSizeController.pagination',
	'TaskStatusController.findAll',
	'TaskStatusController.findById',
	'TaskStatusController.findTaskStatuses',
	'TaskStatusController.getCount',
	'TaskStatusController.pagination',
	'TaskVersionController.findAll',
	'TaskVersionController.findById',
	'TaskVersionController.findTaskVersions',
	'TaskVersionController.getCount',
	'TaskVersionController.pagination',
	// TaskViewController: saved filters, shared or the caller's own; another member's personal view is not found
	// (view.service.ts). The tasks of a view ask for a task read permission (tasksOf)
	'TaskViewController.findAll',
	'TaskViewController.findById',
	'TaskViewController.getCount',
	'TaskViewController.pagination',
	// PollController: a poll is read by whoever may read the record that hosts it. The host type's registered policy decides,
	// and a type without one answers 404 (poll.service.ts hostOrFail)
	'PollController.findByHost',
	'PollController.findOne',
	// ProfileActivityController: the caller's own numbers, or those of someone whose profile the caller may see, else 403
	// (statistic.service.ts assertProfileActivityAccess)
	'ProfileActivityController.getProfileActivity',
	// MentionController: the mentions of the caller's own employee, or those a caller with no employee record recorded; every one
	// for an administrator or a CHANGE_SELECTED_EMPLOYEE holder (mention.service.ts findConditionsWithoutOwnEmployee)
	'MentionController.findAll',
	'MentionController.findById',
	'MentionController.getCount',
	'MentionController.pagination',
	// ResourceLinkController: the links of the caller's own employee, or those a caller with no employee record recorded; every one
	// for an administrator or a CHANGE_SELECTED_EMPLOYEE holder (resource-link.service.ts findConditionsWithoutOwnEmployee)
	'ResourceLinkController.findAll',
	'ResourceLinkController.findById',
	'ResourceLinkController.getCount',
	'ResourceLinkController.pagination',
	// EntitySubscriptionController: the subscriptions of the caller's own employee, or those a caller with no employee record recorded; every one
	// for an administrator or a CHANGE_SELECTED_EMPLOYEE holder (entity-subscription.service.ts findConditionsWithoutOwnEmployee)
	'EntitySubscriptionController.findAll',
	'EntitySubscriptionController.findById',
	'EntitySubscriptionController.getCount',
	'EntitySubscriptionController.pagination',
	// ReactionController: the reactions of the caller's own employee, none for a caller with no employee record, never a
	// chat message's (reaction.service.ts). findCommentReactions answers counts and names on comments the caller may read
	'ReactionController.findAll',
	'ReactionController.findById',
	'ReactionController.findCommentReactions',
	'ReactionController.getCount',
	'ReactionController.pagination',
	// Appointments: the invitations, slots and appointments of the caller's own employee, none for a caller with no employee
	// record; everyone's for a CHANGE_SELECTED_EMPLOYEE holder (findConditionsWithoutOwnEmployee of each service)
	'AppointmentEmployeesController.findAll',
	'AppointmentEmployeesController.findByAppointmentId',
	'AppointmentEmployeesController.findById',
	'AppointmentEmployeesController.findEmployeeAppointments',
	'AppointmentEmployeesController.getCount',
	'AppointmentEmployeesController.pagination',
	'AvailabilitySlotsController.findAll',
	'AvailabilitySlotsController.findById',
	'AvailabilitySlotsController.getCount',
	'AvailabilitySlotsController.pagination',
	'EmployeeAppointmentController.decodeToken',
	'EmployeeAppointmentController.findAll',
	'EmployeeAppointmentController.findById',
	'EmployeeAppointmentController.findInvitations',
	'EmployeeAppointmentController.getCount',
	'EmployeeAppointmentController.pagination',
	'EmployeeAppointmentController.signAppointment',
	// A member's own records: the caller's own settings, notifications, visits and favorites, no one's for a caller
	// with no employee record. A favorite with client, candidate or money data asks for its record's permission (FAVORITE_DETAILS)
	'EmployeeSettingController.findAll',
	'EmployeeSettingController.findById',
	'EmployeeSettingController.getCount',
	'EmployeeSettingController.pagination',
	'EmployeeNotificationSettingController.findAll',
	'EmployeeNotificationSettingController.findById',
	'EmployeeNotificationSettingController.getCount',
	'EmployeeNotificationSettingController.pagination',
	'EmployeeNotificationController.findAll',
	'EmployeeNotificationController.findById',
	'EmployeeNotificationController.getCount',
	'EmployeeNotificationController.pagination',
	'EmployeeRecentVisitController.getEmployeeRecentVisits',
	'FavoriteController.findAll',
	'FavoriteController.findById',
	'FavoriteController.findFavoritesByEmployee',
	'FavoriteController.getCount',
	'FavoriteController.getFavoriteDetails',
	'FavoriteController.pagination',
	// CommentController: the comments of a record the caller may read; a record they may not read answers 404 (comment.service.ts)
	'CommentController.findAll',
	'CommentController.findById',
	'CommentController.getCount',
	'CommentController.pagination',
	// CustomEmojiController: the emojis of an organization the caller belongs to, else 403 (custom-emoji.service.ts)
	'CustomEmojiController.findAll',
	'CustomEmojiController.findOne',
	// EmployeeController: findById answers the caller's own record; a CHANGE_SELECTED_EMPLOYEE holder names another, whose pay asks for its own
	// permission. findPayRate answers the employee and the rate editors, else 403 (employee.service.ts)
	'EmployeeController.findById',
	'EmployeeController.findPayRate',
	// OrganizationController: every client reads its organization at start; what is reached from it asks for its own permission
	// (organization-sensitive-relations.config.ts)
	'OrganizationController.findById',
	// OrganizationProjectController: findRates answers administrators and the flagged managers of the project, else 403
	// (organization-project-rate.service.ts assertMayManageRates)
	'OrganizationProjectController.findRates',
	// Lists of names: what the forms and filters of every member offer; the people, clients and money linked to them ask for
	// their own permission (tracked-data-sensitive-relations.config.ts)
	'OrganizationVendorController.findAll',
	'OrganizationVendorController.findById',
	'OrganizationVendorController.getCount',
	'OrganizationVendorController.pagination',
	'OrganizationPositionController.findAll',
	'OrganizationPositionController.findById',
	'OrganizationPositionController.getCount',
	'OrganizationPositionController.pagination',
	'OrganizationEmploymentTypeController.findAll',
	'OrganizationEmploymentTypeController.findById',
	'OrganizationEmploymentTypeController.getCount',
	'OrganizationEmploymentTypeController.pagination',
	'OrganizationDepartmentController.findAll',
	'OrganizationDepartmentController.findByEmployee',
	'OrganizationDepartmentController.findById',
	'OrganizationDepartmentController.getCount',
	'EmployeeLevelController.findAll',
	'EmployeeLevelController.findById',
	'EmployeeLevelController.getCount',
	'EmployeeLevelController.pagination',
	'OrganizationAwardController.findAll',
	'OrganizationAwardController.findById',
	'OrganizationAwardController.getCount',
	'OrganizationAwardController.pagination',
	'OrganizationLanguageController.findAll',
	'OrganizationLanguageController.findById',
	'OrganizationLanguageController.getCount',
	'OrganizationLanguageController.pagination',
	'SkillController.findAll',
	'SkillController.findById',
	'SkillController.findByName',
	'SkillController.getCount',
	'SkillController.pagination',
	'TagController.findAll',
	'TagController.findById',
	'TagController.findTagsByLevel',
	'TagController.getCount',
	'TagController.pagination',
	'TagTypeController.findById',
	'TagTypeController.pagination',
	'EventTypeController.findAll',
	'EventTypeController.findById',
	'EventTypeController.getCount',
	'EventTypeController.pagination',
	// OrganizationDocumentController: the time-off dialog of every member offers the organization's request forms
	'OrganizationDocumentController.findAll',
	'OrganizationDocumentController.findById',
	'OrganizationDocumentController.getCount',
	'OrganizationDocumentController.pagination',
	// Goals: the goals page is open to every member of the organization; the people and initiatives linked to a goal ask for
	// their own permission (tracked-data-sensitive-relations.config.ts)
	'GoalController.findAll',
	'GoalController.findById',
	'GoalController.getCount',
	'GoalController.pagination',
	'GoalGeneralSettingController.findAll',
	'GoalGeneralSettingController.findById',
	'GoalGeneralSettingController.getCount',
	'GoalGeneralSettingController.pagination',
	'GoalKpiController.findAll',
	'GoalKpiController.findById',
	'GoalKpiController.getCount',
	'GoalKpiController.pagination',
	'GoalKpiTemplateController.findAll',
	'GoalKpiTemplateController.findById',
	'GoalKpiTemplateController.getCount',
	'GoalKpiTemplateController.pagination',
	'GoalTemplateController.findAll',
	'GoalTemplateController.findById',
	'GoalTemplateController.getCount',
	'GoalTemplateController.pagination',
	'GoalTimeFrameController.findAll',
	'GoalTimeFrameController.findById',
	'GoalTimeFrameController.getByName',
	'GoalTimeFrameController.getCount',
	'GoalTimeFrameController.pagination',
	'KeyResultController.findAll',
	'KeyResultController.findById',
	'KeyResultController.getAll',
	'KeyResultController.getCount',
	'KeyResultController.pagination',
	'KeyResultUpdateController.findAll',
	'KeyResultUpdateController.findById',
	'KeyResultUpdateController.getAll',
	'KeyResultUpdateController.getCount',
	'KeyResultUpdateController.pagination',
	'KeyresultTemplateController.findAll',
	'KeyresultTemplateController.findById',
	'KeyresultTemplateController.getCount',
	'KeyresultTemplateController.pagination',
	// SettingsHubController (admin-console plugin): the names of the settings pages the caller may open, no value of one
	// (settings-hub.service.ts find)
	'SettingsHubController.find',
	// ChangelogController (changelog plugin): the notes of the platform's releases, which the plugin serves without a sign-in
	// too; a page and a count read the entry's own columns only (changelog.service.ts)
	'ChangelogController.findAll',
	'ChangelogController.findById',
	'ChangelogController.getCount',
	'ChangelogController.pagination',
	// Help center (knowledge-base plugin): written for every member, whose menu has the page; the rows of the caller's
	// organizations only (knowledge-base-crud.service.ts)
	'HelpCenterArticleVersionController.findAll',
	'HelpCenterArticleVersionController.findById',
	'HelpCenterArticleVersionController.getCount',
	'HelpCenterArticleVersionController.pagination',
	'HelpCenterArticleController.findAll',
	'HelpCenterArticleController.findByCategoryId',
	'HelpCenterArticleController.findById',
	'HelpCenterArticleController.findByProjectId',
	'HelpCenterArticleController.getCount',
	'HelpCenterArticleController.getDescription',
	'HelpCenterArticleController.pagination',
	'HelpCenterAuthorController.findAll',
	'HelpCenterAuthorController.findByArticleId',
	'HelpCenterAuthorController.findById',
	'HelpCenterAuthorController.getCount',
	'HelpCenterAuthorController.pagination',
	'HelpCenterController.findAll',
	'HelpCenterController.findByBaseId',
	'HelpCenterController.findById',
	'HelpCenterController.getCount',
	'HelpCenterController.pagination',
	// PluginAnalyticsController (registry plugin): counts over the plugin tags, which the marketplace lists without a sign-in
	// (plugin-tag.controller.ts)
	'PluginAnalyticsController.getTagAnalytics',
	// PluginManagementController (registry plugin): the id of the tenant's copy of a plugin, to a user it is assigned to
	// (get-plugin-tenant-by-plugin.handler.ts)
	'PluginManagementController.getPluginTenant',
	// Versions and sources of a plugin (registry plugin): the caller's tenant's, with the relations the store shows; the
	// store lists them without a sign-in (public-read-options.ts)
	'PluginSourceController.findAllSources',
	'PluginVersionController.findAllVersions',
	// PluginSubscriptionAnalyticsController (registry plugin): the subscriptions about to end are the caller's own without
	// PLUGIN_CONFIGURE (get-expiring-subscriptions.handler.ts); the access check answers for the caller's organization
	'PluginSubscriptionAnalyticsController.getExpiringSubscriptions',
	'PluginSubscriptionAnalyticsController.verifyPluginAccess',
	// UserSubscribedPluginsController (registry plugin): the plugins the caller subscribed to
	// (get-user-subscribed-plugins.handler.ts)
	'UserSubscribedPluginsController.getSubscribedPlugins'
]);

const AWAITING_TRIAGE: ReadonlyArray<string> = Object.freeze([
	// ── people and organizations ──
	// ── the rest of core ──
	'BroadcastController.getCount',
	'BroadcastController.pagination'
]);

/** Roots the scan walks. */
const SCANNED_ROOTS = ['packages/core/src', 'packages/plugins'];

/** The two base classes whose reads every subclass inherits. */
const CRUD_BASE_SOURCES = [
	'packages/core/src/lib/core/crud/crud.controller.ts',
	'packages/core/src/lib/core/crud/crud.factory.ts'
];

/** The method decorators that declare a route answering a read. */
const HTTP_READING_DECORATORS = new Set(['Get', 'Head', 'All', 'Sse']);

interface ScannedRoute {
	/** `<ControllerClass>.<method>`, the key the lists above use. */
	key: string;
	file: string;
	gated: boolean;
}

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');

/** Every `*.controller.ts` under a directory. */
function controllerFilesIn(directory: string): string[] {
	const files: string[] = [];
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
			continue;
		}
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...controllerFilesIn(full));
		} else if (entry.name.endsWith('.controller.ts')) {
			files.push(full);
		}
	}
	return files;
}

function parseText(name: string, text: string): ts.SourceFile {
	return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
}

function parseFile(file: string): ts.SourceFile {
	return parseText(file, fs.readFileSync(file, 'utf8'));
}

function decoratorCalls(node: ts.Node): ts.CallExpression[] {
	const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
	return decorators.map((decorator) => decorator.expression).filter(ts.isCallExpression);
}

function decoratorCall(node: ts.Node, name: string): ts.CallExpression | undefined {
	return decoratorCalls(node).find((call) => ts.isIdentifier(call.expression) && call.expression.text === name);
}

/** `undefined` when the node states no `@Permissions`; otherwise how many permissions it states. */
function declaredPermissionCount(node: ts.Node): number | undefined {
	return decoratorCall(node, 'Permissions')?.arguments.length;
}

function usesRoleGuard(node: ts.Node): boolean {
	const guards = decoratorCall(node, 'UseGuards')?.arguments ?? [];
	return guards.some((guard) => ts.isIdentifier(guard) && guard.text === 'RoleGuard');
}

/** `@Roles()` alone only sets metadata: it gates nothing unless a `RoleGuard` reads it. */
function isOpenedAnotherWay(node: ts.Node, roleGuardInScope: boolean): boolean {
	const isPublic = !!decoratorCall(node, 'Public');
	const statesRoles = !!decoratorCall(node, 'Roles');
	return isPublic || (statesRoles && roleGuardInScope);
}

function isReadingRoute(node: ts.Node): boolean {
	return decoratorCalls(node).some(
		(call) => ts.isIdentifier(call.expression) && HTTP_READING_DECORATORS.has(call.expression.text)
	);
}

/** The methods a class declares, by name. */
function methodsOf(declaration: ts.ClassLikeDeclaration): Map<string, ts.MethodDeclaration> {
	const methods = new Map<string, ts.MethodDeclaration>();
	for (const member of declaration.members) {
		if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
			methods.set(member.name.text, member);
		}
	}
	return methods;
}

function baseClassOf(declaration: ts.ClassDeclaration): string {
	const clause = declaration.heritageClauses?.find((heritage) => heritage.token === ts.SyntaxKind.ExtendsKeyword);
	return clause ? clause.types[0].getText() : '';
}

/** The reads a CRUD base class declares, wherever in the file the class sits (`CrudFactory` returns its class). */
function readsDeclaredIn(source: ts.SourceFile): string[] {
	const reads: string[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isMethodDeclaration(node) && isReadingRoute(node)) {
			reads.push(node.name.getText(source));
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return reads.sort();
}

const INHERITED_READS = readsDeclaredIn(parseFile(path.join(REPO_ROOT, CRUD_BASE_SOURCES[0])));

/** Every read of the controllers of one source, declared or inherited, and whether it is gated. */
function readingRoutesOf(source: ts.SourceFile, file: string): ScannedRoute[] {
	const routes: ScannedRoute[] = [];

	for (const statement of source.statements) {
		if (!ts.isClassDeclaration(statement) || !statement.name || !decoratorCall(statement, 'Controller')) {
			continue;
		}

		const controller = statement.name.text;
		const classPermissions = declaredPermissionCount(statement) ?? 0;
		const classRoleGuard = usesRoleGuard(statement);
		const classOpened = isOpenedAnotherWay(statement, classRoleGuard);
		const methods = methodsOf(statement);

		for (const [method, node] of methods) {
			if (!isReadingRoute(node)) {
				continue;
			}
			// Handler metadata wins over class metadata, an empty `@Permissions()` included: `getAllAndOverride`.
			const permissions = declaredPermissionCount(node) ?? classPermissions;
			const handlerOpened = isOpenedAnotherWay(node, classRoleGuard || usesRoleGuard(node));
			const gated = permissions > 0 || classOpened || handlerOpened;
			routes.push({ key: `${controller}.${method}`, file, gated });
		}

		if (/^(CrudController|CrudFactory)\b/.test(baseClassOf(statement))) {
			// A subclass method of the same name replaces the inherited route, decorated or not.
			const inherited = INHERITED_READS.filter((method) => !methods.has(method));
			const gated = classPermissions > 0 || classOpened;
			routes.push(...inherited.map((method) => ({ key: `${controller}.${method}`, file, gated })));
		}
	}

	return routes;
}

function scanReadingRoutes(): ScannedRoute[] {
	const files = SCANNED_ROOTS.flatMap((root) => controllerFilesIn(path.join(REPO_ROOT, root))).sort();
	return files.flatMap((file) => {
		const relative = path.relative(REPO_ROOT, file).split(path.sep).join('/');
		return readingRoutesOf(parseFile(file), relative);
	});
}

describe('every GET route of core and the plugins', () => {
	const scanned = scanReadingRoutes();
	const ungated = scanned.filter((route) => !route.gated).map((route) => route.key);
	const listed = [...DELIBERATELY_OPEN, ...AWAITING_TRIAGE];

	it('scans the whole surface, not a handful of controllers', () => {
		// Guards against the walk silently finding nothing (a moved root, a changed file suffix).
		expect(new Set(scanned.map((route) => route.file)).size).toBeGreaterThan(300);
		expect(scanned.length).toBeGreaterThan(1200);
	});

	it('knows the reads every CRUD subclass inherits, from both base classes', () => {
		expect(INHERITED_READS).toEqual(['findAll', 'findById', 'getCount', 'pagination']);
		for (const base of CRUD_BASE_SOURCES) {
			expect({ base, reads: readsDeclaredIn(parseFile(path.join(REPO_ROOT, base))) }).toEqual({
				base,
				reads: INHERITED_READS
			});
		}
	});

	it('leaves no read without a permission, beyond the routes listed with a reason', () => {
		const allowed = new Set(listed);
		expect(ungated.filter((key) => !allowed.has(key)).sort()).toEqual([]);
	});

	it('keeps the lists honest: every entry still names a read that is still ungated', () => {
		// A line left behind by a route that got its permission would quietly re-open it if the permission went away.
		const stillUngated = new Set(ungated);
		expect(listed.filter((key) => !stillUngated.has(key))).toEqual([]);
		expect(listed).toHaveLength(new Set(listed).size);
	});

	it('reads the shapes a controller is written in', () => {
		// Parsed in memory: the ungated shapes must not have to exist in the tree for this to stay tested.
		const source = parseText(
			'in-memory.controller.ts',
			`
			@UseGuards(TenantPermissionGuard, PermissionGuard)
			@Permissions(PermissionsEnum.ORG_EMPLOYEES_VIEW)
			@Controller('/gated')
			class GatedController extends CrudController<Employee> {
				@Permissions()
				@Get(':id')
				findById() {}
			}

			@Controller('/bare')
			class BareController extends CrudFactory<Employee>(QueryDTO) {
				@Permissions(PermissionsEnum.ORG_EMPLOYEES_VIEW)
				@Get()
				findAll() {}

				pagination() {}

				@Public()
				@Get('open')
				open() {}

				@Roles(RolesEnum.SUPER_ADMIN)
				@Get('roles-nobody-reads')
				rolesNobodyReads() {}

				@UseGuards(RoleGuard)
				@Roles(RolesEnum.SUPER_ADMIN)
				@Get('roles')
				roles() {}

				@Post()
				create() {}
			}
		`
		);
		const routes = readingRoutesOf(source, 'in-memory.controller.ts');
		const keysWhere = (gated: boolean): string[] =>
			routes.filter((route) => route.gated === gated).map((route) => route.key);

		expect(keysWhere(true)).toEqual([
			'GatedController.findAll',
			'GatedController.getCount',
			'GatedController.pagination',
			'BareController.findAll',
			'BareController.open',
			'BareController.roles'
		]);
		expect(keysWhere(false)).toEqual([
			'GatedController.findById',
			'BareController.rolesNobodyReads',
			'BareController.findById',
			'BareController.getCount'
		]);
	});
});
