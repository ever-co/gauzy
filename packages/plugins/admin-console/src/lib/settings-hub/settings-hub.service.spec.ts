jest.mock('@gauzy/config', () => ({ environment: {}, getConfig: () => ({ plugins: [] }) }));
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: () => false }));
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/bootstrap/body-parsers'),
	...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
	RequestContext: { hasRole: jest.fn(), hasAnyPermission: jest.fn(), currentUserId: jest.fn() },
	FeatureService: class FeatureService {},
	TenantSettingService: class TenantSettingService {}
}));

import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { FeatureService, RequestContext, TenantSettingService } from '@gauzy/core';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { IInstallationProcess } from '../installation/installation-process';
import { SettingsHubRegistry } from './settings-hub.registry';
import { SettingsHubService } from './settings-hub.service';
import { ISettingsHubView } from './settings-hub.types';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

@GauzyCorePlugin({ settings: [{ key: 'stock.reservationTtlMinutes', type: 'number', default: 30 }] })
class StockKeepingPlugin {}

@GauzyCorePlugin({
	features: [{ code: 'FEATURE_ADVANCED_ACCESS', name: 'Advanced access' }],
	settings: [{ key: 'access.sessionMinutes', type: 'number', default: 60 }]
})
class AdvancedAccessPlugin {}

const hasRole = RequestContext.hasRole as jest.Mock;
const hasAnyPermission = RequestContext.hasAnyPermission as jest.Mock;
const currentUserId = RequestContext.currentUserId as jest.Mock;

function signedIn(options: { permissions: string[]; superAdmin?: boolean }) {
	hasRole.mockImplementation((role: string) => options.superAdmin === true && role === RolesEnum.SUPER_ADMIN);
	hasAnyPermission.mockImplementation((wanted: string[]) =>
		wanted.some((permission) => options.permissions.includes(permission))
	);
	currentUserId.mockReturnValue(MARIE);
}

function serviceOver(options: { enabledFeatures?: string[]; tenants?: number } = {}) {
	const enabled = options.enabledFeatures ?? [];
	const features = { isFeatureEnabled: jest.fn(async (code: string) => enabled.includes(code)) };
	const tenantSettings = { countTenants: jest.fn(async () => options.tenants ?? 1) };
	const installation: IInstallationProcess = {
		env: {},
		environment: {} as never,
		plugins: () => [StockKeepingPlugin, AdvancedAccessPlugin]
	};
	const service = new SettingsHubService(
		new SettingsHubRegistry(),
		features as unknown as FeatureService,
		tenantSettings as unknown as TenantSettingService,
		installation
	);
	return { service, features, tenantSettings };
}

function pageKeys(view: ISettingsHubView): string[] {
	return view.areas.flatMap((area) => area.pages.map((page) => page.key));
}

describe('SettingsHubService', () => {
	const env = process.env;

	beforeEach(() => {
		process.env = { ...env };
		delete process.env['EVER_OPERATOR_USER_IDS'];
	});

	afterAll(() => {
		process.env = env;
	});

	it("lists the pages the user's permissions open, and a plugin's section while its feature is on", async () => {
		signedIn({ permissions: [PermissionsEnum.TENANT_SETTING] });
		const { service } = serviceOver({ enabledFeatures: ['FEATURE_ADVANCED_ACCESS'] });

		const view = await service.find();

		expect(pageKeys(view)).toEqual([
			'settings-api-tokens',
			'settings-monitoring',
			'settings-billing',
			'plugin.AdvancedAccessPlugin'
		]);
	});

	it('keeps from a tenant admin the section of a loaded plugin whose feature is off for the tenant', async () => {
		signedIn({ permissions: [PermissionsEnum.TENANT_SETTING] });
		const { service, features } = serviceOver();

		const view = await service.find('access');

		expect(pageKeys(view)).not.toContain('plugin.AdvancedAccessPlugin');
		expect(JSON.stringify(view)).not.toContain('AdvancedAccess');
		expect(features.isFeatureEnabled).toHaveBeenCalledWith('FEATURE_ADVANCED_ACCESS');
	});

	it("keeps the section of a plugin that declares no feature from a tenant admin, even a super admin's", async () => {
		signedIn({ permissions: [PermissionsEnum.TENANT_SETTING], superAdmin: true });
		process.env['EVER_OPERATOR_USER_IDS'] = 'another-operator-id';
		const { service } = serviceOver({ enabledFeatures: ['FEATURE_ADVANCED_ACCESS'] });

		const view = await service.find('stock');

		expect(pageKeys(view)).toEqual([]);
		expect(JSON.stringify(view)).not.toContain('StockKeeping');
	});

	it('lists the section of a plugin that declares no feature to the operator of the installation', async () => {
		signedIn({ permissions: [PermissionsEnum.TENANT_SETTING], superAdmin: true });
		const { service, tenantSettings } = serviceOver({ tenants: 1 });

		const view = await service.find('stock');

		expect(pageKeys(view)).toEqual(['plugin.StockKeepingPlugin']);
		expect(tenantSettings.countTenants).toHaveBeenCalled();
	});

	it("hides a page whose feature is off for the user's tenant, asking each feature once", async () => {
		signedIn({ permissions: [PermissionsEnum.CUSTOM_SMTP_VIEW, PermissionsEnum.SMS_GATEWAY_VIEW] });
		const { service, features } = serviceOver({ enabledFeatures: ['FEATURE_SMTP'] });

		const view = await service.find();

		expect(pageKeys(view)).toContain('settings-custom-smtp');
		expect(pageKeys(view)).not.toContain('settings-sms-gateways');
		const asked = features.isFeatureEnabled.mock.calls.map(([code]) => code);
		expect(new Set(asked).size).toBe(asked.length);
	});

	it("lists the installation's settings page to the operator, by the rule of the global settings", async () => {
		signedIn({ permissions: [PermissionsEnum.GLOBAL_SETTING], superAdmin: true });
		const { service, tenantSettings } = serviceOver({ tenants: 1 });

		const view = await service.find('installation');

		expect(pageKeys(view)).toEqual(['settings-whats-new', 'admin-installation']);
		expect(tenantSettings.countTenants).toHaveBeenCalled();
	});

	it("keeps the installation's settings page from a super admin who does not operate the installation", async () => {
		signedIn({ permissions: [PermissionsEnum.GLOBAL_SETTING], superAdmin: true });
		process.env['EVER_OPERATOR_USER_IDS'] = 'another-operator-id';
		const { service } = serviceOver();

		const view = await service.find('installation');

		expect(pageKeys(view)).toEqual(['settings-whats-new']);
	});

	it('never asks the operator rule of a user who is not a super admin', async () => {
		signedIn({ permissions: [PermissionsEnum.GLOBAL_SETTING] });
		const { service, tenantSettings } = serviceOver();

		await service.find();

		expect(tenantSettings.countTenants).not.toHaveBeenCalled();
	});

	it('searches the pages by the settings they hold', async () => {
		signedIn({ permissions: [PermissionsEnum.TENANT_SETTING], superAdmin: true });
		const { service } = serviceOver();

		const view = await service.find('reservationTtl');

		expect(view.areas).toEqual([
			{
				area: 'PLUGINS',
				pages: [
					expect.objectContaining({
						key: 'plugin.StockKeepingPlugin',
						settings: [{ key: 'stock.reservationTtlMinutes', description: undefined }]
					})
				]
			}
		]);
	});
});
