/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { UnauthorizedException } from '@nestjs/common';
import { sign } from 'jsonwebtoken';
import { LanguagesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { MultiORMEnum } from '../core/utils';
import { AuthService } from './auth.service';
import { awaitingOwnerToken, holdsProvenAddress } from './proven-address';
import { signPurposeToken, TokenPurposeEnum } from './purpose-token';
import { sessionForMint } from './user-session/user-session-claims';

/**
 * One address, two workspaces: Marie's own (HOME), and one that invited her address (INVITER). Whoever sent the
 * invitation can open its link too, so accepting it opens the inviting workspace and no other account of the address,
 * until Marie confirms the address herself or signs in with something only she receives.
 */

const EMAIL = 'marie@example.com';
const HOME_TENANT = '6a000000-0000-4000-8000-000000000001';
const INVITER_TENANT = '6a000000-0000-4000-8000-000000000002';
const INVITE_ID = '6a000000-0000-4000-8000-0000000000c1';
const VERIFIED_AT = new Date('2026-12-01T09:00:00.000Z');

type Row = Record<string, any>;

const accountIn = (tenantId: string, id: string, fields: Row = {}): Row => ({
	id,
	email: EMAIL,
	tenantId,
	tenant: { id: tenantId, name: id },
	role: { name: 'EMPLOYEE' },
	isActive: true,
	isArchived: false,
	emailVerifiedAt: VERIFIED_AT,
	emailToken: null,
	...fields
});

const home = () => accountIn(HOME_TENANT, 'home-account');
const invited = () => accountIn(INVITER_TENANT, 'invited-account', { emailToken: awaitingOwnerToken() });

/** An AuthService over `rows`, wired with only what the workspace routes and the registration touch. */
function buildService(rows: Row[]) {
	const matches = (where: Row) => (row: Row) =>
		(!where.id || row.id === where.id) &&
		(!where.email || row.email === where.email) &&
		(typeof where.tenantId !== 'string' || row.tenantId === where.tenantId);
	const mint = async (user: Row) => sign({ id: user.id, ...sessionForMint(user.id).claims }, 'any-key');

	const service: any = Object.create(AuthService.prototype);
	Object.assign(service, {
		ormType: MultiORMEnum.TypeORM,
		logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn(), debug: jest.fn() },
		loginAttemptService: {
			begin: jest.fn(async () => ({ fail: jest.fn(), succeed: jest.fn(), release: jest.fn() }))
		},
		passwordHashService: {
			hash: jest.fn(async (value: string) => `hashed:${value}`),
			verify: jest.fn(async (password: string, hash: string) => hash === `hashed:${password}`),
			needsRehash: jest.fn(() => false)
		},
		typeOrmUserRepository: {
			create: jest.fn((plain: Row) => ({ ...plain })),
			save: jest.fn(async (row: Row) => {
				const saved = { id: 'registered-account', ...row };
				rows.push(saved);
				return saved;
			}),
			update: jest.fn(async (criteria: any, values: Row) => {
				const id = typeof criteria === 'string' ? criteria : criteria.id;
				const row = rows.find((candidate) => candidate.id === id);
				if (row) Object.assign(row, values);
				return { affected: row ? 1 : 0 };
			}),
			find: jest.fn(async ({ where }: { where: Row }) => rows.filter(matches(where))),
			findOne: jest.fn(async ({ where }: { where: Row }) => rows.find(matches(where)) ?? null),
			findOneOrFail: jest.fn(async ({ where }: { where: Row }) => rows.find(matches(where))),
			metadata: { tableName: 'user' }
		},
		typeOrmEmployeeRepository: { findOne: jest.fn(async () => null) },
		employeeService: {
			findEmployeeIdByUserId: jest.fn(async () => null),
			findOneByUserId: jest.fn(async () => null)
		},
		userService: {
			find: jest.fn(async () => rows.filter((row) => row.email === EMAIL)),
			invalidateMagicCode: jest.fn(async () => 1),
			setUserLastLoginTimestamp: jest.fn(async () => undefined),
			setCurrentRefreshToken: jest.fn(async () => undefined),
			setLastOrganizationAndTeam: jest.fn(async () => undefined)
		},
		userOrganizationService: { addUserToOrganization: jest.fn(async () => undefined) },
		emailConfirmationService: {
			sendEmailVerification: jest.fn(async () => true),
			isEmailVerificationEnabled: jest.fn(async () => true)
		},
		emailService: { welcomeUser: jest.fn() },
		eventBus: { publish: jest.fn(async () => undefined) },
		termsAcceptanceService: { assertClaimsArePublished: jest.fn(), record: jest.fn() },
		commandBus: { execute: jest.fn() },
		resolveStoredOrganizationId: jest.fn(async () => null),
		resolveDefaultOrganizationId: jest.fn(async () => null),
		getJwtAccessToken: jest.fn(mint),
		getJwtRefreshToken: jest.fn(mint)
	});
	return service;
}

