import { HolidayDigestFrequencyEnum } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads. */
export const TimeOffPoliciesSettingKeys = {
	APPROVER_MANDATORY: 'timeOff.approverMandatory',
	BACKDATED_LIMIT_DAYS: 'timeOff.backdatedLimitDays',
	REFUSE_OVERLAP: 'timeOff.refuseOverlap',
	REFUSE_INACTIVE_DAYS: 'timeOff.refuseInactiveDays',
	REAPPROVE_ON_GROWTH: 'timeOff.reapproveOnGrowth',
	FORBID_SELF_DECISION: 'timeOff.forbidSelfDecision',
	ABSENCES_VISIBLE_TO_DEPARTMENT: 'timeOff.absencesVisibleToDepartment',
	HOLIDAY_DIGEST: 'timeOff.holidayDigest',
	COMPENSATORY_THRESHOLD_HOURS: 'timeOff.compensatoryThresholdHours',
	APPROVAL_REMINDER_HOURS: 'timeOff.approvalReminderHours',
	COLLISION_LOOKAHEAD_DAYS: 'timeOff.collisionLookaheadDays',
	TRACKED_TIME_WINDOW_WEEKS: 'timeOff.trackedTimeWindowWeeks'
} as const;

/**
 * The settings this plugin declares, resolved per organization. While nothing is stored no request is refused that is
 * accepted today: an overlap, a day outside an employee's work, a late request and a missing approver only warn, an
 * administrator may decide their own request, and an edited approved request stays approved.
 */
export const TIME_OFF_POLICIES_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: TimeOffPoliciesSettingKeys.APPROVER_MANDATORY,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Refuse a time-off request when no approver can be found for the employee.'
	},
	{
		key: TimeOffPoliciesSettingKeys.BACKDATED_LIMIT_DAYS,
		type: 'number',
		scope: 'ORGANIZATION',
		description:
			'How many days in the past a time-off request may start without the permission to backdate; no limit while this is empty.'
	},
	{
		key: TimeOffPoliciesSettingKeys.REFUSE_OVERLAP,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Refuse a request that overlaps another open or approved one of the employee, instead of warning.'
	},
	{
		key: TimeOffPoliciesSettingKeys.REFUSE_INACTIVE_DAYS,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Refuse a request on days the employee does not work here yet or any more, instead of warning.'
	},
	{
		key: TimeOffPoliciesSettingKeys.REAPPROVE_ON_GROWTH,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Send an approved request back for approval when an edit makes it longer.'
	},
	{
		key: TimeOffPoliciesSettingKeys.FORBID_SELF_DECISION,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Stop people from approving or denying their own time-off requests.'
	},
	{
		key: TimeOffPoliciesSettingKeys.ABSENCES_VISIBLE_TO_DEPARTMENT,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Show every member who is off in their department, without the policy or the reason.'
	},
	{
		key: TimeOffPoliciesSettingKeys.HOLIDAY_DIGEST,
		type: 'string',
		default: HolidayDigestFrequencyEnum.NONE,
		scope: 'ORGANIZATION',
		description: 'How often employees are told about coming holidays: NONE, WEEKLY or MONTHLY.'
	},
	{
		key: TimeOffPoliciesSettingKeys.COMPENSATORY_THRESHOLD_HOURS,
		type: 'number',
		default: 2,
		scope: 'ORGANIZATION',
		description: 'Propose compensatory time off when more hours than this are tracked on a rest day or a holiday.'
	},
	{
		key: TimeOffPoliciesSettingKeys.APPROVAL_REMINDER_HOURS,
		type: 'number',
		default: 24,
		scope: 'ORGANIZATION',
		description: 'Remind an approver who has not decided a time-off request after this many hours.'
	},
	{
		key: TimeOffPoliciesSettingKeys.COLLISION_LOOKAHEAD_DAYS,
		type: 'number',
		default: 2,
		scope: 'ORGANIZATION',
		description: 'How many working days after a time off its tasks and deadlines still count as a collision.'
	},
	{
		key: TimeOffPoliciesSettingKeys.TRACKED_TIME_WINDOW_WEEKS,
		type: 'number',
		default: 8,
		scope: 'ORGANIZATION',
		description: 'How many weeks of tracked time the capacity and the projects of an employee are read from.'
	}
];
