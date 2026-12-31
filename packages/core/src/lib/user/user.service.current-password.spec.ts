/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { ValidationPipe } from '@nestjs/common';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { LoginAttemptScope } from '../auth/login-attempt.service';
import { RequestContext } from '../core/context';
import { ResetEmailRequestDTO } from '../email-reset/dto';
import { EmailResetService } from '../email-reset/email-reset.service';
import { ACCOUNT_CHANGE_PASSWORD_ENV } from './current-password';
import { UpdateUserDTO } from './dto';
import { UserService } from './user.service';

/**
 * A person who changes their own password or address confirms it with their current password, or with the sign-in code
 * e-mailed to their current address: always checked when one is sent, and required where the deployment asks for it. A
 * session left open is then not enough to take the account over.
 */

const MARIE = 'user-marie';
const ADMIN = 'user-admin';
const REQUIRED = { response: { statusCode: 400, code: 'CURRENT_PASSWORD_REQUIRED' } };
const INVALID = { response: { statusCode: 400, code: 'CURRENT_PASSWORD_INVALID' } };
const CODE_REQUIRED = { response: { statusCode: 400, code: 'CURRENT_EMAIL_CODE_REQUIRED', acceptsEmailCode: true } };
const CODE_INVALID = { response: { statusCode: 400, code: 'CURRENT_EMAIL_CODE_INVALID' } };

const configured = process.env[ACCOUNT_CHANGE_PASSWORD_ENV];

function marieChangedBy(caller: string, stored: Record<string, unknown> = {}) {
	const user = {
		id: MARIE,
		email: 'marie@example.com',
		emailVerifiedAt: new Date('2026-12-01T09:00:00.000Z'),
		emailToken: null,
		hash: 'hashed:current-one',
		role: { id: 'role-employee', name: RolesEnum.EMPLOYEE },
		...stored
	};
	const attempt = { fail: jest.fn(), succeed: jest.fn(), release: jest.fn() };
	const attempts = { begin: jest.fn(async () => attempt) };
	const save = jest.fn(async () => undefined);
	const service: any = Object.create(UserService.prototype);
	Object.assign(service, {
		_loginAttemptService: attempts,
		_passwordHashService: { verify: jest.fn(async (plain: string, hash: string) => hash === `hashed:${plain}`) },
		findOneByIdString: jest.fn(async () => ({ ...user })),
		findOneByWhereOptions: jest.fn(async () => user),
		assertCanAssignRoles: jest.fn(async () => undefined),
		assertOrganizationPreferencesAreMemberships: jest.fn(async () => undefined),
		liftAgentRestrictionsOnMoveIntoEEAOrUK: jest.fn(async () => undefined),
		getPasswordHash: jest.fn(async (password: string) => `hashed:${password}`),
		moveToUnconfirmedAddress: jest.fn(async () => undefined),
		publishEmailChanged: jest.fn(),
		claimSignInCode: jest.fn(async (_id: string, _email: string, code: string) => code === 'ABCD2345'),
		save
	});
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(caller);
	jest.spyOn(RequestContext, 'currentRoleId').mockReturnValue('role-employee');
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
	jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(null as never);
	jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({} as never);
	jest.spyOn(RequestContext, 'currentToken').mockReturnValue(null);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
		[PermissionsEnum.ORG_USERS_EDIT, PermissionsEnum.PROFILE_EDIT].includes(permission as PermissionsEnum)
	);
	const update = (body: Record<string, unknown>, currentPassword?: string, currentEmailCode?: string) =>
		service.updateProfile(MARIE, body, currentPassword, currentEmailCode);
	return { service, update, save, attempt, attempts };
}

afterEach(() => {
	jest.restoreAllMocks();
	if (configured === undefined) {
		delete process.env[ACCOUNT_CHANGE_PASSWORD_ENV];
	} else {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = configured;
	}
});

const changes: Array<[string, Record<string, unknown>]> = [
	['password', { hash: 'the-next-one' }],
	['address', { email: 'marie.new@example.com' }]
];

