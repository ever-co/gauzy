import { HrNumberingModeEnum } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads. */
export const HrLifecycleSettingKeys = {
	NUMBERING_MODE: 'hr.numberingMode',
	SEQUENCE_ID: 'hr.sequenceId',
	RETIREMENT_AGE: 'hr.retirementAge',
	RETIREMENT_OVERRIDES: 'hr.retirementOverrides',
	SPAN_MIN: 'hr.spanMin',
	SPAN_MAX: 'hr.spanMax',
	CHART_VISIBLE_TO_ALL: 'hr.chartVisibleToAll',
	CROSS_ORGANIZATION_REPORTING: 'hr.crossOrganizationReporting',
	SELF_EDITABLE_FIELDS: 'hr.selfEditableFields',
	BIRTHDAY_SHARING: 'hr.birthdaySharing',
	REMINDER_OFFSETS: 'hr.reminderOffsets',
	RETENTION: 'hr.retention',
	SUSPENDED_KEEPS_SIGN_IN: 'hr.suspendedKeepsSignIn',
	EMPLOYEES_SEE_ACCESS_LOG: 'hr.employeesSeeAccessLog',
	EVENT_KINDS_REQUIRING_APPROVAL: 'hr.eventKindsRequiringApproval',
	REFUSE_INACTIVE_DATES: 'hr.refuseInactiveDates',
	REPORTING_LINE_IN_MANAGER_SCOPE: 'hr.reportingLineInManagerScope'
} as const;

/** The parts of the own record an employee may edit while the organization has chosen none. */
export const HR_SELF_EDITABLE_FIELDS_DEFAULT: readonly string[] = [
	'personalPhone',
	'personalEmail',
	'addresses',
	'emergencyContacts',
	'education',
	'previousEmployment',
	'payAccounts'
];

/** How many days before each date its reminder goes out. */
export const HR_REMINDER_OFFSETS_DEFAULT: Readonly<Record<string, number>> = {
	probationReview: 14,
	documentExpiry: 30,
	interview: 1
};

/**
 * The settings this plugin declares, resolved per organization. While nothing is stored no personal data is
 * anonymized, no event needs an approval, a date outside an employee's employment is a warning and not a refusal, and
 * what managers see in employee lists and time screens stays as it is today.
 */
export const HR_LIFECYCLE_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: HrLifecycleSettingKeys.NUMBERING_MODE,
		type: 'string',
		default: HrNumberingModeEnum.SERIES,
		scope: 'ORGANIZATION',
		description:
			'How a new employee gets a number: SERIES takes the next one of the numbering series, MANUAL asks for it, NONE gives none.'
	},
	{
		key: HrLifecycleSettingKeys.SEQUENCE_ID,
		type: 'string',
		scope: 'ORGANIZATION',
		description: 'The numbering series employee numbers come from.'
	},
	{
		key: HrLifecycleSettingKeys.RETIREMENT_AGE,
		type: 'number',
		default: 60,
		scope: 'ORGANIZATION',
		description: 'The age at which an employee is expected to retire, used to suggest the retirement date.'
	},
	{
		key: HrLifecycleSettingKeys.RETIREMENT_OVERRIDES,
		type: 'json',
		default: [],
		scope: 'ORGANIZATION',
		description: 'Retirement ages that differ from the general one, for example by country.'
	},
	{
		key: HrLifecycleSettingKeys.SPAN_MIN,
		type: 'number',
		default: 3,
		scope: 'ORGANIZATION',
		description: 'The organization chart marks a manager with fewer direct reports than this.'
	},
	{
		key: HrLifecycleSettingKeys.SPAN_MAX,
		type: 'number',
		default: 10,
		scope: 'ORGANIZATION',
		description: 'The organization chart marks a manager with more direct reports than this.'
	},
	{
		key: HrLifecycleSettingKeys.CHART_VISIBLE_TO_ALL,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Let every employee browse the organization chart, not only holders of its permission.'
	},
	{
		key: HrLifecycleSettingKeys.CROSS_ORGANIZATION_REPORTING,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Let an employee report to a manager in another organization of the same company.'
	},
	{
		key: HrLifecycleSettingKeys.SELF_EDITABLE_FIELDS,
		type: 'string[]',
		default: [...HR_SELF_EDITABLE_FIELDS_DEFAULT],
		scope: 'ORGANIZATION',
		description: 'The parts of their own HR record employees may edit themselves.'
	},
	{
		key: HrLifecycleSettingKeys.BIRTHDAY_SHARING,
		type: 'boolean',
		default: true,
		scope: 'ORGANIZATION',
		description:
			'Show colleagues the day and month of birthdays; each employee can opt out, and the year is never shown.'
	},
	{
		key: HrLifecycleSettingKeys.REMINDER_OFFSETS,
		type: 'json',
		default: { ...HR_REMINDER_OFFSETS_DEFAULT },
		scope: 'ORGANIZATION',
		description:
			'How many days before a probation review, the expiry of a document and an interview the reminder goes out.'
	},
	{
		key: HrLifecycleSettingKeys.RETENTION,
		type: 'json',
		scope: 'ORGANIZATION',
		description:
			'How many years after the end of work each group of personal data is kept before it is anonymized; nothing is while this is empty.'
	},
	{
		key: HrLifecycleSettingKeys.SUSPENDED_KEEPS_SIGN_IN,
		type: 'boolean',
		default: true,
		scope: 'ORGANIZATION',
		description: 'Let a suspended employee still sign in.'
	},
	{
		key: HrLifecycleSettingKeys.EMPLOYEES_SEE_ACCESS_LOG,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Show employees who read their personal data.'
	},
	{
		key: HrLifecycleSettingKeys.EVENT_KINDS_REQUIRING_APPROVAL,
		type: 'string[]',
		default: [],
		scope: 'ORGANIZATION',
		description: 'The kinds of HR event that wait for an approval before they are applied.'
	},
	{
		key: HrLifecycleSettingKeys.REFUSE_INACTIVE_DATES,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description:
			'Refuse time off, shifts and other records dated outside the employment of an employee, instead of warning.'
	},
	{
		key: HrLifecycleSettingKeys.REPORTING_LINE_IN_MANAGER_SCOPE,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description:
			'Show managers their direct and indirect reports in employee lists and time screens, besides the teams and projects they manage.'
	}
];
