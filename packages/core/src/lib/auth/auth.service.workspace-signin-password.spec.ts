/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { UnauthorizedException } from '@nestjs/common';
import { decode } from 'jsonwebtoken';
import { AuthService } from './auth.service';
import { TokenPurposeEnum, signPurposeToken } from './purpose-token';

/**
 * A workspace sign-in token opens its workspace for a day, as often as it is presented. It names the password the
 * account had when it was issued, so a changed password closes it, as a password reset closes the open sessions.
 */

const EMAIL = 'marie@example.com';
const TENANT = 'tenant-1';

function build(storedHash: string | null) {
	const stored: Record<string, unknown> = { id: 'user-marie', email: EMAIL, tenantId: TENANT, hash: storedHash };
	const service: any = Object.create(AuthService.prototype);
	Object.assign(service, {
		ormType: 'typeorm',
		logger: { error: jest.fn(), warn: jest.fn() },
		typeOrmUserRepository: {
			findOneOrFail: jest.fn(async () => ({ ...stored })),
			update: jest.fn(async () => undefined)
		},
		employeeService: { findOneByUserId: jest.fn(async () => null) },
		issueWorkspaceSession: jest.fn(async () => ({ token: 'access' }))
	});
	const tokenOf = (user = stored): string => service.generateToken({ ...user, tenant: { id: TENANT } }, 'ABC123');
	const open = (token: string) => service.workspaceSigninVerifyToken({ email: EMAIL, token });
	return { service, stored, tokenOf, open };
}

describe('AuthService: a workspace sign-in token and the password it was issued under', () => {
	it.each(['stored-hash', null])('opens the workspace while the stored password is still %s', async (hash) => {
		const { tokenOf, open } = build(hash);

		await expect(open(tokenOf())).resolves.toEqual({ token: 'access' });
	});

	it('opens nothing once the password changed', async () => {
		const { service, stored, tokenOf, open } = build('stored-hash');
		const token = tokenOf();
		stored.hash = 'hash-after-the-reset';

		await expect(open(token)).rejects.toThrow(UnauthorizedException);

		expect(service.issueWorkspaceSession).not.toHaveBeenCalled();
	});

	it('accepts a token issued before tokens named the password, until it expires', async () => {
		const { open } = build('stored-hash');
		const claims = { userId: 'user-marie', email: EMAIL, tenantId: TENANT, code: 'ABC123' };

		const token = signPurposeToken(TokenPurposeEnum.WORKSPACE_SIGNIN, claims, { expiresIn: '1h' });

		await expect(open(token)).resolves.toEqual({ token: 'access' });
	});

	it('does not tell the stored password', () => {
		const { tokenOf } = build('stored-hash');

		expect(JSON.stringify(decode(tokenOf()))).not.toContain('stored-hash');
	});

	it('names the new hash when the sign-in itself renewed it', async () => {
		const { service, stored, open } = build('old-algorithm');
		Object.assign(service, {
			loginAttemptService: { begin: async () => ({ fail: jest.fn(), succeed: jest.fn(), release: jest.fn() }) },
			passwordHashService: {
				verify: async () => true,
				needsRehash: (hash: string) => hash === 'old-algorithm',
				hash: async () => 'new-algorithm'
			},
			userService: {
				find: async () => [{ ...stored, tenant: { id: TENANT } }],
				changePassword: async (_id: string, hash: string) => {
					stored.hash = hash;
				},
				invalidateMagicCode: async () => undefined
			},
			employeeService: { findOneByUserId: async () => null, findEmployeeIdByUserId: async () => null },
			usersAskingForTwoFactorCode: async () => new Set<string>()
		});

		const { workspaces } = await service.signinWorkspacesByEmailPassword(
			{ email: EMAIL, password: 'current-one' },
			false
		);

		expect(stored.hash).toBe('new-algorithm');
		await expect(open(workspaces[0].token)).resolves.toEqual({ token: 'access' });
	});
});
