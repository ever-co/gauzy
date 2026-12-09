import { ADVANCED_ACCESS_PERMISSIONS, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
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

const KEYS = ADVANCED_ACCESS_PERMISSIONS;

/** The permissions the plugin's routes are guarded with. The existing role and permission keys stay as they are. */
export const AdvancedAccessPermissions = {
	ACCESS_BUNDLES_MANAGE: permission(KEYS.ACCESS_BUNDLES_MANAGE),
	ACCESS_PROFILES_MANAGE: permission(KEYS.ACCESS_PROFILES_MANAGE),
	ACCESS_FIELD_RULES_MANAGE: permission(KEYS.ACCESS_FIELD_RULES_MANAGE),
	ACCESS_RECORD_RULES_MANAGE: permission(KEYS.ACCESS_RECORD_RULES_MANAGE),
	ACCESS_RECORD_SHARE: permission(KEYS.ACCESS_RECORD_SHARE),
	ACCESS_PUBLIC_LINKS_CREATE: permission(KEYS.ACCESS_PUBLIC_LINKS_CREATE),
	ACCESS_USER_TYPES_MANAGE: permission(KEYS.ACCESS_USER_TYPES_MANAGE),
	ACCESS_SIGN_IN_POLICIES_MANAGE: permission(KEYS.ACCESS_SIGN_IN_POLICIES_MANAGE),
	ACCESS_IDENTITY_PROVIDERS_MANAGE: permission(KEYS.ACCESS_IDENTITY_PROVIDERS_MANAGE),
	ACCESS_API_KEYS_OWN: permission(KEYS.ACCESS_API_KEYS_OWN),
	ACCESS_API_KEYS_MANAGE: permission(KEYS.ACCESS_API_KEYS_MANAGE),
	ACCESS_AGENTS_MANAGE: permission(KEYS.ACCESS_AGENTS_MANAGE),
	ACCESS_ELEVATION_REQUEST: permission(KEYS.ACCESS_ELEVATION_REQUEST),
	ACCESS_ELEVATION_APPROVE: permission(KEYS.ACCESS_ELEVATION_APPROVE),
	ACCESS_IMPERSONATE: permission(KEYS.ACCESS_IMPERSONATE),
	ACCESS_AUDIT_VIEW: permission(KEYS.ACCESS_AUDIT_VIEW),
	ACCESS_AUDIT_EXPORT: permission(KEYS.ACCESS_AUDIT_EXPORT),
	ACCESS_SECURITY_ALERTS_VIEW: permission(KEYS.ACCESS_SECURITY_ALERTS_VIEW),
	ACCESS_REVIEWS_MANAGE: permission(KEYS.ACCESS_REVIEWS_MANAGE),
	ACCESS_POLICIES_MANAGE: permission(KEYS.ACCESS_POLICIES_MANAGE),
	ACCESS_SIMULATE: permission(KEYS.ACCESS_SIMULATE),
	ACCESS_SECURITY_SETTINGS_MANAGE: permission(KEYS.ACCESS_SECURITY_SETTINGS_MANAGE),
	PRIVACY_REQUESTS_MANAGE: permission(KEYS.PRIVACY_REQUESTS_MANAGE),
	PRIVACY_POLICIES_MANAGE: permission(KEYS.PRIVACY_POLICIES_MANAGE)
} as const;

const SUPER_ADMINS: string[] = [RolesEnum.SUPER_ADMIN];
const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const ADMINISTRATORS_AND_MANAGERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];
const EVERY_WORKING_ROLE: string[] = [
	RolesEnum.SUPER_ADMIN,
	RolesEnum.ADMIN,
	RolesEnum.MANAGER,
	RolesEnum.EMPLOYEE,
	RolesEnum.DATA_ENTRY
];

/** One administration permission, granted to administrators. */
function administration(value: PermissionsEnum, label: string, description: string): PluginPermissionContribution {
	return { value, label, group: 'ADMINISTRATION', description, defaultFor: ADMINISTRATORS };
}

/**
 * The catalogue entries this plugin contributes, with the default grants of the plan. A `defaultFor` role receives
 * the permission when a tenant is provisioned; an existing tenant receives it from the grant step that ships with the
 * first route reading it.
 */
