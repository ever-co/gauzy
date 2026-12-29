import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings of payroll. */
export const PayrollSettingKeys = {
	OWN_PAY_VISIBLE: 'payroll.ownPayVisible',
	UNPROVEN_EXEMPTIONS_AT_YEAR_END: 'payroll.unprovenExemptionsAtYearEnd',
	DOCUMENT_READING: 'payroll.documentReading',
	ASSISTANT_ENABLED: 'payroll.assistantEnabled',
	CONTRACTOR_EMPLOYMENT_TYPE_IDS: 'payroll.contractorEmploymentTypeIds',
	HOURS_OVERRUN_WARN_PERCENT: 'payroll.hoursOverrunWarnPercent',
	STATISTICS_FROM_PAYSLIPS: 'payroll.statisticsFromPayslips',
	ACCOUNTS: 'payroll.accounts'
} as const;

/**
 * The settings this plugin declares, resolved per organization. Each default keeps what the platform does today: no
 * pay is shown to employees, nothing is read from documents or sent to an assistant, and the employee statistics keep
 * their current source.
 */
export const PAYROLL_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: PayrollSettingKeys.OWN_PAY_VISIBLE,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Let employees see their own pay assignment.'
	},
	{
		key: PayrollSettingKeys.UNPROVEN_EXEMPTIONS_AT_YEAR_END,
		type: 'boolean',
		default: true,
		scope: 'ORGANIZATION',
		description: 'Tax the declared exemptions that have no accepted proof at the end of the payroll year.'
	},
	{
		key: PayrollSettingKeys.DOCUMENT_READING,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Propose the amounts of a proof from its attachment; a person confirms them.'
	},
	{
		key: PayrollSettingKeys.ASSISTANT_ENABLED,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Offer drafts of pay formulas from a description; no employee data is sent.'
	},
	{
		key: PayrollSettingKeys.CONTRACTOR_EMPLOYMENT_TYPE_IDS,
		type: 'string[]',
		default: [],
		scope: 'ORGANIZATION',
		description: 'Employment types whose people are contractors and are left out of payroll.'
	},
	{
		key: PayrollSettingKeys.HOURS_OVERRUN_WARN_PERCENT,
		type: 'number',
		default: 25,
		scope: 'ORGANIZATION',
		description: 'Warn when the paid hours of a period exceed the expected hours by this percentage.'
	},
	{
		key: PayrollSettingKeys.STATISTICS_FROM_PAYSLIPS,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Count the salary cost of a month from its confirmed payslips in the employee statistics.'
	},
	{
		key: PayrollSettingKeys.ACCOUNTS,
		type: 'json',
		default: {},
		scope: 'ORGANIZATION',
		description: 'The default payroll payable and employee advance accounts.'
	}
];
