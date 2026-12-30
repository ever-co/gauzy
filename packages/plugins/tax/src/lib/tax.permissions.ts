import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * The permission values the tax capability registers.
 *
 * The values are declared here rather than added to the platform's `PermissionsEnum`, because a package
 * contributes its own permissions through the plugin metadata and never edits a shared enum: the
 * catalogue unions `TAX_PERMISSIONS` into the role model at bootstrap, so a role can be granted these
 * exactly like a built-in permission, and an installation that does not load the plugin never sees them.
 */
export const TAX_PERMISSION_VALUES = {
	/** Read tax categories and the rates attached to them. */
	TAX_CATEGORIES_VIEW: 'TAX_CATEGORIES_VIEW',
	/** Create, update and delete tax categories. */
	TAX_CATEGORIES_EDIT: 'TAX_CATEGORIES_EDIT',
	/** Read rates, resolve a rate for an address and compute tax for a given amount. */
	TAX_RATES_VIEW: 'TAX_RATES_VIEW',
	/** Create, update, delete and bulk-upsert rates, and set their parts and their arithmetic. */
	TAX_RATES_EDIT: 'TAX_RATES_EDIT',
	/** Read tax regimes, their rate membership and their matching criteria. */
	TAX_REGIMES_VIEW: 'TAX_REGIMES_VIEW',
	/** Create, update and delete tax regimes, and set which rates belong to each. */
	TAX_REGIMES_EDIT: 'TAX_REGIMES_EDIT',
	/** Read the organization's tax settings: mode, address basis, rounding, tolerances and checks. */
	TAX_SETTINGS_VIEW: 'TAX_SETTINGS_VIEW',
	/** Change the organization's tax settings. */
	TAX_SETTINGS_EDIT: 'TAX_SETTINGS_EDIT',
	/** Read the tax overrides of products, variants and product categories. */
	TAX_ITEM_OVERRIDES_VIEW: 'TAX_ITEM_OVERRIDES_VIEW',
	/** Create, update and delete item tax overrides and their conditions. */
	TAX_ITEM_OVERRIDES_EDIT: 'TAX_ITEM_OVERRIDES_EDIT',
	/** Read which ledger account each kind of tax amount goes to. */
	TAX_ACCOUNTS_VIEW: 'TAX_ACCOUNTS_VIEW',
	/** Map ledger accounts and dimensions to tax amounts. */
	TAX_ACCOUNTS_EDIT: 'TAX_ACCOUNTS_EDIT',
	/** Override the computed tax of a draft, and re-tax drafts in bulk. */
	TAX_DOCUMENT_OVERRIDE: 'TAX_DOCUMENT_OVERRIDE',
	/** Read the tax registrations of the organization and its parties. */
	TAX_REGISTRATIONS_VIEW: 'TAX_REGISTRATIONS_VIEW',
	/** Create, update, delete and verify tax registrations. */
	TAX_REGISTRATIONS_EDIT: 'TAX_REGISTRATIONS_EDIT',
	/** Read the tax register, the tax reports, the reconciliation and the tax review. */
	TAX_REPORTS_VIEW: 'TAX_REPORTS_VIEW',
	/** Create and edit return layouts. */
	TAX_REPORTS_EDIT: 'TAX_REPORTS_EDIT',
	/** Read tax calendars and periods with their packs and returns. */
	TAX_PERIODS_VIEW: 'TAX_PERIODS_VIEW',
	/** Define tax calendars, and prepare, file and reopen tax periods. */
	TAX_PERIODS_MANAGE: 'TAX_PERIODS_MANAGE',
	/** Read withholding categories, their rates and their assignments. */
	WITHHOLDING_CATEGORIES_VIEW: 'WITHHOLDING_CATEGORIES_VIEW',
	/** Create, update and delete withholding categories, their rates and their assignments. */
	WITHHOLDING_CATEGORIES_EDIT: 'WITHHOLDING_CATEGORIES_EDIT',
	/** Record and update the reduced-rate certificates of parties. */
	WITHHOLDING_CERTIFICATES_EDIT: 'WITHHOLDING_CERTIFICATES_EDIT',
	/** Read withholding entries, and preview what a document or payment would withhold. */
	WITHHOLDING_ENTRIES_VIEW: 'WITHHOLDING_ENTRIES_VIEW',
	/** Force or waive withholding on a draft, and correct a recorded entry by an adjusting entry. */
	WITHHOLDING_ENTRIES_ADJUST: 'WITHHOLDING_ENTRIES_ADJUST',
	/** Build and pay withholding remittances, and issue withholding statements. */
	WITHHOLDING_REMIT: 'WITHHOLDING_REMIT'
} as const;

/**
 * A value of the tax permission set.
 */
export type TaxPermissionValue = (typeof TAX_PERMISSION_VALUES)[keyof typeof TAX_PERMISSION_VALUES];

/**
 * Types a contributed permission value as a platform permission.
 *
 * The guards and the `@Permissions()` decorator are typed with the platform enum, while a plugin's own
 * values only exist in the contribution registry. The cast is what lets a guarded route name a
 * contributed value without the plugin editing the shared enum; the value itself is what the registry
 * registers and what the guard resolves against the caller's role permissions.
 *
 * @param value One of the values of `TAX_PERMISSION_VALUES`.
 * @returns The same value, typed as a platform permission.
 */
export function taxPermission(value: string): PermissionsEnum {
	return value as PermissionsEnum;
}

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];

/**
 * The administrators and the bookkeeping role, which holds the invoice, estimate, payment, expense and income
 * permissions by default.
 */
