/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller (see
 * `user.email-lookup.spec.ts` for the cycle it avoids).
 */
import '../core/entities/internal';
import { MultiORMEnum } from '../core/utils';
import { AuthService } from '../auth/auth.service';
import { UserService } from './user.service';

/**
 * A sign-in through an identity provider never resolves to an unproven self-registration.
 *
 * `POST /auth/register` is public and takes any email without proof of owning it, so anyone could register the
 * address of someone who had not signed up yet, with a password of their own. The provider sign-in (Google,
 * GitHub, Keycloak…) then matched the first row carrying the email: the real owner, on their first sign-in, got a
 * session for the squatter's row, onboarded a workspace into it, and the squatter signed in to that workspace with
 * their password.
 */
const EMAIL = 'newhire@corp.example';
const TENANT = '11111111-1111-4111-8111-111111111111';

const squatter = { id: 'squatter', email: EMAIL, tenantId: null, emailVerifiedAt: null };
const unverifiedMember = { id: 'member', email: EMAIL, tenantId: TENANT, emailVerifiedAt: null };
const verifiedMember = { id: 'verified', email: EMAIL, tenantId: TENANT, emailVerifiedAt: new Date('2026-01-01') };
const verifiedSignup = { id: 'verified-signup', email: EMAIL, tenantId: null, emailVerifiedAt: new Date('2026-01-01') };

const buildService = (rows: Array<Record<string, unknown>>) => {
	// Every condition of the `where` is applied; a row that states no `isActive` / `isArchived` is an active one.
	const repository = {
		find: jest.fn(async ({ where }: any) =>
			rows.filter((row) =>
				Object.entries(where).every(
					([key, value]) => ({ isActive: true, isArchived: false, ...row })[key] === value
				)
			)
		)
	};
	const service = new UserService(repository as any, {} as any, {} as any, {} as any, {} as any);
	Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });
	return service;
};

describe('UserService.findOAuthLoginUser — never an unproven self-registration', () => {
	it('does not resolve to a row with no tenant and no verified email', async () => {
		await expect(buildService([squatter]).findOAuthLoginUser(EMAIL)).resolves.toBeNull();
	});

	it('resolves to the proven account even when the squatter’s row comes first', async () => {
		await expect(buildService([squatter, unverifiedMember]).findOAuthLoginUser(EMAIL)).resolves.toMatchObject({
			id: 'member'
		});
	});

	it('prefers a verified account to an unverified one', async () => {
		await expect(
			buildService([squatter, unverifiedMember, verifiedMember]).findOAuthLoginUser(EMAIL)
		).resolves.toMatchObject({ id: 'verified' });
	});

	it('still resolves a verified sign-up that has not created a workspace yet (control)', async () => {
		await expect(buildService([verifiedSignup]).findOAuthLoginUser(EMAIL)).resolves.toMatchObject({
			id: 'verified-signup'
		});
	});

	it('passes over a deactivated or archived verified account for an active one', async () => {
		// The token step refuses an inactive row, so choosing it would fail a sign-in the active account may make.
		const deactivated = { ...verifiedMember, id: 'deactivated', isActive: false };
		const archived = { ...verifiedMember, id: 'archived', isArchived: true };
		await expect(
			buildService([deactivated, archived, unverifiedMember]).findOAuthLoginUser(EMAIL)
		).resolves.toMatchObject({ id: 'member' });
		await expect(buildService([deactivated]).findOAuthLoginUser(EMAIL)).resolves.toBeNull();
	});
});

describe('UserService, a provider address the database takes for another one', () => {
	const LOOK_ALIKE = 'newhire@côrp.example';

	// As MySQL answers with its usual collations: `ô` equals `o`.
	const buildAccentBlindService = () => {
		const service = buildService([]);
		(service as any).typeOrmRepository.find = jest.fn(async () => [verifiedMember]);
		return service;
	};

	it('finds no account for a sign-in', async () => {
		await expect(buildAccentBlindService().findOAuthLoginUser(LOOK_ALIKE)).resolves.toBeNull();
		await expect(buildAccentBlindService().findOAuthLoginUsers(LOOK_ALIKE)).resolves.toEqual([]);
	});

	it('still finds the account of the address itself (control)', async () => {
		await expect(buildAccentBlindService().findOAuthLoginUser(EMAIL)).resolves.toMatchObject({ id: 'verified' });
		await expect(buildAccentBlindService().findOAuthLoginUsers(EMAIL)).resolves.toHaveLength(1);
	});
});

describe('AuthService.validateOAuthLoginEmail — signs in only a proven account', () => {
	const buildAuth = (rows: Array<Record<string, unknown>>) => {
		const auth = Object.create(AuthService.prototype);
		auth.userService = buildService(rows);
		auth.getJwtAccessToken = jest.fn(async (user: { id: string }) => `jwt-for-${user.id}`);
		return auth as AuthService;
	};

	it('answers no account, rather than the squatter’s session, for an address only a squatter registered', async () => {
		await expect(
			buildAuth([squatter]).validateOAuthLoginEmail([{ value: EMAIL, verified: true }])
		).resolves.toEqual({
			success: false,
			authData: { jwt: null, userId: null }
		});
	});

	it('signs in the proven account (control)', async () => {
		await expect(
			buildAuth([squatter, verifiedMember]).validateOAuthLoginEmail([{ value: EMAIL, verified: true }])
		).resolves.toEqual({ success: true, authData: { jwt: 'jwt-for-verified', userId: 'verified' } });
	});
});
