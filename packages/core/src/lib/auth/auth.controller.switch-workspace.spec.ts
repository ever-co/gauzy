/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';

// The i18n middleware is not part of this test module, and `@I18nLang()` throws without it: the language is fixed.
jest.mock('nestjs-i18n', () => {
	const { createParamDecorator } = jest.requireActual('@nestjs/common');
	return { ...jest.requireActual('nestjs-i18n'), I18nLang: createParamDecorator(() => 'en') };
});

import { CanActivate, INestApplication } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { ID } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TARGET_TENANT_IN_BODY_METADATA } from '../shared/decorators';
import {
	AuthRefreshGuard,
	PermissionGuard,
	RegisterAuthorizationGuard,
	SubscriptionRequiredGuard,
	TenantPermissionGuard
} from '../shared/guards';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { RegistrationPolicyService, SelfRegistrationGuard } from './auth-switches';

/**
 * #12131 at the HTTP boundary: `POST /api/auth/switch-workspace` names the workspace to move to in its body, and the
 * real `TenantPermissionGuard` used to read that workspace as a statement about the caller's own, so every switch to
 * another workspace answered 403. The real controller and the real guard run; the service decides who may reach
 * which workspace, so it is a stand-in here.
 */

const CURRENT_TENANT_ID = '1f3c5a7e-0000-4000-8000-000000000001';
const TARGET_TENANT_ID = '1f3c5a7e-0000-4000-8000-000000000002';
const THIRD_TENANT_ID = '1f3c5a7e-0000-4000-8000-000000000003';
const ROLE_ID = '1f3c5a7e-0000-4000-8000-0000000000aa';
const ORGANIZATION_ID = '1f3c5a7e-0000-4000-8000-0000000000bb';

const allow: CanActivate = { canActivate: () => true };

describe('AuthController — switching workspace through the tenant guard', () => {
	jest.setTimeout(60_000);

	let app: INestApplication;
	const switchWorkspace = jest.fn();
	const switchOrganization = jest.fn();

	beforeAll(async () => {
		const tenantGuard = new TenantPermissionGuard({ get: jest.fn(), set: jest.fn() } as never, new Reflector(), {
			checkRolePermission: jest.fn(async () => true)
		} as never);

		const moduleRef = await Test.createTestingModule({
			controllers: [AuthController],
			providers: [
				{ provide: AuthService, useValue: { switchWorkspace, switchOrganization } },
				{ provide: CommandBus, useValue: { execute: jest.fn() } },
				{ provide: RegistrationPolicyService, useValue: {} }
			]
		})
			.overrideGuard(RegisterAuthorizationGuard)
			.useValue(allow)
			.overrideGuard(SelfRegistrationGuard)
			.useValue(allow)
			.overrideGuard(SubscriptionRequiredGuard)
			.useValue(allow)
			.overrideGuard(AuthRefreshGuard)
			.useValue(allow)
			.overrideGuard(PermissionGuard)
			.useValue(allow)
			.overrideGuard(TenantPermissionGuard)
			.useValue(tenantGuard)
			.compile();

		app = moduleRef.createNestApplication();
		app.setGlobalPrefix('api');
		await app.init();
	});

	afterAll(() => app?.close());

	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(CURRENT_TENANT_ID as unknown as ID);
		jest.spyOn(RequestContext, 'currentRoleId').mockReturnValue(ROLE_ID as unknown as ID);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		switchWorkspace.mockReset().mockImplementation(async (tenantId: ID) => ({ token: `token-of-${tenantId}` }));
		switchOrganization.mockReset().mockResolvedValue({ token: 'organization-token' });
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('hands the workspace named in the body to the switch, with the caller’s own Tenant-Id header', async () => {
		const response = await request(app.getHttpServer())
			.post('/api/auth/switch-workspace')
			.set('Tenant-Id', CURRENT_TENANT_ID)
			.send({ tenantId: TARGET_TENANT_ID })
			.expect(200);

		expect(response.body).toEqual({ token: `token-of-${TARGET_TENANT_ID}` });
		expect(switchWorkspace).toHaveBeenCalledWith(TARGET_TENANT_ID);
	});

	it('does the same without a Tenant-Id header', async () => {
		await request(app.getHttpServer())
			.post('/api/auth/switch-workspace')
			.send({ tenantId: TARGET_TENANT_ID })
			.expect(200);

		expect(switchWorkspace).toHaveBeenCalledWith(TARGET_TENANT_ID);
	});

	it('still refuses a Tenant-Id header that names another workspace than the caller’s', async () => {
		await request(app.getHttpServer())
			.post('/api/auth/switch-workspace')
			.set('Tenant-Id', THIRD_TENANT_ID)
			.send({ tenantId: TARGET_TENANT_ID })
			.expect(403);

		expect(switchWorkspace).not.toHaveBeenCalled();
	});

	it('still refuses a query string that names another workspace than the caller’s', async () => {
		await request(app.getHttpServer())
			.post(`/api/auth/switch-workspace?tenantId=${THIRD_TENANT_ID}`)
			.send({ tenantId: TARGET_TENANT_ID })
			.expect(403);

		expect(switchWorkspace).not.toHaveBeenCalled();
	});

	it('keeps refusing a body that names another workspace on the other routes of the controller', async () => {
		await request(app.getHttpServer())
			.post('/api/auth/switch-organization')
			.send({ organizationId: ORGANIZATION_ID, tenantId: TARGET_TENANT_ID })
			.expect(403);

		expect(switchOrganization).not.toHaveBeenCalled();
	});

	it('still serves a body that names the caller’s own workspace on the other routes', async () => {
		await request(app.getHttpServer())
			.post('/api/auth/switch-organization')
			.send({ organizationId: ORGANIZATION_ID, tenantId: CURRENT_TENANT_ID })
			.expect(200);

		expect(switchOrganization).toHaveBeenCalledTimes(1);
	});

	it('marks the switch-workspace handler and no other handler of the controller', () => {
		const marked = Object.getOwnPropertyNames(AuthController.prototype).filter(
			(name) =>
				name !== 'constructor' &&
				Reflect.getMetadata(TARGET_TENANT_IN_BODY_METADATA, AuthController.prototype[name]) === true
		);

		expect(marked).toEqual(['switchWorkspace']);
	});
});
