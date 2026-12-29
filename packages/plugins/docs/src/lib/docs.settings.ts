import { DocumentNetworkDriveModeEnum } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings of the drive. */
export const DriveSettingKeys = {
	LINKS_ENABLED: 'drive.links.enabled',
	LINKS_REQUIRE_PASSWORD: 'drive.links.requirePassword',
	LINKS_MAX_EXPIRY_DAYS: 'drive.links.maxExpiryDays',
	LINKS_FILE_REQUESTS: 'drive.links.fileRequests',
	LINKS_ALLOWED_DOMAINS: 'drive.links.allowedDomains',
	LINKS_AGENTS_MAY_CREATE: 'drive.links.agentsMayCreate',
	TRASH_PURGE_DAYS: 'drive.trash.purgeDays',
	TRASH_AUTO_EMPTY_DAYS: 'drive.trash.autoEmptyDays',
	TRASH_DELETE_NEEDS_MANAGE: 'drive.trash.deleteNeedsManage',
	VERSIONS_KEEP_DAYS: 'drive.versions.keepDays',
	VERSIONS_KEEP_COUNT: 'drive.versions.keepCount',
	QUOTA_DEFAULT_USER_BYTES: 'drive.quota.defaultUserBytes',
	PREVIEW_MAX_BYTES: 'drive.preview.maxBytes',
	WEBDAV_MODE: 'drive.webdav.mode',
	WEBDAV_EXPOSE_PAGES: 'drive.webdav.exposePages',
	RECORDS_LIMITS: 'drive.records.limits'
} as const;

/** What a drive setting says beside its scope, which is the organization for all of them. */
type DriveSetting = Omit<PluginSettingContribution, 'scope'>;

const LINK_SETTINGS: DriveSetting[] = [
	{
		key: DriveSettingKeys.LINKS_ENABLED,
		type: 'boolean',
		default: true,
		description: 'Allow public links, once the deployment switched them on.'
	},
	{
		key: DriveSettingKeys.LINKS_REQUIRE_PASSWORD,
		type: 'boolean',
		default: false,
		description: 'Refuse a public link without a password.'
	},
	{
		key: DriveSettingKeys.LINKS_MAX_EXPIRY_DAYS,
		type: 'number',
		default: 365,
		description: 'The longest a public link may stay open, in days; 0 = no limit, so a link may have no end.'
	},
	{
		key: DriveSettingKeys.LINKS_FILE_REQUESTS,
		type: 'boolean',
		default: true,
		description: 'Allow links that let people without an account upload files.'
	},
	{
		key: DriveSettingKeys.LINKS_ALLOWED_DOMAINS,
		type: 'string[]',
		default: [],
		description:
			'The email domains files may be shared with outside the organization; none listed allows every one.'
	},
	{
		key: DriveSettingKeys.LINKS_AGENTS_MAY_CREATE,
		type: 'boolean',
		default: false,
		description: 'Let AI agents create public links with the permissions of the person they work for.'
	}
];

const TRASH_AND_VERSION_SETTINGS: DriveSetting[] = [
	{
		key: DriveSettingKeys.TRASH_PURGE_DAYS,
		type: 'number',
		default: null,
		description: 'Days between deleting an item forever and erasing it for good (7 to 365); empty = never.'
	},
	{
		key: DriveSettingKeys.TRASH_AUTO_EMPTY_DAYS,
		type: 'number',
		default: null,
		description: 'Days after which archived items are deleted forever (7 to 365); empty = never.'
	},
	{
		key: DriveSettingKeys.TRASH_DELETE_NEEDS_MANAGE,
		type: 'boolean',
		default: false,
		description: 'Allow deleting forever only to people who manage the item.'
	},
	{
		key: DriveSettingKeys.VERSIONS_KEEP_DAYS,
		type: 'number',
		default: 30,
		description: 'File versions younger than this many days are always kept.'
	},
	{
		key: DriveSettingKeys.VERSIONS_KEEP_COUNT,
		type: 'number',
		default: 50,
		description: 'The newest versions of a file that are kept whatever their age.'
	}
];

const STORAGE_SETTINGS: DriveSetting[] = [
	{
		key: DriveSettingKeys.QUOTA_DEFAULT_USER_BYTES,
		type: 'number',
		default: 0,
		description: 'The storage each person may use for their own files, in bytes; 0 = unlimited.'
	},
	{
		key: DriveSettingKeys.PREVIEW_MAX_BYTES,
		type: 'number',
		default: 0,
		description:
			'The largest file shown as a preview, in bytes; a larger one is offered as a download. 0 = no limit.'
	},
	{
		key: DriveSettingKeys.RECORDS_LIMITS,
		type: 'json',
		default: {},
		description: 'By record type: the most files on a record, their types and whether outside users may upload.'
	}
];

const NETWORK_DRIVE_SETTINGS: DriveSetting[] = [
	{
		key: DriveSettingKeys.WEBDAV_MODE,
		type: 'string',
		default: DocumentNetworkDriveModeEnum.READ_WRITE,
		description: 'The network drive, once the deployment switched it on: OFF, READ_ONLY or READ_WRITE.'
	},
	{
		key: DriveSettingKeys.WEBDAV_EXPOSE_PAGES,
		type: 'boolean',
		default: false,
		description: 'List pages on the network drive as read-only Markdown files.'
	}
];

/**
 * The settings of the drive, resolved per organization. Each default keeps what the Documents hub does today: nothing
 * is purged or emptied by itself, no preview or personal storage is capped and no right to delete changes. Links and
 * the network drive are open here because the deployment switches (`GAUZY_DRIVE_PUBLIC_LINKS_ENABLED`,
 * `GAUZY_DRIVE_WEBDAV_ENABLED`) keep both closed first.
 */
export const DOCS_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	...LINK_SETTINGS,
	...TRASH_AND_VERSION_SETTINGS,
	...STORAGE_SETTINGS,
	...NETWORK_DRIVE_SETTINGS
].map((setting) => ({ ...setting, scope: 'ORGANIZATION' as const }));
