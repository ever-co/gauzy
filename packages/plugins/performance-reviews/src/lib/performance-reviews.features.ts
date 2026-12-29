import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const PERFORMANCE_REVIEWS_FEATURE_ROW = {
	name: 'Performance reviews',
	code: 'FEATURE_PERFORMANCE_REVIEWS',
	description: 'Focus areas, rating criteria and scales, review templates, review cycles, calibration and feedback.',
	image: null,
	link: 'pages/goals',
	status: 'info',
	icon: 'award-outline'
} as const;

/**
 * The feature code as the platform feature enum. The compiled enum belongs to the platform: a contributed code is
 * unioned into the catalogue at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param code The feature code.
 * @returns The code, typed as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature code every performance route is gated with through `@FeatureFlag`. */
export const PerformanceReviewsFeatures = {
	PERFORMANCE_REVIEWS: feature(PERFORMANCE_REVIEWS_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it and every goal, key result and indicator page, route and setting answers as before.
 */
export const PERFORMANCE_REVIEWS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: PERFORMANCE_REVIEWS_FEATURE_ROW.code,
		name: PERFORMANCE_REVIEWS_FEATURE_ROW.name,
		description: PERFORMANCE_REVIEWS_FEATURE_ROW.description,
		icon: PERFORMANCE_REVIEWS_FEATURE_ROW.icon,
		link: PERFORMANCE_REVIEWS_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
