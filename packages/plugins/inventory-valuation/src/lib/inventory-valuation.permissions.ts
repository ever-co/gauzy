import { PermissionsEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * A permission value this plugin declares, as the platform permission enum. The enum is extended with these values
 * when the plugin is registered; the string is the same in both places.
 */
function permission(value: string): PermissionsEnum {
	return value as unknown as PermissionsEnum;
}

/** The permission values the valuation routes are guarded with. */
export const InventoryValuationPermissions = {
	/** See the value and cost of stock. */
	STOCK_VALUATION_VIEW: permission('STOCK_VALUATION_VIEW'),
	/** Set methods, policies, standard costs and settings, and reset, recalculate or repost values. */
	STOCK_VALUATION_EDIT: permission('STOCK_VALUATION_EDIT'),
	/** Write draft landed costs. */
	LANDED_COST_EDIT: permission('LANDED_COST_EDIT'),
	/** Confirm and cancel landed costs. */
	LANDED_COST_CONFIRM: permission('LANDED_COST_CONFIRM'),
	/** Close a stock period and reopen the last one. */
	STOCK_CLOSING_MANAGE: permission('STOCK_CLOSING_MANAGE'),
	/** Post stock documents dated inside the freeze. */
	STOCK_FREEZE_OVERRIDE: permission('STOCK_FREEZE_OVERRIDE'),
	/** Run integrity checks and decide on their findings. */
	STOCK_INTEGRITY_MANAGE: permission('STOCK_INTEGRITY_MANAGE')
} as const;

const ADMINISTRATORS = ['SUPER_ADMIN', 'ADMIN'];
const MANAGERS = [...ADMINISTRATORS, 'MANAGER'];

/**
 * The permission catalogue this plugin contributes to the platform role model. A new tenant's roles get the grants
 * `defaultFor` names. No route checks one of these yet, so a tenant that exists already misses nothing: the change
 * that adds the first such route brings the step that grants them there.
 */
export const INVENTORY_VALUATION_PERMISSIONS: PluginPermissionContribution[] = [
	{
		value: 'STOCK_VALUATION_VIEW',
		label: 'View stock value',
		group: 'GENERAL',
		description: 'See the value and unit cost of stock, and what each cost is made of.',
		defaultFor: MANAGERS
	},
	{
		value: 'STOCK_VALUATION_EDIT',
		label: 'Edit stock valuation',
		group: 'ADMINISTRATION',
		description:
			'Set costing methods, valuation policies, standard costs and valuation settings, and reset, recalculate or repost stock values.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'LANDED_COST_EDIT',
		label: 'Edit landed costs',
		group: 'GENERAL',
		description: 'Create, change and delete draft landed costs over receipts and transfers.',
		defaultFor: MANAGERS
	},
	{
		value: 'LANDED_COST_CONFIRM',
		label: 'Confirm landed costs',
		group: 'GENERAL',
		description: 'Confirm a landed cost, which lifts the cost of its receipts, and cancel a confirmed one.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'STOCK_CLOSING_MANAGE',
		label: 'Close stock periods',
		group: 'ADMINISTRATION',
		description: 'Close a stock period, which freezes its documents, and reopen the last closing.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'STOCK_FREEZE_OVERRIDE',
		label: 'Post into frozen stock dates',
		group: 'ADMINISTRATION',
		description: 'Confirm stock documents dated on or before the freeze date.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'STOCK_INTEGRITY_MANAGE',
		label: 'Manage stock integrity',
		group: 'ADMINISTRATION',
		description: 'Run the stock integrity checks, and apply or accept the corrections proposed for their findings.',
		defaultFor: ADMINISTRATORS
	}
];
