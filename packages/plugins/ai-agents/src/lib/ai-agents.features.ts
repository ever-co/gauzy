import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the plugin's feature, the same row the fresh-install seed writes from the core feature
 * catalogue; the plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const AI_AGENTS_FEATURE_ROW = {
	name: 'AI agents',
	code: 'FEATURE_AI_AGENTS',
	description: 'Agents with their own instructions, tools and knowledge, recorded runs, confirmations and budgets.',
	image: null,
	link: 'pages/ai/agents',
	status: 'info',
	icon: 'bulb-outline'
} as const;

/**
 * The feature code the plugin's routes are gated with through `@FeatureFlag`. The compiled enum belongs to the
 * platform: a contributed code is unioned into the catalogue at bootstrap, so it is an ordinary string by the time a
 * guard reads it.
 */
export const FEATURE_AI_AGENTS = AI_AGENTS_FEATURE_ROW.code as unknown as FeatureEnum;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it, and the in-app assistant, the AI providers and the MCP server work as before.
 */
export const AI_AGENTS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: AI_AGENTS_FEATURE_ROW.code,
		name: AI_AGENTS_FEATURE_ROW.name,
		description: AI_AGENTS_FEATURE_ROW.description,
		icon: AI_AGENTS_FEATURE_ROW.icon,
		link: AI_AGENTS_FEATURE_ROW.link,
		defaultEnabled: false,
		dependsOn: []
	}
];
