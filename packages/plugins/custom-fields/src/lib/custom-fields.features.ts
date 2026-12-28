import { FeatureEnum } from '@gauzy/contracts';
import type { MigrationFeatureRow } from '@gauzy/core';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of custom fields, rules, form layouts, form actions, templates and packages. Both rows are the
 * ones the platform's feature catalogue holds for a fresh installation.
 */
const CUSTOM_FIELDS_ROW: MigrationFeatureRow = {
	name: 'Custom fields and forms',
	code: 'FEATURE_CUSTOM_FIELDS',
	description: 'Your own fields on any record type, with rules, form layouts, form actions and record templates.',
	image: null,
	link: 'pages/settings/customization',
	status: 'info',
	icon: 'options-2-outline'
};

/** The catalogue row of the record types a tenant creates. */
const CUSTOM_RECORD_TYPES_ROW: MigrationFeatureRow = {
	name: 'Custom record types',
	code: 'FEATURE_CUSTOM_RECORD_TYPES',
	description: 'Record types you create, each with its own fields, access, list, forms and menu entry.',
	image: null,
	link: 'pages/settings/customization/record-types',
	status: 'info',
	icon: 'layers-outline'
};

/** The catalogue rows the plugin's seed migration writes on an installation whose catalogue predates the plugin. */
export const CUSTOM_FIELDS_FEATURE_ROWS: readonly MigrationFeatureRow[] = [CUSTOM_FIELDS_ROW, CUSTOM_RECORD_TYPES_ROW];

/**
 * The feature codes the plugin's routes are gated with through `@FeatureFlag`: every route with `CUSTOM_FIELDS`, and
 * the routes of custom record types and their records with `CUSTOM_RECORD_TYPES` as well.
 *
 * The compiled feature enum belongs to the platform: a contributed code is unioned into the catalogue at bootstrap, so
 * it is an ordinary string by the time a guard reads it.
 */
export const CustomFieldsFeatures = {
	CUSTOM_FIELDS: CUSTOM_FIELDS_ROW.code as FeatureEnum,
	CUSTOM_RECORD_TYPES: CUSTOM_RECORD_TYPES_ROW.code as FeatureEnum
} as const;

/** The contribution of one row, off by default. */
function contributionOf(row: MigrationFeatureRow, dependsOn: string[]): PluginFeatureContribution {
	const { code, name, description, icon, link } = row;
	return { code, name, description, icon, link, defaultEnabled: false, dependsOn };
}

/**
 * The features this plugin contributes, each off by default: until a tenant switches them on, no route of the plugin
 * answers it and its records are read and written as before. A record type of one's own is made of custom fields, so
 * its feature depends on theirs.
 */
export const CUSTOM_FIELDS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	contributionOf(CUSTOM_FIELDS_ROW, []),
	contributionOf(CUSTOM_RECORD_TYPES_ROW, [CUSTOM_FIELDS_ROW.code])
];
