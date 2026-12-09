import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads. */
export const OrganizationStructureSettingKeys = {
	IN_APP_BRANDING: 'organization.inAppBranding',
	LOCK_CURRENCY_ONCE_DOCUMENTS: 'organization.lockCurrencyOnceDocuments'
} as const;

/**
 * The settings this plugin declares, resolved per organization. Both are off until an administrator turns them on,
 * so the sidebar, the browser tab and currency changes behave as they do today.
 */
export const ORGANIZATION_STRUCTURE_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: OrganizationStructureSettingKeys.IN_APP_BRANDING,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: "Show the organization's brand name, logo and favicon in the sidebar and the browser tab."
	},
	{
		key: OrganizationStructureSettingKeys.LOCK_CURRENCY_ONCE_DOCUMENTS,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description:
			"Refuse a change of the organization's currency once it has confirmed documents, not only ledger journals."
	}
];
