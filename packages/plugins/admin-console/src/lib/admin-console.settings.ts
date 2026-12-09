import { IAdminBackupPolicy, IAdminTelemetryChoices, RecurrenceFrequency } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The tenant setting keys the console reads. */
export const AdminConsoleSettingKeys = {
	TELEMETRY_SHARE_USAGE: 'admin.telemetry.shareUsage',
	TELEMETRY_SHARE_PERSONA: 'admin.telemetry.sharePersona',
	BACKUP_SCHEDULE: 'admin.backup.schedule',
	BACKUP_COPIES: 'admin.backup.copies',
	BACKUP_TARGET: 'admin.backup.target',
	BACKUP_ENCRYPT: 'admin.backup.encrypt',
	BACKUP_INCLUDE_FILES: 'admin.backup.includeFiles'
} as const;

/**
 * What a tenant shares until an administrator chooses: anonymous usage yes, persona answers no. The analytics
 * events choice is the tenant's existing analytics setting, so it is not declared here and keeps its default.
 */
export const ADMIN_TELEMETRY_DEFAULTS: IAdminTelemetryChoices = {
	shareUsage: true,
	sharePersona: false
};

/** Daily at 02:00 in the tenant's time zone, 7 copies, to the tenant's file storage, encrypted, with files. */
export const ADMIN_BACKUP_POLICY_DEFAULTS: IAdminBackupPolicy = {
	schedule: { frequency: RecurrenceFrequency.DAILY, interval: 1, time: '02:00' },
	copies: 7,
	target: '',
	encrypt: true,
	includeFiles: true
};

/** The settings this plugin declares, so an administrator overrides any of them per tenant without a code change. */
export const ADMIN_CONSOLE_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: AdminConsoleSettingKeys.TELEMETRY_SHARE_USAGE,
		type: 'boolean',
		default: ADMIN_TELEMETRY_DEFAULTS.shareUsage,
		scope: 'TENANT',
		description: "Include the tenant's anonymous usage counts in the installation's usage report."
	},
	{
		key: AdminConsoleSettingKeys.TELEMETRY_SHARE_PERSONA,
		type: 'boolean',
		default: ADMIN_TELEMETRY_DEFAULTS.sharePersona,
		scope: 'TENANT',
		description: "Include the tenant's persona answers in the installation's usage report."
	},
	{
		key: AdminConsoleSettingKeys.BACKUP_SCHEDULE,
		type: 'json',
		default: ADMIN_BACKUP_POLICY_DEFAULTS.schedule,
		scope: 'TENANT',
		description: "When a tenant backup is taken: a recurrence cadence and a time of day in the tenant's time zone."
	},
	{
		key: AdminConsoleSettingKeys.BACKUP_COPIES,
		type: 'number',
		default: ADMIN_BACKUP_POLICY_DEFAULTS.copies,
		scope: 'TENANT',
		description: 'How many verified backups are kept; older ones are deleted from the target, pinned ones are kept.'
	},
	{
		key: AdminConsoleSettingKeys.BACKUP_TARGET,
		type: 'string',
		default: ADMIN_BACKUP_POLICY_DEFAULTS.target,
		scope: 'TENANT',
		description: "The backup target backups are written to. Empty means the tenant's file storage."
	},
	{
		key: AdminConsoleSettingKeys.BACKUP_ENCRYPT,
		type: 'boolean',
		default: ADMIN_BACKUP_POLICY_DEFAULTS.encrypt,
		scope: 'TENANT',
		description: 'Encrypt each backup with a key of the tenant, kept outside the backup.'
	},
	{
		key: AdminConsoleSettingKeys.BACKUP_INCLUDE_FILES,
		type: 'boolean',
		default: ADMIN_BACKUP_POLICY_DEFAULTS.includeFiles,
		scope: 'TENANT',
		description: "Include the files the tenant's records reference, besides the records."
	}
];
