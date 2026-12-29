import { LanguagesEnum, WeekDaysEnum } from '@gauzy/contracts';
import { JobEmployeePlugin } from '@gauzy/plugin-job-employee-ui';
import { JobMatchingPlugin } from '@gauzy/plugin-job-matching-ui';
import { JobProposalPlugin, JobProposalTemplatePlugin } from '@gauzy/plugin-job-proposal-ui';
import { JobSearchPlugin } from '@gauzy/plugin-job-search-ui';
import { JobsPlugin } from '@gauzy/plugin-jobs-ui';
import { DocsUiPlugin } from '@gauzy/plugin-docs-ui';
import { InboxUiPlugin } from '@gauzy/plugin-inbox-ui';
import { AdminConsoleUiPlugin } from '@gauzy/plugin-admin-console-ui';
import { CatalogUiPlugin } from '@gauzy/plugin-catalog-ui';
import { ChatUiPlugin } from '@gauzy/plugin-chat-ui';
import { SubscriptionUiPlugin } from '@gauzy/plugin-subscription-ui';
import { TaskAutomationsUiPlugin } from '@gauzy/plugin-task-automations-ui';
import { TaskViewsUiPlugin } from '@gauzy/plugin-task-views-ui';
import { ReturnsUiPlugin } from '@gauzy/plugin-returns-ui';
import { PurchasingUiPlugin } from '@gauzy/plugin-purchasing-ui';
import { TaxUiPlugin } from '@gauzy/plugin-tax-ui';
import { PayrollUiPlugin } from '@gauzy/plugin-payroll-ui';
import { BusinessDocumentsUiPlugin } from '@gauzy/plugin-business-documents-ui';
import { IntegrationUpworkPlugin } from '@gauzy/plugin-integration-upwork-ui';
import { IntegrationPlanePlugin } from '@gauzy/plugin-integration-plane-ui';
import { IntegrationEverAsyncPlugin } from '@gauzy/plugin-integration-ever-async-ui';
import { IntegrationEverWorksUiPlugin } from '@gauzy/plugin-integration-ever-works-ui';
import { IntegrationLinearUiPlugin } from '@gauzy/plugin-integration-linear-ui';
import { IntegrationAsanaUiPlugin } from '@gauzy/plugin-integration-asana-ui';
import { IntegrationTrelloUiPlugin } from '@gauzy/plugin-integration-trello-ui';
import { IntegrationJiraUiPlugin } from '@gauzy/plugin-integration-jira-ui';
import { EverConnectUiPlugin } from '@gauzy/plugin-ever-connect-ui';
import { DashboardTimeTrackReactUiPlugin } from '@gauzy/plugin-dashboard-time-track-react-ui';
import { AiChatReactUiPlugin } from '@gauzy/plugin-ai-chat-react-ui';
import { AuthZitadelUiPlugin } from '@gauzy/plugin-auth-zitadel-ui';
import { EverStatsUiPlugin } from '@gauzy/plugin-ever-stats-ui';
import { DashboardTimeTrackAngularUiPlugin } from '@gauzy/plugin-dashboard-time-track-angular-ui';
import { DayOfWeek, PluginUiConfig } from '@gauzy/plugin-ui';
import { dayOfWeekAsString } from '@gauzy/ui-core/shared';

/**
 * Application UI configuration.
 *
 * Single source of truth for supported languages / locales
 * and the list of active UI plugins.
 *
 * ┌──────────────────────────────────────────────────────────┐
 * │  Plugins can be flat or hierarchical. A parent plugin    │
 * │  (e.g. JobsPlugin) can have child plugins via `plugins`.  │
 * │  Use JobsPlugin.init({ plugins: [...] }) to customize.    │
 * └──────────────────────────────────────────────────────────┘
 */
