import { PermissionsEnum } from '@gauzy/contracts';
import { defineDeclarativePlugin, PluginRouteInput } from '@gauzy/plugin-ui';
import { PLAYGROUND_ROUTE } from './playground.routes';
import { AI_CHAT_PAGE_ROUTE } from './ai-chat-page.routes';
import { AI_CHAT_SETTINGS_ROUTE, provideAiProviderConnectCallback } from './settings';
import { AI_CHAT_REACT_UI_PLUGIN_ID, provideAiChatSidebar } from './provide-ai-chat-sidebar';
import en from '../i18n/en.json';
import fa from '../i18n/fa.json';

/**
 * AI Chat React UI Plugin Definition.
 *
 * Self-contained plugin that registers:
 * - An AI Playground page at `/pages/playground` (Vercel AI SDK style)
 * - The full-page chat at `/pages/ai-chat` (a direct link; Maximize expands the panel in place)
 * - A per-tenant "AI Providers" (BYOK) settings page at `/pages/settings/ai`
 *   with a nav item under the core Settings section (AI_CHAT_SETTINGS permission)
 * - The AI Chat panel in the layout's dedicated chat sidebar slot
 *   (`Menu | Chat | Page content`)
 *
 * Uses `defineDeclarativePlugin` with `providers` for the chat sidebar
 * and declarative `routes` for the playground page. No external provider
 * (e.g. in `bootstrap.module.ts`) is needed.
 *
 * The chat talks to the `@gauzy/plugin-ai-chat` backend plugin
 * (`POST /api/ai-chat`, Vercel AI SDK UI message stream).
 */
export const AiChatReactUiPlugin = defineDeclarativePlugin(AI_CHAT_REACT_UI_PLUGIN_ID, {
	// ── Versioning & Compatibility ────────────────────────────────
	version: '1.0.0',

	// ── Routes ───────────────────────────────────────────────────
	routes: [
		PLAYGROUND_ROUTE as PluginRouteInput,
		AI_CHAT_PAGE_ROUTE as PluginRouteInput,
		AI_CHAT_SETTINGS_ROUTE as PluginRouteInput
	],

	// ── Nav menu (item under the core Settings section) ──────────
	navMenu: [
		{
			type: 'section',
			sectionId: 'settings',
			items: [
				{
					id: 'settings-ai-providers',
					title: 'AI Providers',
					icon: 'fas fa-robot',
					link: '/pages/settings/ai',
					data: {
						translationKey: 'AI_CHAT_UI.SETTINGS.MENU_ITEM',
						permissionKeys: [PermissionsEnum.AI_CHAT_SETTINGS]
					}
				}
			]
		}
	],

	// ── Namespace-isolated translations ──────────────────────────
	translationNamespace: 'AI_CHAT_UI',
	translations: { en, fa },

	// ── Plugin Settings (auto-generated UI) ──────────────────────
	settings: {
		title: 'Ever SI',
		description: 'Configure Ever SI, the AI that works in the side panel.',
		category: 'ai',
		// `chatEnabled` is read by `provideAiChatSidebar`. Whether the chat opens expanded is
		// not a plugin setting: it is the user's own persisted preference (`ChatSidebarService`),
		// and the sidebar registers expanded for users who have none yet.
		fields: [
			{
				key: 'chatEnabled',
				type: 'boolean',
				label: 'Enable Ever SI',
				defaultValue: true,
				order: 1
			}
		]
	},

	// ── Providers ────────────────────────────────────────────────
	// `provideAiProviderConnectCallback` picks up the OpenRouter Connect `?code=` from the app's
	// root URL at start-up and hands it to the AI Providers page.
	providers: [provideAiChatSidebar(), provideAiProviderConnectCallback()]
});
