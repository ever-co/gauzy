/** The drive settings, read through the registry the platform builds at boot. */
jest.mock('@gauzy/config', () => {
	const { GauzyCorePlugin } = jest.requireActual('@gauzy/plugin');
	const { DOCS_SETTING_CONTRIBUTIONS: settings } = jest.requireActual('./docs.settings');
	class DeclaresDriveSettings {}
	GauzyCorePlugin({ settings })(DeclaresDriveSettings);
	return { ...jest.requireActual('@gauzy/config'), getConfig: () => ({ plugins: [DeclaresDriveSettings] }) };
});

import { Logger } from '@nestjs/common';
import { PluginSettingRegistry } from '@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry';
import { DOCS_SETTING_CONTRIBUTIONS, DriveSettingKeys } from './docs.settings';

/** What an organization that stored nothing gets. */
const DEFAULTS: Record<string, unknown> = {
	'drive.links.enabled': true,
	'drive.links.requirePassword': false,
	'drive.links.maxExpiryDays': 365,
	'drive.links.fileRequests': true,
	'drive.links.allowedDomains': [],
	'drive.links.agentsMayCreate': false,
	'drive.trash.purgeDays': null,
	'drive.trash.autoEmptyDays': null,
	'drive.trash.deleteNeedsManage': false,
	'drive.versions.keepDays': 30,
	'drive.versions.keepCount': 50,
	'drive.quota.defaultUserBytes': 0,
	'drive.preview.maxBytes': 0,
	'drive.webdav.mode': 'READ_WRITE',
	'drive.webdav.exposePages': false,
	'drive.records.limits': {}
};

describe('drive settings', () => {
	let registry: PluginSettingRegistry;

	beforeEach(() => {
		jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		registry = new PluginSettingRegistry();
		registry.onModuleInit();
	});

	afterEach(() => jest.restoreAllMocks());

	it('answer the default of each key while an organization stored nothing', () => {
		const answered = Object.fromEntries(registry.keys.map((key) => [key, registry.decode(key, undefined)]));

		expect(answered).toEqual(DEFAULTS);
		expect(Object.values(DriveSettingKeys).sort()).toEqual(Object.keys(DEFAULTS).sort());
	});

	it('are each described and resolved per organization, and none is a secret', () => {
		for (const setting of DOCS_SETTING_CONTRIBUTIONS) {
			expect({ key: setting.key, scope: setting.scope }).toEqual({ key: setting.key, scope: 'ORGANIZATION' });
			expect(setting.description.length).toBeGreaterThan(0);
			expect(setting.secret).toBeUndefined();
		}
	});

	it('decode a stored value by the type of its key', () => {
		expect(registry.decode(DriveSettingKeys.LINKS_ENABLED, 'false')).toBe(false);
		expect(registry.decode(DriveSettingKeys.TRASH_PURGE_DAYS, '30')).toBe(30);
		expect(registry.decode(DriveSettingKeys.LINKS_ALLOWED_DOMAINS, 'acme.example, globex.example')).toEqual([
			'acme.example',
			'globex.example'
		]);
		expect(registry.decode(DriveSettingKeys.WEBDAV_MODE, 'READ_ONLY')).toBe('READ_ONLY');
		expect(registry.decode(DriveSettingKeys.RECORDS_LIMITS, '{"task":{"maxFiles":20}}')).toEqual({
			task: { maxFiles: 20 }
		});
	});
});