export const uiPluginConfig: PluginUiConfig = {
	// ── Internationalization ───────────────────────────────
	defaultLanguage: LanguagesEnum.ENGLISH,
	defaultLocale: 'en-US',
	fallbackLocale: LanguagesEnum.ENGLISH,

	availableLanguages: [
		LanguagesEnum.ENGLISH,
		LanguagesEnum.FRENCH,
		LanguagesEnum.SPANISH,
		LanguagesEnum.GERMAN,
		LanguagesEnum.PORTUGUESE,
		LanguagesEnum.ITALIAN,
		LanguagesEnum.DUTCH,
		LanguagesEnum.POLISH,
		LanguagesEnum.RUSSIAN,
		LanguagesEnum.CHINESE,
		LanguagesEnum.ARABIC,
		LanguagesEnum.BULGARIAN,
		LanguagesEnum.HEBREW
	],

	availableLocales: [
		'en-US',
		'fr-FR',
		'es-ES',
		'de-DE',
		'pt-PT',
		'it-IT',
		'nl-NL',
		'pl-PL',
		'ru-RU',
		'zh-CN',
		'ar-SA',
		'bg-BG',
		'he-IL'
	],

	// Day of week the week starts on (0 = Sunday, 1 = Monday, …)
	startWeekOn: dayOfWeekAsString(WeekDaysEnum.MONDAY) as DayOfWeek,

	// ── Plugins ────────────────────────────────────────────
	plugins: [
		// Angular Time Tracking Dashboard Plugin
		DashboardTimeTrackAngularUiPlugin,

		// Documents Plugin
		DocsUiPlugin,

		// Inbox (/pages/inbox, the header badge). The nav entry and the badge appear only where the API
		// loads the Inbox (GAUZY_INBOX_ENABLED=true); elsewhere (the default) the route only says it is off.
		InboxUiPlugin,

		// Organization > Catalog (/pages/catalog: items, collections, units), right after Inventory. The entry and the
		// pages appear only where FEATURE_CATALOG and FEATURE_ITEM_MASTER (off by default) are both on for the tenant and
		// the user holds PRODUCTS_VIEW; /pages/catalog/products always leads to the inventory page.
		CatalogUiPlugin,

		// Chat (/pages/chat, the header badge). The nav entry and the badge appear only where the API serves the
		// chat (@gauzy/plugin-chat loaded and FEATURE_CHAT on); elsewhere the route only says it is off.
		ChatUiPlugin,

		// Sales → Subscriptions (subscriptions, plans, billing runs). The entry and the routes answer only where
		// FEATURE_SUBSCRIPTION is on (off by default), for a person who may see subscriptions; billing also needs
		// FEATURE_SUBSCRIPTION_BILLING.
		SubscriptionUiPlugin,

		// Settings → Automations (task automation rules). The Settings entry appears only where the API loads task
		// automations (GAUZY_TASK_AUTOMATIONS_ENABLED=true) for a user with TASK_AUTOMATION_MANAGE; elsewhere (the
		// default) the route only says it is off.
		TaskAutomationsUiPlugin,

		// Settings → Administration (background jobs, workers, queues, failed jobs). The entry and the routes answer only
		// where FEATURE_ADMIN_CONSOLE is on for the tenant (off by default); the operator's pages also need the permission.
		AdminConsoleUiPlugin,

		// Task views (/pages/task-views, Settings > Keyboard shortcuts, the KEY-123 chip on a task's page, the keyboard
		// shortcuts). The nav entries, the shortcuts and the chip appear only where the API serves the task views
		// extensions (GAUZY_TASK_VIEWS_ENABLED=true); elsewhere (the default) the routes only say they are off.
		TaskViewsUiPlugin,

		// Sales → Returns (returns, claims, exchanges, return reasons). The entry and the routes answer only where
		// FEATURE_RETURNS is on (off by default), for a person who may see returns, claims or exchanges.
		ReturnsUiPlugin,

		// Purchasing (/pages/purchasing): purchase orders, goods receipts and vendor terms. The menu entries appear only
		// where FEATURE_PURCHASING is on for the organization and the user may view the section; elsewhere (the default)
		// the menu is unchanged and the route leads to the dashboard.
		PurchasingUiPlugin,

		// Settings > Tax categories, Tax rates, Tax regimes and Tax test bench. The entries and the pages show only with
		// FEATURE_TAX on, each with the permission to view what it lists.
		TaxUiPlugin,

		// Payroll pages (/pages/payroll): pay runs with their lines, approval and totals. The menu group and the route
		// appear only where FEATURE_PAYROLL is on for the organization, and only to roles that may view payroll.
		PayrollUiPlugin,

		// Settings → Numbering (every number series of the organization). The Settings entry appears only where
		// FEATURE_BUSINESS_DOCUMENTS is on, for a user with SEQUENCES_VIEW; elsewhere (the default) the route only
		// says it is off.
		BusinessDocumentsUiPlugin,

		// Integration Plugins
		IntegrationUpworkPlugin,
		IntegrationPlanePlugin,
		IntegrationEverAsyncPlugin,
		// Integrations > Ever Works. Where the API's Ever Works plugin is not loaded (the default:
		// EVER_WORKS_ENABLED unset) the page only says so.
		IntegrationEverWorksUiPlugin,
		// Integrations > Linear. Where the API's Linear plugin is not loaded (the default: LINEAR_ENABLED
		// unset) the page only says so.
		IntegrationLinearUiPlugin,
		// Integrations > Asana, the same way (ASANA_ENABLED).
		IntegrationAsanaUiPlugin,
		// Integrations > Trello, the same way (TRELLO_ENABLED).
		IntegrationTrelloUiPlugin,
		// Integrations > Jira, the same way (JIRA_ENABLED).
		IntegrationJiraUiPlugin,
		// Integrations > Ever Platform. Where the API's Ever Platform module is not loaded (the
		// default) the page only says so.
		EverConnectUiPlugin,

		// Job Plugins
		JobsPlugin.init({
			plugins: [
				JobProposalPlugin,
				JobEmployeePlugin,
				JobSearchPlugin,
				JobMatchingPlugin,
				JobProposalTemplatePlugin
			]
		}),

		// React Time Tracking Dashboard Plugin — the React flavour of the tab above. Both
		// register the same `/pages/dashboard/time-tracking` path behind `preferredUiCanMatch`
		// guards; the tenant's Settings → General "Preferred UI" choice decides which renders.
		DashboardTimeTrackReactUiPlugin,

		// AI Chat — enabled in all builds; visibility is gated at runtime by the
		// AI_CHAT_ACCESS permission and the backend configuration (/api/ai-chat/config).
		AiChatReactUiPlugin,

		// Ever ID sign-in pages and Settings > Connected identities. Nothing of it is visible unless
		// the web app has ZITADEL_AUTH_LINK set and the API reports Ever ID sign-in as enabled.
		AuthZitadelUiPlugin,

		// Settings > Anonymous usage statistics: the controls for the operator of the installation,
		// "Managed by the instance operator" for everyone else.
		EverStatsUiPlugin
	]
};
