import type {
	IDashboardTemplateDeclaration,
	IReportDatasetDeclaration,
	IReportDefinitionDeclaration
} from '@gauzy/contracts';

/**
 * Typed builders of a plugin's `reports` contribution member.
 *
 * A plugin writes `reports: { datasets: registerReportDatasets([...]) }` on its `@GauzyCorePlugin`.
 * The platform reads the lists at boot, refuses an entry whose key another entry already holds and
 * lists every entry, accepted or refused, in the plugin contributions report.
 */

/**
 * @param datasets The datasets the plugin serves.
 * @returns The `datasets` list of the plugin's `reports` member.
 */
export function registerReportDatasets(datasets: IReportDatasetDeclaration[]): IReportDatasetDeclaration[] {
	return [...datasets];
}

/**
 * @param definitions The report definitions the plugin ships.
 * @returns The `definitions` list of the plugin's `reports` member.
 */
export function registerReportDefinitions(definitions: IReportDefinitionDeclaration[]): IReportDefinitionDeclaration[] {
	return [...definitions];
}

/**
 * @param templates The dashboard templates the plugin ships.
 * @returns The `dashboardTemplates` list of the plugin's `reports` member.
 */
export function registerDashboardTemplates(
	templates: IDashboardTemplateDeclaration[]
): IDashboardTemplateDeclaration[] {
	return [...templates];
}
