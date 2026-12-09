import { ADVANCED_ACCESS_SETTING_KEYS } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

const KEYS = ADVANCED_ACCESS_SETTING_KEYS;

/**
 * The tenant settings this plugin declares, resolved through the platform settings store. Each default keeps today's
 * behaviour: uploads are narrowed by nothing and no metadata is stripped, public files and attachment deletion work
 * as today, sharing is allowed, links and personal keys have no maximum validity, a role still in use can be
 * deactivated after its holders are listed, and self-service account deletion stays the confirm-and-delete flow.
 */
export const ADVANCED_ACCESS_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: KEYS.UPLOAD_ALLOWED_EXTENSIONS,
		type: 'string[]',
		scope: 'TENANT',
		description: "File extensions allowed for uploads, within the platform's safe list. Empty narrows nothing."
	},
	{
		key: KEYS.UPLOAD_MAX_SIZE_MB,
		type: 'number',
		scope: 'TENANT',
		description: "The largest upload in megabytes, at most the platform's limit. Empty keeps the platform's limit."
	},
	{
		key: KEYS.UPLOAD_STRIP_IMAGE_METADATA,
		type: 'boolean',
		default: false,
		scope: 'TENANT',
		description: 'Remove location, camera and other metadata from uploaded images.'
	},
	{
		key: KEYS.UPLOAD_GUEST_RECORD_TYPES,
		type: 'string[]',
		scope: 'TENANT',
		description:
			'The record types that accept uploads from portal users and guests. Empty keeps what they upload today.'
	},
	{
		key: KEYS.UPLOAD_PUBLIC_FILE_ROLES,
		type: 'string[]',
		scope: 'TENANT',
		description: 'The roles that may make a file public. Empty keeps who may do it today.'
	},
	{
		key: KEYS.UPLOAD_PRIVATE_BY_DEFAULT,
		type: 'boolean',
		default: false,
		scope: 'TENANT',
		description: 'Keep every new file private until someone makes it public.'
	},
	{
		key: KEYS.UPLOAD_PROTECT_CONFIRMED_ATTACHMENTS,
		type: 'boolean',
		default: false,
		scope: 'TENANT',
		description: 'Refuse to delete the attachments of confirmed documents.'
	},
	{
		key: KEYS.SECURITY_CONTACT,
		type: 'json',
		scope: 'TENANT',
		description:
			'The security contacts, policy link, languages and expiry published at the standard well-known address. Empty publishes nothing.'
	},
	{
		key: KEYS.IMPERSONATION_NOTIFY_TARGET,
		type: 'boolean',
		default: true,
		scope: 'TENANT',
		description: 'Tell a user when someone acts as them.'
	},
	{
		key: KEYS.SHARING_ENABLED,
		type: 'boolean',
		default: true,
		scope: 'TENANT',
		description: 'Let people share records with users, teams and roles.'
	},
	{
		key: KEYS.LINKS_MAX_DAYS,
		type: 'number',
		scope: 'TENANT',
		description:
			'The longest validity of a new public link, in days. Empty sets no maximum, so a link may never expire.'
	},
	{
		key: KEYS.ROLES_REFUSE_DEACTIVATE_IN_USE,
		type: 'boolean',
		default: false,
		scope: 'TENANT',
		description: 'Refuse to deactivate a role while users still hold it, instead of listing them and going through.'
	},
	{
		key: KEYS.KEYS_REQUIRE_EXPIRY,
		type: 'boolean',
		default: false,
		scope: 'TENANT',
		description: 'Require an expiry on personal API keys created from now on.'
	},
	{
		key: KEYS.KEYS_MAX_DAYS,
		type: 'number',
		scope: 'TENANT',
		description: 'The longest validity of a new personal API key, in days. Empty sets no maximum.'
	},
	{
		key: KEYS.PRIVACY_ACCOUNT_DELETION_AS_ERASURE,
		type: 'boolean',
		default: false,
		scope: 'TENANT',
		description: 'Handle a self-service account deletion as an erasure request when privacy requests are on.'
	}
];