const ACCOUNTANTS: string[] = [...ADMINISTRATORS, RolesEnum.DATA_ENTRY];

/**
 * The permission catalogue the tax plugin contributes.
 *
 * `defaultFor` reaches only a tenant the seed creates: a tenant that exists when this package's migrations run gets
 * these values from their grant step. Overriding a computed tax, filing a period, adjusting a recorded withholding and
 * remitting are keys of their own, so they can be given to a second person, and they sit with the settings and the
 * account map under `ADMINISTRATION`.
 */
export const TAX_PERMISSIONS: PluginPermissionContribution[] = [
	{
		value: TAX_PERMISSION_VALUES.TAX_CATEGORIES_VIEW,
		label: 'Read tax categories',
		group: 'GENERAL',
		description: 'Read tax categories and their rates.'
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_CATEGORIES_EDIT,
		label: 'Edit tax categories',
		group: 'GENERAL',
		description: 'Create, update and delete tax categories.'
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_RATES_VIEW,
		label: 'Read tax rates',
		group: 'GENERAL',
		description: 'Read rates, resolve a rate for an address, and compute tax for a given amount.'
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_RATES_EDIT,
		label: 'Edit tax rates',
		group: 'GENERAL',
		description: 'Create, update, delete and bulk-upsert tax rates, and set the parts each rate is made of.'
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_REGIMES_VIEW,
		label: 'Read tax regimes',
		group: 'GENERAL',
		description: 'Read tax regimes, their rate membership and their matching criteria.'
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_REGIMES_EDIT,
		label: 'Edit tax regimes',
		group: 'ADMINISTRATION',
		description: 'Create, update and delete tax regimes, and set which rates belong to each.'
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_SETTINGS_VIEW,
		label: 'Read tax settings',
		group: 'GENERAL',
		description: 'Read the tax mode, address basis, rounding, tolerances and checks of the organization.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_SETTINGS_EDIT,
		label: 'Edit tax settings',
		group: 'ADMINISTRATION',
		description: 'Change the tax mode, address basis, rounding, tolerances and checks of the organization.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_ITEM_OVERRIDES_VIEW,
		label: 'Read item tax overrides',
		group: 'GENERAL',
		description: 'Read the tax overrides of products, variants and product categories.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_ITEM_OVERRIDES_EDIT,
		label: 'Edit item tax overrides',
		group: 'GENERAL',
		description: 'Give a product, variant or product category another category, a specific rate or no tax.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_ACCOUNTS_VIEW,
		label: 'Read tax accounts',
		group: 'GENERAL',
		description: 'Read which ledger account each kind of tax amount goes to.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_ACCOUNTS_EDIT,
		label: 'Edit tax accounts',
		group: 'ADMINISTRATION',
		description:
			'Map ledger accounts and dimensions to the tax amounts of the organization, categories, rates and parts.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_DOCUMENT_OVERRIDE,
		label: 'Override document tax',
		group: 'ADMINISTRATION',
		description:
			'Choose the regime of a draft, change the tax of its lines with a reason, and re-tax drafts in bulk.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_REGISTRATIONS_VIEW,
		label: 'Read tax registrations',
		group: 'GENERAL',
		description: 'Read the tax numbers of the organization, its customers, suppliers and sellers.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_REGISTRATIONS_EDIT,
		label: 'Edit tax registrations',
		group: 'GENERAL',
		description: 'Create, update and delete tax registrations, and verify them with an official register.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_REPORTS_VIEW,
		label: 'Read tax reports',
		group: 'GENERAL',
		description: 'Read the tax register, the tax reports, the ledger reconciliation and the tax review.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_REPORTS_EDIT,
		label: 'Edit return layouts',
		group: 'GENERAL',
		description: 'Create, clone and edit the layouts tax returns are computed with.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_PERIODS_VIEW,
		label: 'Read tax periods',
		group: 'GENERAL',
		description: 'Read tax calendars and periods, with their packs and returns.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.TAX_PERIODS_MANAGE,
		label: 'Manage tax periods',
		group: 'ADMINISTRATION',
		description: 'Define tax calendars, and prepare, file and reopen tax periods.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.WITHHOLDING_CATEGORIES_VIEW,
		label: 'Read withholding categories',
		group: 'GENERAL',
		description: 'Read withholding categories, their rates and the parties and items they are assigned to.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.WITHHOLDING_CATEGORIES_EDIT,
		label: 'Edit withholding categories',
		group: 'GENERAL',
		description: 'Create, update and delete withholding categories, their rates and their assignments.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.WITHHOLDING_CERTIFICATES_EDIT,
		label: 'Edit withholding certificates',
		group: 'GENERAL',
		description: 'Record and update the reduced-rate certificates of parties.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.WITHHOLDING_ENTRIES_VIEW,
		label: 'Read withholding entries',
		group: 'GENERAL',
		description: 'Read withholding entries, and preview what a document or payment would withhold.',
		defaultFor: ACCOUNTANTS
	},
	{
		value: TAX_PERMISSION_VALUES.WITHHOLDING_ENTRIES_ADJUST,
		label: 'Adjust withholding',
		group: 'ADMINISTRATION',
		description:
			'Force or waive withholding on a draft with a reason, and correct a recorded entry by an adjusting entry.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TAX_PERMISSION_VALUES.WITHHOLDING_REMIT,
		label: 'Remit withholding',
		group: 'ADMINISTRATION',
		description: 'Build and pay withholding remittances to the authorities, and issue withholding statements.',
		defaultFor: ADMINISTRATORS
	}
];
