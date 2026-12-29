// The strategy only needs these for DI metadata; loading the real modules drags in the whole core
// entity graph, which cannot be required in isolation (pre-existing circular import).
jest.mock('../auth.service', () => ({ AuthService: class AuthService {} }));
jest.mock('../../employee/employee.service', () => ({ EmployeeService: class EmployeeService {} }));
jest.mock('../../user-organization/user-organization.services', () => ({
	UserOrganizationService: class UserOrganizationService {}
}));
jest.mock('../../role/role-authorization.service', () => ({
	RoleAuthorizationService: class RoleAuthorizationService {}
}));

import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { CredentialKind, ICredentialRef } from '@gauzy/contracts';
import { USER_API_TOKEN_CLAIM } from '../user-api-token/user-api-token-session';
import { AuthenticatedUserCache } from './authenticated-user-cache';
import { JwtStrategy } from './jwt.strategy';

/**
 * What a contributor answers may depend on the credential of the request, which the claims that key the reuse of an
 * authenticated user do not name. So the strategy names the credential, and reuses nobody while one is bound.
 */
describe('JwtStrategy and a contributed authorization state', () => {
	const signIn = { id: 'user-1', tenantId: 'tenant' };
	const fromApiToken = { ...signIn, [USER_API_TOKEN_CLAIM]: 'api-token-id' };

	function build(hasContributors: boolean) {
		const attachAuthorizationState = jest.fn(async (user: any, _credential?: ICredentialRef) => user);
		const strategy = new JwtStrategy(
			{
				getAuthenticatedUser: async () => ({
					id: 'user-1',
					tenantId: 'tenant',
					roleId: 'role-1',
					isActive: true,
					isArchived: false
				})
			} as any,
			{ findOneByIdString: jest.fn() } as any,
			{ findOneByOptions: jest.fn() } as any,
			{ hasContributors, attachAuthorizationState } as any,
			new AuthenticatedUserCache({ ttlMs: 60_000, ormType: 'typeorm' })
		);
		const credentials = () => attachAuthorizationState.mock.calls.map(([, credential]) => credential);

		return { strategy, credentials, attachAuthorizationState };
	}

	it('names the API token behind a session, and none for a sign-in', async () => {
		const { strategy, credentials } = build(true);

		await strategy.validate(signIn);
		await strategy.validate(fromApiToken);

		expect(credentials()).toEqual([undefined, { kind: CredentialKind.USER_API_TOKEN, id: 'api-token-id' }]);
	});

	it('judges every request afresh while a contributor is bound', async () => {
		const { strategy, credentials } = build(true);

		const [first, second] = [await strategy.validate(signIn), await strategy.validate(signIn)];

		expect(credentials()).toHaveLength(2);
		expect(second).not.toBe(first);
	});

	it('says it is unavailable, rather than that the token is bad, when a contributor cannot answer now', async () => {
		const { strategy, attachAuthorizationState } = build(true);

		attachAuthorizationState.mockRejectedValueOnce(
			new ServiceUnavailableException('The grants are not available.')
		);
		await expect(strategy.validate(signIn)).rejects.toThrow(ServiceUnavailableException);

		attachAuthorizationState.mockRejectedValueOnce(new Error('The grants could not be read.'));
		await expect(strategy.validate(signIn)).rejects.toThrow(UnauthorizedException);
	});

	it('reuses a user judged moments ago when none is bound', async () => {
		const { strategy, credentials } = build(false);

		await strategy.validate(signIn);
		await strategy.validate(signIn);

		expect(credentials()).toHaveLength(1);
	});
});
