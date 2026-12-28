import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const PAYROLL_FEATURE_ROW = {
	name: 'Payroll',
	code: 'FEATURE_PAYROLL',
	description: 'Pay runs with earnings and deductions per employee, their approval and the totals paid per currency.',
	image: null,
	link: 'pages/payroll/runs',
	status: 'info',
	icon: 'credit-card-outline'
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

/** The feature code every route of the plugin is gated with through `@FeatureFlag`. */
export const PayrollFeatures = {
	PAYROLL: feature(PAYROLL_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no payroll page or menu entry
 * is shown. The payroll run register of the core (`/payroll-run`) answers the same with the feature on or off.
 */
export const PAYROLL_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: PAYROLL_FEATURE_ROW.code,
		name: PAYROLL_FEATURE_ROW.name,
		description: PAYROLL_FEATURE_ROW.description,
		icon: PAYROLL_FEATURE_ROW.icon,
		link: PAYROLL_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
