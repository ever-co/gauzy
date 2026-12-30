import { PluginSettingContribution } from '@gauzy/plugin';

/** The setting keys this plugin reads. */
export const AccountingSetting = {
	ALLOW_UNREVIEWED_TEMPLATES: 'accounting.allowUnreviewedTemplates',
	MAX_ACTIVE_DIMENSIONS: 'accounting.maxActiveDimensions',
	MAX_LEDGER_BOOKS: 'accounting.maxLedgerBooks',
	MAX_LINE_SHARES: 'accounting.maxLineShares',
	CHART_CODE_REQUIRED: 'accounting.chart.codeRequired',
	CHART_CODE_MASK: 'accounting.chart.codeMask',
	CHART_ALLOW_LOCAL_ACCOUNTS: 'accounting.chart.allowLocalAccounts',
	CHART_ALLOW_DETACH: 'accounting.chart.allowDetach',
	FISCAL_YEAR_AUTO_NEXT_YEAR_DAYS: 'accounting.fiscalYear.autoNextYearDays',
	LOCK_ORGANIZATION_CURRENCY: 'accounting.lockOrganizationCurrency',
	SYNC_ORGANIZATION_FISCAL_DATES: 'accounting.syncOrganizationFiscalDates'
} as const;

/** The declared defaults, in the shape the services read them. The code mask has none: any code is accepted. */
export const ACCOUNTING_SETTING_DEFAULTS = {
	allowUnreviewedTemplates: false,
	maxActiveDimensions: 12,
	maxLedgerBooks: 6,
	maxLineShares: 20,
	chartCodeRequired: false,
	chartAllowLocalAccounts: true,
	chartAllowDetach: true,
	fiscalYearAutoNextYearDays: 30,
	lockOrganizationCurrency: false,
	syncOrganizationFiscalDates: false
} as const;

/**
 * The settings this plugin declares. The value always comes from the platform settings store; the `default` here is
 * the fallback the code is written against. The two that reach the organization record, the currency lock and the
 * fiscal dates, are off: the record is edited as it is without the plugin.
 */
export const ACCOUNTING_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: AccountingSetting.ALLOW_UNREVIEWED_TEMPLATES,
		type: 'boolean',
		default: ACCOUNTING_SETTING_DEFAULTS.allowUnreviewedTemplates,
		scope: 'TENANT',
		description: 'Offer the chart templates no accountant has reviewed yet, marked as such.'
	},
	{
		key: AccountingSetting.MAX_ACTIVE_DIMENSIONS,
		type: 'number',
		default: ACCOUNTING_SETTING_DEFAULTS.maxActiveDimensions,
		scope: 'ORGANIZATION',
		description: 'The most analytic dimensions an organization may have active at a time.'
	},
	{
		key: AccountingSetting.MAX_LEDGER_BOOKS,
		type: 'number',
		default: ACCOUNTING_SETTING_DEFAULTS.maxLedgerBooks,
		scope: 'ORGANIZATION',
		description: 'The most ledger books an organization may have active at a time, the primary one included.'
	},
	{
		key: AccountingSetting.MAX_LINE_SHARES,
		type: 'number',
		default: ACCOUNTING_SETTING_DEFAULTS.maxLineShares,
		scope: 'ORGANIZATION',
		description: 'The most shares one line may be split into over the values of a dimension.'
	},
	{
		key: AccountingSetting.CHART_CODE_REQUIRED,
		type: 'boolean',
		default: ACCOUNTING_SETTING_DEFAULTS.chartCodeRequired,
		scope: 'ORGANIZATION',
		description: 'Refuse an account without a code.'
	},
	{
		key: AccountingSetting.CHART_CODE_MASK,
		type: 'string',
		scope: 'ORGANIZATION',
		description: 'The shape an account code must have. Empty accepts any code.'
	},
	{
		key: AccountingSetting.CHART_ALLOW_LOCAL_ACCOUNTS,
		type: 'boolean',
		default: ACCOUNTING_SETTING_DEFAULTS.chartAllowLocalAccounts,
		scope: 'ORGANIZATION',
		description: 'Let the organizations that follow this chart add accounts of their own under its groups.'
	},
	{
		key: AccountingSetting.CHART_ALLOW_DETACH,
		type: 'boolean',
		default: ACCOUNTING_SETTING_DEFAULTS.chartAllowDetach,
		scope: 'ORGANIZATION',
		description:
			'Let the organizations that follow this chart stop following it, for one account or the whole chart.'
	},
	{
		key: AccountingSetting.FISCAL_YEAR_AUTO_NEXT_YEAR_DAYS,
		type: 'number',
		default: ACCOUNTING_SETTING_DEFAULTS.fiscalYearAutoNextYearDays,
		scope: 'ORGANIZATION',
		description: 'Days before the last open fiscal year ends at which the next one is created.'
	},
	{
		key: AccountingSetting.LOCK_ORGANIZATION_CURRENCY,
		type: 'boolean',
		default: ACCOUNTING_SETTING_DEFAULTS.lockOrganizationCurrency,
		scope: 'ORGANIZATION',
		description: "Refuse a change of the organization's currency once its books are live."
	},
	{
		key: AccountingSetting.SYNC_ORGANIZATION_FISCAL_DATES,
		type: 'boolean',
		default: ACCOUNTING_SETTING_DEFAULTS.syncOrganizationFiscalDates,
		scope: 'ORGANIZATION',
		description: "Keep the organization's fiscal dates equal to those of its current fiscal year."
	}
];
