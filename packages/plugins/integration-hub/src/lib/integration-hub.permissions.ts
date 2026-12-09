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

/** The permissions the hub routes are guarded with. The existing `WEBHOOKS_*` and integration keys stay as they are. */
export const IntegrationHubPermissions = {
	INTEGRATION_HUB_VIEW: permission('INTEGRATION_HUB_VIEW'),
	INTEGRATION_CONNECTOR_MANAGE: permission('INTEGRATION_CONNECTOR_MANAGE'),
	INTEGRATION_SYNC_MANAGE: permission('INTEGRATION_SYNC_MANAGE'),
	INTEGRATION_LOG_VIEW: permission('INTEGRATION_LOG_VIEW'),
	INTEGRATION_OAUTH_APP_MANAGE: permission('INTEGRATION_OAUTH_APP_MANAGE'),
	INTEGRATION_CONNECTED_ACCOUNT_CONNECT: permission('INTEGRATION_CONNECTED_ACCOUNT_CONNECT'),
	INTEGRATION_INBOUND_ENDPOINT_MANAGE: permission('INTEGRATION_INBOUND_ENDPOINT_MANAGE'),
	INTEGRATION_STORAGE_TARGET_MANAGE: permission('INTEGRATION_STORAGE_TARGET_MANAGE'),
	INTEGRATION_API_LIMITS_MANAGE: permission('INTEGRATION_API_LIMITS_MANAGE')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const ADMINISTRATORS_AND_MANAGERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];
const ADMINISTRATORS_AND_EMPLOYEES: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned; an existing tenant receives it from the grant step that ships with the first route reading it.
 */
export const INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: IntegrationHubPermissions.INTEGRATION_HUB_VIEW,
		label: 'View the integration hub',
		group: 'GENERAL',
		description: 'Open the API catalogue, the connector catalogue, API usage and health scores.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_CONNECTOR_MANAGE,
		label: 'Manage connectors',
		group: 'GENERAL',
		description: 'Connect, configure, pause and disconnect connectors and run their health checks.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_SYNC_MANAGE,
		label: 'Manage sync jobs',
		group: 'GENERAL',
		description: 'Edit, run and pause the sync jobs of a connection and retry, resolve or ignore their issues.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_LOG_VIEW,
		label: 'View the integration call log',
		group: 'GENERAL',
		description: 'Search and export the requests to and from outside services, redacted.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_OAUTH_APP_MANAGE,
		label: 'Manage sign-in applications',
		group: 'GENERAL',
		description: 'Register outside sign-in applications and manage the accounts connected for the organization.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_CONNECTED_ACCOUNT_CONNECT,
		label: 'Connect own accounts',
		group: 'GENERAL',
		description:
			'Connect, refresh and remove your own accounts at outside services and choose which features use them.',
		defaultFor: ADMINISTRATORS_AND_EMPLOYEES
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_INBOUND_ENDPOINT_MANAGE,
		label: 'Manage inbound endpoints',
		group: 'GENERAL',
		description: 'Create, rotate and remove inbound endpoints and reprocess their failed deliveries.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_STORAGE_TARGET_MANAGE,
		label: 'Manage storage targets',
		group: 'GENERAL',
		description: 'Add, verify and remove storage targets and choose the default target of each purpose.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: IntegrationHubPermissions.INTEGRATION_API_LIMITS_MANAGE,
		label: 'Manage API limits',
		group: 'GENERAL',
		description: "Set the tenant's API limits per minute and per day, within the deployment's maximum.",
		defaultFor: ADMINISTRATORS
	}
];
