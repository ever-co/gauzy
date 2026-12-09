import { INTEGRATION_HUB_LIMITS, INTEGRATION_HUB_SETTING_KEYS } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/**
 * The settings this plugin declares, resolved through the platform settings store. Each default keeps today's
 * behaviour: no webhook delivery is removed, no tenant API limit applies, the older gallery address opens the
 * gallery, and the existing integrations' syncs are never paused.
 *
 * `stopOnOwnerDeactivation` is on for a tenant created once the plugin is loaded; the plugin's data step stores it off
 * for every tenant that existed before, so a connection keeps working after the person who made it is deactivated,
 * as today, until an administrator turns it on.
 */
export const INTEGRATION_HUB_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: INTEGRATION_HUB_SETTING_KEYS.DELIVERY_RETENTION_DAYS,
		type: 'number',
		scope: 'TENANT',
		description:
			'Days a webhook delivery is kept, from 7 to 180. Empty keeps every delivery; the counts per subscription and outcome outlive it.'
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.INBOUND_RETENTION_DAYS,
		type: 'number',
		default: INTEGRATION_HUB_LIMITS.logRetentionDays.default,
		scope: 'TENANT',
		description: 'Days an inbound delivery is kept, from 7 to 365.'
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.CALL_LOG_RETENTION_DAYS,
		type: 'number',
		default: INTEGRATION_HUB_LIMITS.logRetentionDays.default,
		scope: 'TENANT',
		description: 'Days an entry of the integration call log is kept, from 7 to 365.'
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.DEAD_LETTER_DAYS,
		type: 'number',
		default: INTEGRATION_HUB_LIMITS.deadLetterDays,
		scope: 'TENANT',
		description: 'Days the dead deliveries of a disabled subscription wait for a replay.'
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.API_LIMITS,
		type: 'json',
		scope: 'TENANT',
		description:
			"The tenant's API limits per minute and per day, for all clients together and per client kind. Empty applies none, so only the deployment's throttling holds."
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.GALLERY_OPENS_CATALOGUE,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: 'Open the connector catalogue from the older gallery address, instead of the gallery.'
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.PAUSE_FAILING_SYNCS,
		type: 'boolean',
		default: false,
		scope: 'ORGANIZATION',
		description: "Pause an existing integration's sync job after 10 failed runs in a row, as a connector's job is."
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION,
		type: 'boolean',
		default: true,
		scope: 'TENANT',
		description: 'Stop the use of a connected account at once when its owner is deactivated.'
	},
	{
		key: INTEGRATION_HUB_SETTING_KEYS.GEOCODING_ADAPTER,
		type: 'string',
		scope: 'TENANT',
		description:
			"The adapter address suggestions and map coordinates come from. Empty uses the deployment's own address lookup."
	}
];
