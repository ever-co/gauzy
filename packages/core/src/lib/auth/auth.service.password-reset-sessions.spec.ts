/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { BadRequestException } from '@nestjs/common';
import { RolesEnum } from '@gauzy/contracts';
import { MultiORMEnum } from '../core/utils';
import { RefreshTokenService } from '../refresh-token/refresh-token.service';
import { AuthService } from './auth.service';
import { signPurposeToken, TokenPurposeEnum } from './purpose-token';

/**
 * `POST /auth/refresh-token` accepts a refresh token only while its record in the token store is active. A password
 * reset therefore revokes every refresh token of the user, after the new hash is written, so that no session opened
 * before the reset can refresh after it.
 */

const USER = {
	id: 'user-1',
	email: 'member@corp.test',
	tenantId: '9a000000-0000-4000-8000-00000000000a',
	tenant: { id: '9a000000-0000-4000-8000-00000000000a', name: 'Tenant' },
	role: { name: RolesEnum.EMPLOYEE }
};

/** The reset route, plus the stubbed collaborators the tests inspect. */
type ResetRoute = Pick<AuthService, 'resetPassword'> & Record<string, any>;

/** An AuthService wired with only what the reset route touches. */
function buildService(): ResetRoute {
	const service: any = Object.create(AuthService.prototype);
	Object.defineProperty(service, 'ormType', { get: () => MultiORMEnum.TypeORM });
	service.logger = { error: jest.fn(), warn: jest.fn(), log: jest.fn(), debug: jest.fn() };
	service.typeOrmPasswordResetRepository = { delete: jest.fn(async () => ({ affected: 1 })) };
	service.commandBus = { execute: jest.fn(async () => ({ id: 'reset-record', expired: false })) };
	service.passwordHashService = { hash: jest.fn(async () => '$2b$10$new-hash') };
	service.userService = {
		findOneByIdString: jest.fn(async (id: string) => (id === USER.id ? USER : null)),
		changePassword: jest.fn(async () => undefined)
	};
	service.refreshTokenService = { revokeAll: jest.fn(async () => 2) };
	return service;
}

const resetRequest = () =>
	({
		token: signPurposeToken(
			TokenPurposeEnum.PASSWORD_RESET,
			{ id: USER.id, tenantId: USER.tenantId },
			{ expiresIn: '10m' }
		),
		password: 'new-password'
	}) as any;

afterEach(() => jest.restoreAllMocks());

describe('AuthService.resetPassword — refresh tokens', () => {
	it('revokes every refresh token of the user, after writing the new hash', async () => {
		const service = buildService();

		await expect(service.resetPassword(resetRequest())).resolves.toBe(true);

		expect(service.refreshTokenService.revokeAll).toHaveBeenCalledTimes(1);
		expect(service.refreshTokenService.revokeAll).toHaveBeenCalledWith(USER.id, 'Password reset');
		const [hashWrite] = service.userService.changePassword.mock.invocationCallOrder;
		const [revocation] = service.refreshTokenService.revokeAll.mock.invocationCallOrder;
		expect(hashWrite).toBeLessThan(revocation);
	});

	it('answers the reset as failed when the refresh tokens cannot be revoked', async () => {
		const service = buildService();
		service.refreshTokenService.revokeAll.mockRejectedValueOnce(new Error('token store unavailable'));

		await expect(service.resetPassword(resetRequest())).rejects.toThrow(
			new BadRequestException('Password Reset Failed.')
		);
	});
});

describe('RefreshTokenService.revokeAll', () => {
	it('revokes the user’s active refresh tokens through the refresh-token store', async () => {
		const refreshTokens: any = Object.create(RefreshTokenService.prototype);
		refreshTokens.tokenService = { revokeAllUserTokens: jest.fn(async () => 3) };

		await expect(refreshTokens.revokeAll(USER.id, 'Password reset')).resolves.toBe(3);

		expect(refreshTokens.tokenService.revokeAllUserTokens).toHaveBeenCalledWith(
			USER.id,
			undefined,
			'Password reset'
		);
	});
});
