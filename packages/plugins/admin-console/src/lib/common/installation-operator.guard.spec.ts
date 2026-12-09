/**
 * The operator rule of the installation routes, over the request's user and the number of tenants.
 *
 * `@gauzy/core` is the operator rule, the error catalogue and a request context the cases set: its barrel boots the
 * whole application graph, and the guard calls nothing else in it.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception'),
	...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
	RequestContext: { hasRole: jest.fn(), currentUserId: jest.fn() },
	TenantSettingService: class TenantSettingService {}
}));

import { HttpStatus } from '@nestjs/common';
import { RolesEnum } from '@gauzy/contracts';
import { ApiErrorCode, ApiException, OPERATOR_USER_IDS_ENV, RequestContext, TenantSettingService } from '@gauzy/core';
import { InstallationOperatorGuard } from './installation-operator.guard';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const PAUL = '6f1c2a40-0000-4000-8000-000000000002';

const context = RequestContext as unknown as { hasRole: jest.Mock; currentUserId: jest.Mock };

/** The guard over an installation with `tenants` tenants, for a signed-in user of the given role. */
function guardFor(options: { tenants: number; userId: string; role: RolesEnum }) {
	const countTenants = jest.fn(async () => options.tenants);
	const tenantSettings = { countTenants } as unknown as TenantSettingService;
	context.currentUserId.mockReturnValue(options.userId);
	context.hasRole.mockImplementation((role: RolesEnum) => role === options.role);
	return { guard: new InstallationOperatorGuard(tenantSettings), countTenants };
}

/** The code and status the guard refused with. */
async function refusalOf(guard: InstallationOperatorGuard): Promise<{ status: number; code: string }> {
	try {
		await guard.canActivate();
	} catch (error) {
		const refusal = error as ApiException;
		return { status: refusal.getStatus(), code: refusal.code };
	}
	throw new Error('The guard let the request through.');
}

describe('InstallationOperatorGuard', () => {
	const listBefore = process.env[OPERATOR_USER_IDS_ENV];

	afterEach(() => {
		if (listBefore === undefined) {
			delete process.env[OPERATOR_USER_IDS_ENV];
			return;
		}
		process.env[OPERATOR_USER_IDS_ENV] = listBefore;
	});

	describe('with no operator list', () => {
		beforeEach(() => {
			delete process.env[OPERATOR_USER_IDS_ENV];
		});

		it('lets the super admin of a single-tenant installation through', async () => {
			const { guard, countTenants } = guardFor({ tenants: 1, userId: MARIE, role: RolesEnum.SUPER_ADMIN });

			await expect(guard.canActivate()).resolves.toBe(true);
			expect(countTenants).toHaveBeenCalledTimes(1);
		});

		it('refuses an administrator of that tenant who is not its super admin', async () => {
			const { guard, countTenants } = guardFor({ tenants: 1, userId: PAUL, role: RolesEnum.ADMIN });

			expect(await refusalOf(guard)).toEqual({
				status: HttpStatus.FORBIDDEN,
				code: ApiErrorCode.ADMIN_OPERATOR_REQUIRED
			});
			expect(countTenants).not.toHaveBeenCalled();
		});

		it('refuses the super admin of every tenant of a multi-tenant installation, saying no operator is named', async () => {
			const { guard } = guardFor({ tenants: 2, userId: MARIE, role: RolesEnum.SUPER_ADMIN });

			expect(await refusalOf(guard)).toEqual({
				status: HttpStatus.FORBIDDEN,
				code: ApiErrorCode.ADMIN_OPERATOR_NOT_NAMED
			});
		});
	});

	describe('with an operator list', () => {
		beforeEach(() => {
			process.env[OPERATOR_USER_IDS_ENV] = ` ${MARIE.toUpperCase()} , someone-else`;
		});

		it('lets a listed super admin through on a multi-tenant installation, without counting tenants', async () => {
			const { guard, countTenants } = guardFor({ tenants: 5, userId: MARIE, role: RolesEnum.SUPER_ADMIN });

			await expect(guard.canActivate()).resolves.toBe(true);
			expect(countTenants).not.toHaveBeenCalled();
		});

		it('refuses a super admin the list does not name, on a single-tenant installation too', async () => {
			const { guard } = guardFor({ tenants: 1, userId: PAUL, role: RolesEnum.SUPER_ADMIN });

			expect(await refusalOf(guard)).toEqual({
				status: HttpStatus.FORBIDDEN,
				code: ApiErrorCode.ADMIN_OPERATOR_REQUIRED
			});
		});

		it('refuses a listed user who is not a super admin', async () => {
			const { guard } = guardFor({ tenants: 5, userId: MARIE, role: RolesEnum.ADMIN });

			expect(await refusalOf(guard)).toEqual({
				status: HttpStatus.FORBIDDEN,
				code: ApiErrorCode.ADMIN_OPERATOR_REQUIRED
			});
		});
	});
});