export const ADVANCED_ACCESS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	administration(
		AdvancedAccessPermissions.ACCESS_BUNDLES_MANAGE,
		'Manage role bundles',
		'Define role bundles and custom permissions, and assign bundles to users for a period.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_PROFILES_MANAGE,
		'Manage access profiles',
		'Define access profiles, page gates, delegation and sharing switches, and apply profiles to users.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_FIELD_RULES_MANAGE,
		'Manage field rules',
		'Hide, mask or lock fields of a record type for an audience, and mark sensitive fields.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_RECORD_RULES_MANAGE,
		'Manage record rules',
		'Set which records of a type an audience reads and changes, and restrict users to values of a master.'
	),
	{
		value: AdvancedAccessPermissions.ACCESS_RECORD_SHARE,
		label: 'Share records',
		group: 'GENERAL',
		description: 'Share a record you may share with users, teams or roles, with an optional expiry.',
		defaultFor: EVERY_WORKING_ROLE
	},
	{
		value: AdvancedAccessPermissions.ACCESS_PUBLIC_LINKS_CREATE,
		label: 'Create public links with options',
		group: 'GENERAL',
		description:
			'Create read-only public links to records with an expiry, a recipient code or from the share dialog.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	administration(
		AdvancedAccessPermissions.ACCESS_USER_TYPES_MANAGE,
		'Manage user types',
		'Change whether a user is internal, portal or agent, and set the ceilings of portal and agent users.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_SIGN_IN_POLICIES_MANAGE,
		'Manage sign-in policies',
		'Set sign-in methods, second factors, password rules, lockout, sessions, networks and hours.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_IDENTITY_PROVIDERS_MANAGE,
		'Manage identity providers',
		'Configure social providers, tenant identity providers, directory sync and provisioning tokens.'
	),
	{
		value: AdvancedAccessPermissions.ACCESS_API_KEYS_OWN,
		label: 'Add policies to own API keys',
		group: 'GENERAL',
		description: 'Add scopes, organizations, networks and rates to your own API keys.',
		defaultFor: EVERY_WORKING_ROLE
	},
	administration(
		AdvancedAccessPermissions.ACCESS_API_KEYS_MANAGE,
		'Manage API keys and applications',
		"Create keys for any user or agent, and set the policies of the tenant's keys and applications."
	),
	administration(
		AdvancedAccessPermissions.ACCESS_AGENTS_MANAGE,
		'Manage agent principals',
		'Make, suspend and resume agent principals, and read their usage.'
	),
	{
		value: AdvancedAccessPermissions.ACCESS_ELEVATION_REQUEST,
		label: 'Request elevation',
		group: 'GENERAL',
		description: 'Ask for a bundle you are eligible for, for a few hours, with a reason.',
		defaultFor: EVERY_WORKING_ROLE
	},
	administration(
		AdvancedAccessPermissions.ACCESS_ELEVATION_APPROVE,
		'Approve elevation',
		'Approve or reject the elevation requests of other users.'
	),
	{
		value: AdvancedAccessPermissions.ACCESS_IMPERSONATE,
		label: 'Impersonate users',
		group: 'ADMINISTRATION',
		description: 'Act as a user of lower rank for at most an hour, after a fresh second factor and a reason.',
		defaultFor: SUPER_ADMINS
	},
	administration(
		AdvancedAccessPermissions.ACCESS_AUDIT_VIEW,
		'View the audit trail',
		'Search the audit trail, read the access reports and switch the request log of a key on.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_AUDIT_EXPORT,
		'Export the audit trail',
		'Export audit results as files with their seal proofs.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_SECURITY_ALERTS_VIEW,
		'View security alerts',
		'Receive and handle alerts about unusual sign-ins, exports and deletions.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_REVIEWS_MANAGE,
		'Manage access reviews',
		'Run review campaigns over roles, bundles, keys and agent principals.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_POLICIES_MANAGE,
		'Manage access policies',
		'Export, import, apply and roll back versions of the access set-up.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_SIMULATE,
		'Simulate access',
		'See what a person or a set-up may read and do on a record type or a record, and why.'
	),
	administration(
		AdvancedAccessPermissions.ACCESS_SECURITY_SETTINGS_MANAGE,
		'Manage security settings',
		'Narrow uploads and publish the security contact of the instance.'
	),
	administration(
		AdvancedAccessPermissions.PRIVACY_REQUESTS_MANAGE,
		'Manage privacy requests',
		'File, verify, approve and run data copy and erasure requests.'
	),
	administration(
		AdvancedAccessPermissions.PRIVACY_POLICIES_MANAGE,
		'Manage retention and residency',
		'Set retention policies, legal holds and data residency per record type.'
	)
];
