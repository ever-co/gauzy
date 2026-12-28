import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * One catalogue row of the plugin, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the feature.
 */
export interface IChatFeatureRow {
	readonly name: string;
	readonly code: FeatureEnum;
	readonly description: string;
	readonly image: null;
	readonly link: string;
	readonly status: string;
	readonly icon: string;
}

/** Everything chat administration adds to chat; its routes answer 404 until a tenant switches it on. */
export const CHAT_ADMINISTRATION_FEATURE_ROW: IChatFeatureRow = {
	name: 'Chat administration',
	code: FeatureEnum.FEATURE_CHAT_ADMINISTRATION,
	description: 'Chat settings, people and channels, rights in conversations, guests, retention and exports.',
	image: null,
	link: 'pages/chat/settings',
	status: 'info',
	icon: 'message-square-outline'
};

/** The switch Ever Teams reads before it shows its collaboration screens; it gates no route of this plugin. */
export const TEAMS_COLLABORATION_CLIENTS_FEATURE_ROW: IChatFeatureRow = {
	name: 'Ever Teams collaboration',
	code: FeatureEnum.FEATURE_TEAMS_COLLABORATION_CLIENTS,
	description: 'The collaboration screens of Ever Teams on the web, on desktops and on phones.',
	image: null,
	link: 'settings/features',
	status: 'info',
	icon: 'smartphone-outline'
};

/** The rows the plugin's own seed migration writes. `FEATURE_CHAT` has a seed of its own, which came first. */
export const CHAT_ADMINISTRATION_FEATURE_ROWS: readonly IChatFeatureRow[] = [
	CHAT_ADMINISTRATION_FEATURE_ROW,
	TEAMS_COLLABORATION_CLIENTS_FEATURE_ROW
];

/** The contribution of one row, off by default. */
function contributionOf(row: IChatFeatureRow, dependsOn: FeatureEnum[]): PluginFeatureContribution {
	return {
		code: row.code,
		name: row.name,
		description: row.description,
		icon: row.icon,
		link: row.link,
		defaultEnabled: false,
		dependsOn
	};
}

/**
 * The features the plugin contributes beside `FEATURE_CHAT`, each off by default: a tenant that uses chat sees no
 * change until an administrator switches one on. Chat administration works on top of chat.
 */
export const CHAT_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	contributionOf(CHAT_ADMINISTRATION_FEATURE_ROW, [FeatureEnum.FEATURE_CHAT]),
	contributionOf(TEAMS_COLLABORATION_CLIENTS_FEATURE_ROW, [])
];
