import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads. The default rating scale is marked on the scale itself. */
export const PerformanceReviewsSettingKeys = {
	ALIGNMENT_STRICT: 'performance.alignmentStrict',
	CHECK_IN_REMINDER_DAYS: 'performance.checkInReminderDays',
	ASSISTANT_ENABLED: 'performance.assistantEnabled',
	MIN_GROUP_SIZE: 'performance.minGroupSize',
	BONUS_APPROVERS: 'performance.bonusApprovers'
} as const;

/** Who decides on bonus proposals while approval workflows are off. */
export interface IPerformanceBonusApprovers {
	employeeIds: string[];
	teamIds: string[];
}

/**
 * The settings this plugin declares, resolved per organization. While nothing is stored, goals align as freely as
 * today, the assistant drafts nothing and nobody is asked to approve a bonus.
 */
export const PERFORMANCE_REVIEWS_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: PerformanceReviewsSettingKeys.ALIGNMENT_STRICT,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description:
			'Refuse to align a goal under itself, or under a goal of another review cycle or focus area, instead of marking it.'
	},
	{
		key: PerformanceReviewsSettingKeys.CHECK_IN_REMINDER_DAYS,
		type: 'number',
		default: 14,
		scope: 'ORGANIZATION',
		description: 'Remind the owner of a goal after this many days without an update of a key result.'
	},
	{
		key: PerformanceReviewsSettingKeys.ASSISTANT_ENABLED,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Let managers ask the assistant for a draft summary of a review.'
	},
	{
		key: PerformanceReviewsSettingKeys.MIN_GROUP_SIZE,
		type: 'number',
		default: 5,
		scope: 'ORGANIZATION',
		description: 'Hide the figures of a group with fewer reviews than this from everyone outside HR.'
	},
	{
		key: PerformanceReviewsSettingKeys.BONUS_APPROVERS,
		type: 'json',
		default: { employeeIds: [], teamIds: [] } satisfies IPerformanceBonusApprovers,
		scope: 'ORGANIZATION',
		description: 'The employees and teams that decide on bonus proposals while approval workflows are off.'
	}
];
