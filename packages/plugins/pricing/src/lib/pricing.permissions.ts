import { PermissionsEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * The permission catalogue this plugin contributes.
 *
 * The values are the ones the platform permission model unions in at bootstrap, so a role can be
 * granted a pricing capability exactly like a built-in one. The naming follows the platform
 * convention — resource, underscore, action, both upper case — and the resource is the API path
 * (`/price-lists` → `PRICE_LISTS`), so a route and its permission can be read against each other
 * without a translation table.
 *
 * Two values are administrative rather than operational, because the blast radius of getting them
 * wrong reaches every price in the tenant rather than one row: `PRODUCT_PRICES_BULK_EDIT` writes
 * the whole matrix in one call, and `EXCHANGE_RATES_EDIT` changes the conversion applied to every
 * foreign-currency amount. Both are listed under `ADMINISTRATION` so a role editor only offers them
 * to an administrator; everything else is routine authoring and is listed under `GENERAL`.
 * `PRICING_SETTINGS_EDIT` joins them for the same reason: a guard set to block refuses lines on every
 * document of the organization.
 *
 * A new tenant's roles get the grants `defaultFor` names. An existing tenant gets them from a grant step that
 * ships with the first route reading them, because the core permission reload reads the platform's own defaults
 * only.
 */
export const PRICING_PERMISSIONS: PluginPermissionContribution[] = [
	{
		value: 'PRICE_LISTS_VIEW',
		label: 'View price lists',
		group: 'GENERAL',
		description: 'Read price lists with their rules and price counts.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRICE_LISTS_CREATE',
		label: 'Create price lists',
		group: 'GENERAL',
		description: 'Create a price list.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRICE_LISTS_EDIT',
		label: 'Edit price lists',
		group: 'GENERAL',
		description: 'Update a price list and activate it.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRICE_LISTS_DELETE',
		label: 'Delete price lists',
		group: 'GENERAL',
		description: 'Delete a price list and the prices it carries.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRICE_LISTS_SIMULATE',
		label: 'Simulate price resolution',
		group: 'GENERAL',
		description: 'Dry-run price resolution for an arbitrary context without writing anything.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRODUCT_PRICES_VIEW',
		label: 'View product prices',
		group: 'GENERAL',
		description: 'Read product prices, resolve an effective price, and read tax-inclusivity preferences.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRODUCT_PRICES_EDIT',
		label: 'Edit product prices',
		group: 'GENERAL',
		description: 'Create, update and delete product prices, and maintain price preferences.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRODUCT_PRICES_BULK_EDIT',
		label: 'Bulk edit product prices',
		group: 'ADMINISTRATION',
		description: 'Run the price matrix bulk endpoint, including its replace mode.',
		defaultFor: ['SUPER_ADMIN']
	},
	{
		value: 'EXCHANGE_RATES_VIEW',
		label: 'View exchange rates',
		group: 'GENERAL',
		description: 'Read foreign-exchange rates.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'EXCHANGE_RATES_EDIT',
		label: 'Edit exchange rates',
		group: 'ADMINISTRATION',
		description: 'Create, update and delete rates and trigger a provider sync.',
		defaultFor: ['SUPER_ADMIN']
	},
	{
		value: 'PRICING_GUARD_OVERRIDE',
		label: 'Override price guards',
		group: 'GENERAL',
		description:
			'Confirm a document line that a blocking price guard or a locked rule discount refuses; the override is recorded.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRICING_SETTINGS_EDIT',
		label: 'Edit pricing settings',
		group: 'ADMINISTRATION',
		description:
			'Set the price guards, rate stickiness, default lists, fallback and document price writes of an organization.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN']
	},
	{
		value: 'PRICING_INSIGHTS_VIEW',
		label: 'View pricing insights',
		group: 'GENERAL',
		description:
			'Replay the impact of a draft list or rule on past sales, and read and settle the margin-leak findings.',
		defaultFor: ['SUPER_ADMIN', 'ADMIN', 'MANAGER']
	}
];

/**
 * The contributed permission values by name.
 *
 * Declared as data rather than as members of the platform enumeration, because a plugin owns its
 * own values and the platform unions them in at bootstrap; this object is what the controllers and
 * resolvers read so that no permission string is ever written twice.
 */
export const PRICING_PERMISSION_VALUES = {
	PRICE_LISTS_VIEW: 'PRICE_LISTS_VIEW',
	PRICE_LISTS_CREATE: 'PRICE_LISTS_CREATE',
	PRICE_LISTS_EDIT: 'PRICE_LISTS_EDIT',
	PRICE_LISTS_DELETE: 'PRICE_LISTS_DELETE',
	PRICE_LISTS_SIMULATE: 'PRICE_LISTS_SIMULATE',
	PRODUCT_PRICES_VIEW: 'PRODUCT_PRICES_VIEW',
	PRODUCT_PRICES_EDIT: 'PRODUCT_PRICES_EDIT',
	PRODUCT_PRICES_BULK_EDIT: 'PRODUCT_PRICES_BULK_EDIT',
	EXCHANGE_RATES_VIEW: 'EXCHANGE_RATES_VIEW',
	EXCHANGE_RATES_EDIT: 'EXCHANGE_RATES_EDIT',
	PRICING_GUARD_OVERRIDE: 'PRICING_GUARD_OVERRIDE',
	PRICING_SETTINGS_EDIT: 'PRICING_SETTINGS_EDIT',
	PRICING_INSIGHTS_VIEW: 'PRICING_INSIGHTS_VIEW'
} as const;

/**
 * Narrows a contributed permission value to the platform enumeration.
 *
 * The guard decorators are typed against `PermissionsEnum`, and the contributed values become
 * members of that enumeration only once the plugin is registered. This helper states that
 * promotion in one place so a controller writes the contributed constant and gets the decorator's
 * type back, instead of scattering casts through the route definitions.
 *
 * @param value One of the values declared in `PRICING_PERMISSIONS`.
 * @returns The same value, typed as a platform permission.
 */
export function pricingPermission(value: string): PermissionsEnum {
	return value as PermissionsEnum;
}
