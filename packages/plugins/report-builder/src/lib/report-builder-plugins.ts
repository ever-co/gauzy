import { Type } from '@nestjs/common';
import { isReportBuilderEnabled } from './report-builder-enabled';
import { ReportBuilderPlugin } from './report-builder.plugin';

/**
 * The report builder plugins a host loads, spread into its plugin list: the plugin when
 * `GAUZY_REPORT_BUILDER_ENABLED` is exactly `true`, none otherwise.
 *
 * @param env The environment the switch is read from.
 * @param warn Told once about a value that is neither `true` nor `false`.
 * @returns The plugins to load.
 */
export function reportBuilderPlugins(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): Array<Type<unknown>> {
	if (!isReportBuilderEnabled(env, warn)) {
		return [];
	}
	return [ReportBuilderPlugin];
}