describe.each(changes)('UserService.updateProfile: the caller changes their own %s', (_name, change) => {
	it('needs no current password by default, as the released forms send none', async () => {
		delete process.env[ACCOUNT_CHANGE_PASSWORD_ENV];
		const { update, save, attempts } = marieChangedBy(MARIE);

		await update({ ...change });

		expect(save).toHaveBeenCalledTimes(1);
		expect(attempts.begin).not.toHaveBeenCalled();
	});

	it('refuses a wrong current password whenever one is sent, and counts it with the failed sign-ins', async () => {
		delete process.env[ACCOUNT_CHANGE_PASSWORD_ENV];
		const { update, save, attempt, attempts } = marieChangedBy(MARIE);

		await expect(update({ ...change }, 'a-guess')).rejects.toMatchObject(INVALID);

		expect(save).not.toHaveBeenCalled();
		expect(attempts.begin).toHaveBeenCalledWith(LoginAttemptScope.PASSWORD, 'marie@example.com');
		expect(attempt.fail).toHaveBeenCalledTimes(1);
	});

	it('asks for the current password where the deployment requires it', async () => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
		const { update, save } = marieChangedBy(MARIE);

		await expect(update({ ...change })).rejects.toMatchObject(REQUIRED);

		expect(save).not.toHaveBeenCalled();
	});

	it('goes through with the right one', async () => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
		const { update, save, attempt } = marieChangedBy(MARIE);

		await update({ ...change }, 'current-one');

		expect(save).toHaveBeenCalledTimes(1);
		expect(attempt.succeed).toHaveBeenCalledTimes(1);
	});

	it.each([
		['with a password', 'hashed:current-one'],
		['without a password', null]
	])('goes through with the code e-mailed to the current address, for an account %s', async (_account, hash) => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
		const { service, update, save, attempt, attempts } = marieChangedBy(MARIE, { hash });

		await update({ ...change }, undefined, 'ABCD2345');

		expect(service.claimSignInCode).toHaveBeenCalledWith(MARIE, 'marie@example.com', 'ABCD2345');
		expect(attempts.begin).toHaveBeenCalledWith(LoginAttemptScope.MAGIC_CODE, 'marie@example.com');
		expect(attempt.succeed).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(1);
	});

	it('refuses a wrong or expired code whenever one is sent, and counts it with the failed sign-ins', async () => {
		delete process.env[ACCOUNT_CHANGE_PASSWORD_ENV];
		const { update, save, attempt } = marieChangedBy(MARIE);

		await expect(update({ ...change }, undefined, 'A-GUESS')).rejects.toMatchObject(CODE_INVALID);

		expect(save).not.toHaveBeenCalled();
		expect(attempt.fail).toHaveBeenCalledTimes(1);
	});

	it('does not let a right code cover for a wrong password', async () => {
		const { service, update, save } = marieChangedBy(MARIE);

		await expect(update({ ...change }, 'a-guess', 'ABCD2345')).rejects.toMatchObject(INVALID);

		expect(service.claimSignInCode).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});

	it('asks an account without a password for the code where the deployment requires a confirmation', async () => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
		const { update, save } = marieChangedBy(MARIE, { hash: null });

		await expect(update({ ...change })).rejects.toMatchObject(CODE_REQUIRED);

		expect(save).not.toHaveBeenCalled();
	});

	it('asks an account without a password for nothing by default', async () => {
		delete process.env[ACCOUNT_CHANGE_PASSWORD_ENV];
		const { update, save } = marieChangedBy(MARIE, { hash: null });

		await update({ ...change });

		expect(save).toHaveBeenCalledTimes(1);
	});
});

describe('UserService.updateProfile: what needs no confirmation', () => {
	beforeEach(() => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
	});

	it('lets an administrator set the password of somebody else', async () => {
		const { update, save } = marieChangedBy(ADMIN);

		await update({ hash: 'chosen-by-the-admin' });

		expect(save).toHaveBeenCalledTimes(1);
	});

	it('lets the caller save the rest of their profile, their unchanged address included', async () => {
		const { update, save } = marieChangedBy(MARIE);

		await update({ firstName: 'Marie-Anne', email: 'Marie@example.com' });

		expect(save).toHaveBeenCalledTimes(1);
	});
});

describe('EmailResetService.requestChangeEmail: the same rule', () => {
	it('sends no code while the current password is missing or wrong', async () => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
		const { service: userService } = marieChangedBy(MARIE);
		const commandBus = { execute: jest.fn() };
		const service: any = Object.create(EmailResetService.prototype);
		Object.assign(service, { userService, commandBus });
		const email = 'marie.new@example.com';

		await expect(service.requestChangeEmail({ email }, null)).rejects.toMatchObject(REQUIRED);
		await expect(service.requestChangeEmail({ email, currentPassword: 'a-guess' }, null)).rejects.toMatchObject(INVALID);

		expect(commandBus.execute).not.toHaveBeenCalled();
	});

	it('takes the code e-mailed to the current address', async () => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
		const { service: userService, attempt } = marieChangedBy(MARIE, { hash: null });
		const service: any = Object.create(EmailResetService.prototype);
		Object.assign(service, { userService, commandBus: { execute: jest.fn() } });
		const email = 'marie.new@example.com';

		await expect(service.requestChangeEmail({ email }, null)).rejects.toMatchObject(CODE_REQUIRED);
		await expect(service.requestChangeEmail({ email, currentEmailCode: 'A-GUESS' }, null)).rejects.toMatchObject(CODE_INVALID);
		await service.requestChangeEmail({ email, currentEmailCode: 'ABCD2345' }, null).catch(() => undefined);

		expect(attempt.succeed).toHaveBeenCalledTimes(1);
	});
});

describe('the request bodies', () => {
	const throughPipe = (metatype: new () => object, body: Record<string, unknown>) =>
		new ValidationPipe({ transform: true, whitelist: true }).transform(body, { type: 'body', metatype });

	it.each([
		['PUT /user/:id', UpdateUserDTO, { hash: 'the-next-password', currentPassword: 'the-current-one' }],
		['PUT /user/:id, with a code', UpdateUserDTO, { hash: 'the-next-password', currentEmailCode: 'ABCD2345' }],
		[
			'POST /email-reset/request-change-email, with a code',
			ResetEmailRequestDTO,
			{ email: 'marie@example.com', currentEmailCode: 'ABCD2345' }
		],
		[
			'POST /email-reset/request-change-email',
			ResetEmailRequestDTO,
			{ email: 'marie@example.com', currentPassword: 'the-current-one' }
		]
	])('of %s keeps the current password', async (_route, body, sent) => {
		await expect(throughPipe(body, sent)).resolves.toMatchObject(sent);
	});
});
