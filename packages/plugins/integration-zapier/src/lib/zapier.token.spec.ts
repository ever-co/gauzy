/**
 * `GET /integration/zapier/token/:integrationId` goes through `getZapierTokenForCurrentUser`, which checks that the
 * caller belongs to the integration's organization before it reads the token setting (the settings lookup itself is
 * scoped to the tenant only).
 */
const mockAssertMembership = jest.fn();

// `@gauzy/core`'s barrel drags in the whole entity graph (pre-existing circular import). Every name it
// gives this file is replaced by a stand-in usable as a class, a decorator factory or a helper.
jest.mock('@gauzy/core', () => {
	function stub(this: unknown) {
		// Called as a decorator factory: hand back a no-op decorator
		return new.target ? undefined : () => undefined;
	}
	return new Proxy(
		{
			DEFAULT_ENTITY_SETTINGS: [],
			PROJECT_TIED_ENTITIES: [],
			RequestContext: {},
			assertCurrentUserBelongsToOrganization: (...args: unknown[]) => mockAssertMembership(...args),
			ReservedKeyValidationPipe: jest.requireActual('@nestjs/common').ValidationPipe
		} as Record<string, unknown>,
		{
			get: (target, name: string) => (name in target ? target[name] : name === '__esModule' ? true : stub)
		}
	);
});

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ZapierController } from './zapier.controller';
import { ZapierService } from './zapier.service';

const INTEGRATION_ID = '7c5d1f3e-1d6a-4c55-9a0e-0f3e2a1b4c5d';
const OTHER_ORGANIZATION = '9e8d7c6b-5a4f-4e3d-9c2b-1a0f9e8d7c6b';
const TOKEN = { settingsName: 'zapier_access_token', settingsValue: '********' };

describe('GET /integration/zapier/token/:integrationId — the organization of the integration', () => {
	let integrationSettings: { findOneByWhereOptions: jest.Mock };
	let integrationTenants: { findOneByOptions: jest.Mock };
	let controller: ZapierController;

	beforeEach(() => {
		mockAssertMembership.mockReset().mockResolvedValue(undefined);
		integrationSettings = { findOneByWhereOptions: jest.fn().mockResolvedValue(TOKEN) };
		integrationTenants = {
			findOneByOptions: jest.fn().mockResolvedValue({ id: INTEGRATION_ID, organizationId: OTHER_ORGANIZATION })
		};
		const service = Object.create(ZapierService.prototype) as ZapierService;
		Object.assign(service, {
			_integrationSettingService: integrationSettings,
			_integrationTenantService: integrationTenants,
			_dataSource: { manager: { name: 'manager' } }
		});
		controller = new ZapierController(service);
	});

	it('refuses a caller who is not a member of the integration’s organization, and reads no token', async () => {
		mockAssertMembership.mockRejectedValue(new ForbiddenException('You are not a member of this organization'));

		await expect(controller.getZapierToken(INTEGRATION_ID)).rejects.toBeInstanceOf(ForbiddenException);

		expect(mockAssertMembership).toHaveBeenCalledWith({ name: 'manager' }, OTHER_ORGANIZATION);
		expect(integrationSettings.findOneByWhereOptions).not.toHaveBeenCalled();
	});

	it('answers an integration that does not exist as not found', async () => {
		integrationTenants.findOneByOptions.mockResolvedValue(null);

		await expect(controller.getZapierToken(INTEGRATION_ID)).rejects.toBeInstanceOf(NotFoundException);
		expect(integrationSettings.findOneByWhereOptions).not.toHaveBeenCalled();
	});

	it('answers a malformed integration id as not found, without looking it up', async () => {
		await expect(controller.getZapierToken('not-a-uuid')).rejects.toBeInstanceOf(NotFoundException);

		expect(integrationTenants.findOneByOptions).not.toHaveBeenCalled();
		expect(integrationSettings.findOneByWhereOptions).not.toHaveBeenCalled();
	});

	it('CONTROL: hands a member of the organization the token setting', async () => {
		await expect(controller.getZapierToken(INTEGRATION_ID)).resolves.toBe(TOKEN);

		expect(mockAssertMembership).toHaveBeenCalledWith({ name: 'manager' }, OTHER_ORGANIZATION);
	});
});
