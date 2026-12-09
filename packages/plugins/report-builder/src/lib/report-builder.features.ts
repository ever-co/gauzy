import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the report builder feature, the same row the fresh-install seed writes from the core feature
 * catalogue; the plugin's seed migration writes it on an installation whose catalogue predates the report builder.
 */
export const REPORT_BUILDER_FEATURE_ROW = {
	name: 'Report builder',
	code: 'FEATURE_REPORT_BUILDER',
	description: 'Report definitions over any dataset, report cards on dashboards, schedules and exports.',
	image: null,
	link: 'pages/reports/library',
	status: 'info',
	icon: 'bar-chart-2-outline'
} as const;

/**
 * The feature code, as the platform feature enum.
 *
 * The catalogue is a closed enumeration this package must not edit: a contributed code is unioned into it at
 * bootstrap, so the value is an ordinary string by the time a guard reads it.
 *
 * @param code The feature code.
 * @returns The code, as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature code every report builder route, field, menu entry, widget kind and tool is gated with. */
export const ReportBuilderFeatures = {
	REPORT_BUILDER: feature(REPORT_BUILDER_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes. Off by default: with it off a tenant reaches no report builder route, and the
 * existing reports, saved reports and dashboards answer as they do without the plugin.
 */
export const REPORT_BUILDER_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: REPORT_BUILDER_FEATURE_ROW.code,
		name: REPORT_BUILDER_FEATURE_ROW.name,
		description: REPORT_BUILDER_FEATURE_ROW.description,
		icon: REPORT_BUILDER_FEATURE_ROW.icon,
		link: REPORT_BUILDER_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
