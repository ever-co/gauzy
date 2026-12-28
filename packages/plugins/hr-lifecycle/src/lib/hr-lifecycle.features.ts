import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const HR_LIFECYCLE_FEATURE_ROW = {
	name: 'HR and employee lifecycle',
	code: 'FEATURE_HR_LIFECYCLE',
	description: 'HR records, personal data, groups, approvers and skills, dated HR events, onboarding and separation.',
	image: null,
	link: 'pages/hr/dashboard',
	status: 'info',
	icon: 'people-outline'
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

/** The feature code every HR route is gated with through `@FeatureFlag`. */
export const HrLifecycleFeatures = {
	HR_LIFECYCLE: feature(HR_LIFECYCLE_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it and every employee, department, position and level page, route and setting answers as before.
 */
export const HR_LIFECYCLE_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: HR_LIFECYCLE_FEATURE_ROW.code,
		name: HR_LIFECYCLE_FEATURE_ROW.name,
		description: HR_LIFECYCLE_FEATURE_ROW.description,
		icon: HR_LIFECYCLE_FEATURE_ROW.icon,
		link: HR_LIFECYCLE_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
