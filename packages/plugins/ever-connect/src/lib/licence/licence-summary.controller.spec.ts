import { RequestMethod } from '@nestjs/common';
import {
	GUARDS_METADATA,
	HEADERS_METADATA,
	METHOD_METADATA,
	MODULE_METADATA,
	PATH_METADATA
} from '@nestjs/common/constants';
import { ROLES_METADATA } from '@gauzy/constants';
import { RoleGuard, TenantPermissionGuard } from '@gauzy/core';
import { EverInstanceModule } from '@gauzy/plugin-ever-instance';
import { EverConnectModule } from '../ever-connect.module';
import { EverConnectEnabledGuard, EverConnectOperatorGuard } from '../guards/ever-connect-operator.guard';
import { EverConnectLicenceSource } from './licence-source';
import { EVER_CONNECT_LICENCE_SOURCE } from './licence-summary';
import { EverConnectLicenceController } from './licence-summary.controller';
import { EverConnectLicenceModule } from './licence-summary.module';

describe('GET /api/ever-connect/licence-summary', () => {
	const handler = EverConnectLicenceController.prototype.summary;

	it('is one read-only route', () => {
		expect(Reflect.getMetadata(PATH_METADATA, EverConnectLicenceController)).toBe('/ever-connect');
		expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('licence-summary');
		expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
		const routes = Object.getOwnPropertyNames(EverConnectLicenceController.prototype).filter(
			(name) =>
				name !== 'constructor' &&
				Reflect.getMetadata(PATH_METADATA, EverConnectLicenceController.prototype[name as 'summary']) !==
					undefined
		);
		expect(routes).toEqual(['summary']);
	});

	it('is for owners and administrators of a tenant, by their role now', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, EverConnectLicenceController)).toEqual([
			TenantPermissionGuard,
			RoleGuard
		]);
		expect(Reflect.getMetadata(ROLES_METADATA, EverConnectLicenceController)).toEqual(['SUPER_ADMIN', 'ADMIN']);
	});

	it('answers where the connection is switched off: neither the switch nor the operator guard is on it', () => {
		const guards = Reflect.getMetadata(GUARDS_METADATA, EverConnectLicenceController) as unknown[];
		expect(guards).not.toContain(EverConnectEnabledGuard);
		expect(guards).not.toContain(EverConnectOperatorGuard);
		expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();
	});

	it('is never stored by a browser or a proxy', () => {
		expect(Reflect.getMetadata(HEADERS_METADATA, handler)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
	});

	it('hands the user and the hosts of the request to the summary, and nothing else', async () => {
		const licence = { summary: jest.fn(async () => ({ state: 'not_connected' })) };
		const controller = new EverConnectLicenceController(licence as never);
		const user = { id: 'u-1', tenantId: 't-1', role: { name: 'ADMIN' } };
		const answer = await controller.summary({
			user,
			headers: {
				host: 'gauzy.acme.com',
				'x-forwarded-host': ['hr.acme.com', ''],
				origin: 'https://hr.acme.com',
				authorization: 'Bearer not-read',
				cookie: 'not-read'
			}
		});
		expect(answer).toEqual({ state: 'not_connected' });
		expect(licence.summary).toHaveBeenCalledWith(user, ['gauzy.acme.com', 'hr.acme.com', 'https://hr.acme.com']);
	});

	it('a request without headers is read as it is', async () => {
		const licence = { summary: jest.fn(async () => ({ state: 'not_connected' })) };
		const controller = new EverConnectLicenceController(licence as never);
		await controller.summary({});
		expect(licence.summary).toHaveBeenCalledWith(undefined, []);
	});
});

describe('the licence summary module', () => {
	it('has the one controller and needs only the installation identity and the role permissions', () => {
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, EverConnectLicenceModule)).toEqual([
			EverConnectLicenceController
		]);
		const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, EverConnectLicenceModule) as unknown[];
		expect(imports).toHaveLength(2);
		expect(imports).toContain(EverInstanceModule);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, EverConnectLicenceModule)).toBeUndefined();
	});

	it('does not import the connection module: it is loaded where the connection is not', () => {
		const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, EverConnectLicenceModule) as unknown[];
		expect(imports).not.toContain(EverConnectModule);
	});

	it('the connection module, where it is loaded, hands its stored connection to the summary', () => {
		const module = EverConnectModule.register({ EVER_CONNECT_ENABLED: 'true' });
		expect(module.global).toBe(true);
		expect(module.exports).toContain(EVER_CONNECT_LICENCE_SOURCE);
		expect(module.providers).toContain(EverConnectLicenceSource);
		expect(module.providers).toContainEqual({
			provide: EVER_CONNECT_LICENCE_SOURCE,
			useExisting: EverConnectLicenceSource
		});
		// The route of the summary is the always-loaded module's, never the connection module's.
		expect(module.controllers).not.toContain(EverConnectLicenceController);
	});
});