/** The current request: made by `user` with the access token `token`, or by nobody (a public route). */
function inRequest(user: Row | null, token: string | null = null) {
	jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({} as never);
	jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue(null as never);
	jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(null as never);
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as never);
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(user?.id ?? null);
	jest.spyOn(RequestContext, 'currentToken').mockReturnValue(token);
}

const workspacesOf = (response: { workspaces: { user: { id?: string } }[] }) =>
	response.workspaces.map(({ user }) => user.id).sort();

/** Signs in with a workspace token, as `POST /auth/signin.workspace` does, and answers the access token. */
async function exchange(service: any, token: string): Promise<string> {
	inRequest(null);
	const session = await service.workspaceSigninVerifyToken({ email: EMAIL, token });
	return session.token;
}

afterEach(() => jest.restoreAllMocks());

describe('an account created by accepting an invitation', () => {
	it('is verified in its workspace, and its owner is asked to confirm the address', async () => {
		const rows: Row[] = [];
		const service = buildService(rows);
		inRequest(null);

		await service.register(
			{
				user: { firstName: 'Marie', email: EMAIL, tenant: { id: INVITER_TENANT } },
				password: 'chosen-at-acceptance',
				organizationId: '6a000000-0000-4000-8000-0000000000a1',
				inviteId: INVITE_ID
			},
			LanguagesEnum.ENGLISH
		);

		expect(rows[0].emailVerifiedAt).toBeTruthy();
		expect(holdsProvenAddress(rows[0])).toBe(false);
		expect(service.emailConfirmationService.sendEmailVerification).toHaveBeenCalledTimes(1);
	});

	it('lists its own workspace only', async () => {
		const account = invited();
		const service = buildService([home(), account]);
		inRequest(account);

		expect(workspacesOf(await service.getUserWorkspaces())).toEqual(['invited-account']);
	});

	it('is told that its list waits for the confirmation, and whether a link can be sent', async () => {
		const account = invited();
		const service = buildService([home(), account]);
		inRequest(account);

		await expect(service.getUserWorkspaces()).resolves.toMatchObject({
			awaitsAddressConfirmation: true,
			canSendConfirmationLink: true
		});

		service.emailConfirmationService.isEmailVerificationEnabled.mockResolvedValue(false);
		await expect(service.getUserWorkspaces()).resolves.toMatchObject({
			awaitsAddressConfirmation: true,
			canSendConfirmationLink: false
		});
	});

	it('does not switch to another workspace of the address', async () => {
		const account = invited();
		const service = buildService([home(), account]);
		inRequest(account);

		await expect(service.switchWorkspace(HOME_TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
		expect(service.getJwtAccessToken).not.toHaveBeenCalled();
	});

	it('lists and opens every workspace once the owner confirmed the address', async () => {
		const account = { ...invited(), emailToken: null };
		const service = buildService([home(), account]);
		inRequest(account);

		const response = await service.getUserWorkspaces();
		expect(workspacesOf(response)).toEqual(['home-account', 'invited-account']);
		expect(response).not.toHaveProperty('awaitsAddressConfirmation');
		expect(response).not.toHaveProperty('canSendConfirmationLink');
		await expect(service.switchWorkspace(HOME_TENANT)).resolves.toMatchObject({ token: expect.any(String) });
	});
});

describe('a person who proved the address opens the invited workspace', () => {
	it('switches from a confirmed account to it, and back', async () => {
		const own = home();
		const account = invited();
		const service = buildService([own, account]);
		inRequest(own);

		const { token } = await service.switchWorkspace(INVITER_TENANT);
		inRequest(account, token);

		await expect(service.switchWorkspace(HOME_TENANT)).resolves.toMatchObject({ token: expect.any(String) });
	});

	it('signs in with the e-mailed code, then switches to the other workspace', async () => {
		const account = invited();
		const service = buildService([home(), account]);
		inRequest(null);
		const { workspaces } = await service.signinWorkspacesByMagicCode({ email: EMAIL, code: 'ABC123' }, false);
		const chosen = workspaces.find(({ user }: { user: Row }) => user.id === account.id);

		inRequest(account, await exchange(service, chosen.token));

		await expect(service.switchWorkspace(HOME_TENANT)).resolves.toMatchObject({ token: expect.any(String) });
		// The proof belongs to that session: the account itself still waits for its owner
		expect(holdsProvenAddress(account as never)).toBe(false);
	});

	it('signs in with the password of both accounts, then switches to the other workspace', async () => {
		const account: Row = { ...invited(), hash: 'hashed:one-password' };
		const service = buildService([{ ...home(), hash: 'hashed:one-password' }, account]);
		inRequest(null);
		const { workspaces } = await service.signinWorkspacesByEmailPassword(
			{ email: EMAIL, password: 'one-password' },
			false
		);
		const chosen = workspaces.find(({ user }: { user: Row }) => user.id === account.id);

		inRequest(account, await exchange(service, chosen.token));

		await expect(service.switchWorkspace(HOME_TENANT)).resolves.toMatchObject({ token: expect.any(String) });
	});
});

describe('a person who only knows the password of the invited account', () => {
	it('signs in to it and reaches no other workspace', async () => {
		const account = { ...invited(), hash: 'hashed:set-by-the-inviter' };
		const service = buildService([{ ...home(), hash: 'hashed:only-marie-knows' }, account]);
		inRequest(null);
		const { workspaces } = await service.signinWorkspacesByEmailPassword(
			{ email: EMAIL, password: 'set-by-the-inviter' },
			false
		);
		expect(workspaces).toHaveLength(1);

		inRequest(account, await exchange(service, workspaces[0].token));

		expect(workspacesOf(await service.getUserWorkspaces())).toEqual(['invited-account']);
		await expect(service.switchWorkspace(HOME_TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
	});
});

describe('a password reset by e-mail', () => {
	const resetWith = async (user: Row, record: Row) => {
		const service = buildService([user]);
		service.commandBus.execute = jest.fn(async () => ({ id: 'reset-record', expired: false, ...record }));
		service.typeOrmPasswordResetRepository = { delete: jest.fn(async () => ({ affected: 1 })) };
		service.userSessionService = { signOutAllSessionsOf: jest.fn(async () => undefined) };
		Object.assign(service.userService, {
			findOneByIdString: jest.fn(async () => user),
			changePassword: jest.fn(async () => undefined),
			markEmailAsVerified: jest.fn(async () => true)
		});
		const token = signPurposeToken(
			TokenPurposeEnum.PASSWORD_RESET,
			{ id: user.id, tenantId: user.tenantId },
			{ expiresIn: '10m' }
		);
		await expect(service.resetPassword({ token, password: 'a-new-password' })).resolves.toBe(true);
		return service.userService.markEmailAsVerified;
	};

	it('confirms the address its link was sent to', async () => {
		const account = invited();

		expect(await resetWith(account, { email: EMAIL })).toHaveBeenCalledWith(account.id, EMAIL);
	});

	it('writes nothing for an address already confirmed, or a record without one', async () => {
		expect(await resetWith(home(), { email: EMAIL })).not.toHaveBeenCalled();
		expect(await resetWith(invited(), {})).not.toHaveBeenCalled();
	});
});
