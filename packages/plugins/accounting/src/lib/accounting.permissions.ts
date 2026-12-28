import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * Carries a permission value this plugin declares.
 *
 * The platform's permission catalogue is a closed enumeration this package must not edit: a contributed value is
 * unioned into it at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param value The permission value.
 * @returns The value in the shape the guard reads its metadata in.
 */
function permission(value: string): PermissionsEnum {
	return value as PermissionsEnum;
}

/** The permissions the accounting routes are guarded with. Importing, merging and posting an opening balance are keys of their own. */
export const AccountingPermissions = {
	ACCOUNTING_CHART_VIEW: permission('ACCOUNTING_CHART_VIEW'),
	ACCOUNTING_CHART_EDIT: permission('ACCOUNTING_CHART_EDIT'),
	ACCOUNTING_CHART_IMPORT: permission('ACCOUNTING_CHART_IMPORT'),
	ACCOUNTING_CHART_MERGE: permission('ACCOUNTING_CHART_MERGE'),
	ACCOUNTING_SETTINGS_EDIT: permission('ACCOUNTING_SETTINGS_EDIT'),
	ACCOUNTING_FISCAL_YEAR_VIEW: permission('ACCOUNTING_FISCAL_YEAR_VIEW'),
	ACCOUNTING_FISCAL_YEAR_EDIT: permission('ACCOUNTING_FISCAL_YEAR_EDIT'),
	ACCOUNTING_LEDGER_BOOK_EDIT: permission('ACCOUNTING_LEDGER_BOOK_EDIT'),
	ANALYTIC_DIMENSION_VIEW: permission('ANALYTIC_DIMENSION_VIEW'),
	ANALYTIC_DIMENSION_EDIT: permission('ANALYTIC_DIMENSION_EDIT'),
	ACCOUNTING_OPENING_BALANCE_EDIT: permission('ACCOUNTING_OPENING_BALANCE_EDIT'),
	ACCOUNTING_OPENING_BALANCE_POST: permission('ACCOUNTING_OPENING_BALANCE_POST'),
	ACCOUNTING_ACCOUNT_POST_RESTRICTED: permission('ACCOUNTING_ACCOUNT_POST_RESTRICTED')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const ADMINISTRATORS_MANAGERS_AND_EMPLOYEES: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned; an existing tenant receives it from the grant step that ships with the first route reading it.
 *
 * Managers and employees can view the dimensions, so that expense and time screens can offer their values.
 */
export const ACCOUNTING_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: AccountingPermissions.ACCOUNTING_CHART_VIEW,
		label: 'View the chart of accounts',
		group: 'GENERAL',
		description:
			'Browse and export the accounts, their types, categories and templates, the ledger books and the readiness check.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_CHART_EDIT,
		label: 'Edit the chart of accounts',
		group: 'GENERAL',
		description:
			'Change accounts, categories and default accounts, apply a template, copy a chart or follow that of a parent organization.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_CHART_IMPORT,
		label: 'Import a chart of accounts',
		group: 'GENERAL',
		description: 'Create or replace a chart of accounts from an uploaded file.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_CHART_MERGE,
		label: 'Merge accounts',
		group: 'GENERAL',
		description: 'Merge posting accounts into one after a preview, and undo a merge.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_SETTINGS_EDIT,
		label: 'Edit accounting settings',
		group: 'GENERAL',
		description: 'Run the accounting setup, choose its options and take an organization live.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_FISCAL_YEAR_VIEW,
		label: 'View fiscal years',
		group: 'GENERAL',
		description: 'See the fiscal years of an organization and their periods.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_FISCAL_YEAR_EDIT,
		label: 'Edit fiscal years',
		group: 'GENERAL',
		description: 'Create and open fiscal years and change the boundaries of their periods.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_LEDGER_BOOK_EDIT,
		label: 'Edit ledger books',
		group: 'GENERAL',
		description: 'Add, change and archive the parallel ledger books of an organization.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ANALYTIC_DIMENSION_VIEW,
		label: 'View analytic dimensions',
		group: 'GENERAL',
		description: 'See the analytic dimensions and choose their values on a line.',
		defaultFor: ADMINISTRATORS_MANAGERS_AND_EMPLOYEES
	},
	{
		value: AccountingPermissions.ANALYTIC_DIMENSION_EDIT,
		label: 'Edit analytic dimensions',
		group: 'GENERAL',
		description: 'Define dimensions, their values, rules, defaults and splits, and seasonal distributions.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_OPENING_BALANCE_EDIT,
		label: 'Prepare opening balances',
		group: 'GENERAL',
		description: 'Enter, upload and correct a draft of the opening balances.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_OPENING_BALANCE_POST,
		label: 'Post opening balances',
		group: 'GENERAL',
		description: 'Post the prepared opening balances to the ledger, and reverse them.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AccountingPermissions.ACCOUNTING_ACCOUNT_POST_RESTRICTED,
		label: 'Post to restricted accounts',
		group: 'GENERAL',
		description: 'Post by hand to an account that is marked as restricted.',
		defaultFor: ADMINISTRATORS
	}
];
