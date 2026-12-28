import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the plugin, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const PROJECT_COSTING_FEATURE_ROW = {
	name: 'Project costing',
	code: 'FEATURE_PROJECT_COSTING',
	description: 'Project types, activity types, rate cards, the cost of time, budgets and billing plans.',
	image: null,
	link: 'pages/organization/projects',
	status: 'info',
	icon: 'pie-chart-outline'
} as const;

/**
 * The feature code the plugin's routes are gated with through `@FeatureFlag`. The compiled feature enum belongs to the
 * platform: a contributed code is unioned into the catalogue at bootstrap, so it is an ordinary string by the time a
 * guard reads it.
 */
export const ProjectCostingFeatures = {
	PROJECT_COSTING: PROJECT_COSTING_FEATURE_ROW.code as unknown as FeatureEnum
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it, and every existing project, task, timer, timesheet and invoice route answers as before.
 */
export const PROJECT_COSTING_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: PROJECT_COSTING_FEATURE_ROW.code,
		name: PROJECT_COSTING_FEATURE_ROW.name,
		description: PROJECT_COSTING_FEATURE_ROW.description,
		icon: PROJECT_COSTING_FEATURE_ROW.icon,
		link: PROJECT_COSTING_FEATURE_ROW.link,
		defaultEnabled: false,
		dependsOn: []
	}
];
