import { AssetJournalGrouping, AssetLockedPeriodHandling, IFixedAssetSettings } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads, by the name each has in {@link IFixedAssetSettings}. */
export const FixedAssetsSettingKeys = {
	automaticPosting: 'fixedAssets.automaticPosting',
	journalGrouping: 'fixedAssets.journalGrouping',
	lockedPeriodHandling: 'fixedAssets.lockedPeriodHandling',
	acknowledgementEscalationDays: 'fixedAssets.acknowledgementEscalationDays',
	idleDays: 'fixedAssets.idleDays'
} as const satisfies Record<keyof IFixedAssetSettings, string>;

/** The rules of an organization that has set none: nothing is posted until a person runs depreciation. */
export const FIXED_ASSETS_SETTING_DEFAULTS: Readonly<IFixedAssetSettings> = {
	automaticPosting: false,
	journalGrouping: AssetJournalGrouping.PER_RUN,
	lockedPeriodHandling: AssetLockedPeriodHandling.SKIP,
	acknowledgementEscalationDays: 5,
	idleDays: 90
};

/** The settings this plugin declares, resolved per organization. They are read only while the feature is on. */
export const FIXED_ASSETS_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: FixedAssetsSettingKeys.automaticPosting,
		type: 'boolean',
		default: FIXED_ASSETS_SETTING_DEFAULTS.automaticPosting,
		scope: 'ORGANIZATION',
		description: "Post the depreciation lines that are due every day, in the organization's time zone."
	},
	{
		key: FixedAssetsSettingKeys.journalGrouping,
		type: 'string',
		default: FIXED_ASSETS_SETTING_DEFAULTS.journalGrouping,
		scope: 'ORGANIZATION',
		description:
			'PER_RUN posts one journal per run, ledger book, category and cost center; PER_LINE posts one per depreciation line.'
	},
	{
		key: FixedAssetsSettingKeys.lockedPeriodHandling,
		type: 'string',
		default: FIXED_ASSETS_SETTING_DEFAULTS.lockedPeriodHandling,
		scope: 'ORGANIZATION',
		description:
			'SKIP leaves depreciation of a locked period unposted and reports it; POST_ON_FIRST_OPEN_DAY posts it on the first open day.'
	},
	{
		key: FixedAssetsSettingKeys.acknowledgementEscalationDays,
		type: 'number',
		default: FIXED_ASSETS_SETTING_DEFAULTS.acknowledgementEscalationDays,
		scope: 'ORGANIZATION',
		description: 'How many days a new custodian has to acknowledge a hand-over before their manager is asked.'
	},
	{
		key: FixedAssetsSettingKeys.idleDays,
		type: 'number',
		default: FIXED_ASSETS_SETTING_DEFAULTS.idleDays,
		scope: 'ORGANIZATION',
		description: 'After how many days without custodian, lending, usage or movement an asset is listed as idle.'
	}
];
