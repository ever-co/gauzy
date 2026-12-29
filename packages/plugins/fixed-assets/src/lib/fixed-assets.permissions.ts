import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * A permission value this plugin declares, typed as the platform permission enum. The compiled enum belongs to the
 * platform: a contributed value is unioned into the catalogue at bootstrap, so it is an ordinary string by the time a
 * guard reads it.
 *
 * @param value The permission value.
 * @returns The value, typed as the platform permission enum.
 */
function permission(value: string): PermissionsEnum {
	return value as PermissionsEnum;
}

/** The permissions the plugin's routes are guarded with. */
export const FixedAssetsPermissions = {
	FIXED_ASSETS_VIEW: permission('FIXED_ASSETS_VIEW'),
	FIXED_ASSETS_EDIT: permission('FIXED_ASSETS_EDIT'),
	FIXED_ASSET_CATEGORIES_EDIT: permission('FIXED_ASSET_CATEGORIES_EDIT'),
	FIXED_ASSET_MOVEMENTS_EDIT: permission('FIXED_ASSET_MOVEMENTS_EDIT'),
	FIXED_ASSET_MAINTENANCE_EDIT: permission('FIXED_ASSET_MAINTENANCE_EDIT'),
	FIXED_ASSET_AUDITS_RUN: permission('FIXED_ASSET_AUDITS_RUN'),
	FIXED_ASSET_REPORTS_VIEW: permission('FIXED_ASSET_REPORTS_VIEW'),
	FIXED_ASSETS_CONFIRM: permission('FIXED_ASSETS_CONFIRM'),
	FIXED_ASSET_DEPRECIATION_POST: permission('FIXED_ASSET_DEPRECIATION_POST'),
	FIXED_ASSET_REVALUATIONS_POST: permission('FIXED_ASSET_REVALUATIONS_POST'),
	FIXED_ASSET_DISPOSALS_POST: permission('FIXED_ASSET_DISPOSALS_POST')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const MANAGERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned, by the seed or by sign-up. The permission reload that runs on upgrade grants only the platform's own
 * catalogue, so a tenant that exists already receives these keys from the grant step of the migration that ships with
 * the first route that checks them.
 *
 * Editing never posts: confirming, posting, revaluing and disposing each have a key of their own. An employee needs
 * none of them to read and acknowledge the assets in their own custody.
 */
export const FIXED_ASSETS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: FixedAssetsPermissions.FIXED_ASSETS_VIEW,
		label: 'View fixed assets',
		group: 'GENERAL',
		description: 'Read the asset register, categories, schedules and asset documents.',
		defaultFor: MANAGERS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSETS_EDIT,
		label: 'Edit fixed assets',
		group: 'GENERAL',
		description: 'Record assets, their books, repairs, insurance, usage and links, without posting anything.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_CATEGORIES_EDIT,
		label: 'Edit asset categories',
		group: 'GENERAL',
		description: 'Keep asset categories, their account roles and depreciation rules, and the asset rules of items.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_MOVEMENTS_EDIT,
		label: 'Move and hand over assets',
		group: 'GENERAL',
		description: 'Keep asset locations and move assets, hand them over and take them back.',
		defaultFor: MANAGERS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_MAINTENANCE_EDIT,
		label: 'Edit asset maintenance',
		group: 'GENERAL',
		description: 'Plan the recurring maintenance of assets.',
		defaultFor: MANAGERS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_AUDITS_RUN,
		label: 'Run asset audits',
		group: 'GENERAL',
		description: 'Open and close audit sessions, scan assets and propose corrections.',
		defaultFor: MANAGERS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_REPORTS_VIEW,
		label: 'View asset reports',
		group: 'GENERAL',
		description: 'Read the asset reports, the depreciation forecast and the comparison with the ledger.',
		defaultFor: MANAGERS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSETS_CONFIRM,
		label: 'Confirm asset documents',
		group: 'ADMINISTRATION',
		description: 'Confirm, cancel, capitalize and split assets, revise their schedules and register leases.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_DEPRECIATION_POST,
		label: 'Post depreciation',
		group: 'ADMINISTRATION',
		description: 'Run depreciation, and post or reverse a single line.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_REVALUATIONS_POST,
		label: 'Revalue assets',
		group: 'ADMINISTRATION',
		description: 'Post revaluations, impairments and their reversals.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: FixedAssetsPermissions.FIXED_ASSET_DISPOSALS_POST,
		label: 'Sell and scrap assets',
		group: 'ADMINISTRATION',
		description: 'Post the sale or scrap of an asset, and restore a scrapped one.',
		defaultFor: ADMINISTRATORS
	}
];
