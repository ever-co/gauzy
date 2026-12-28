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
 * A person who changes their own password or address states the current one: always checked when it is sent, and
 * required where the deployment asks for it. A session left open is then not enough to take the account over.
 */

const MARIE = 'user-marie';
const ADMIN = 'user-admin';
const REQUIRED = { response: { statusCode: 400, code: 'CURRENT_PASSWORD_REQUIRED' } };
const INVALID = { response: { statusCode: 400, code: 'CURRENT_PASSWORD_INVALID' } };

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
	const update = (body: Record<string, unknown>, currentPassword?: string) =>
		service.updateProfile(MARIE, body, currentPassword);
	return { service: service as UserService, update, save, attempt, attempts };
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
});

describe('UserService.updateProfile: what the current password does not concern', () => {
	beforeEach(() => {
		process.env[ACCOUNT_CHANGE_PASSWORD_ENV] = 'true';
	});

	it('lets an account without a password set its first one', async () => {
		const { update, save } = marieChangedBy(MARIE, { hash: null });

		await update({ hash: 'the-first-one' });

		expect(save).toHaveBeenCalledTimes(1);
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
});

describe('the request bodies', () => {
	const throughPipe = (metatype: new () => object, body: Record<string, unknown>) =>
		new ValidationPipe({ transform: true, whitelist: true }).transform(body, { type: 'body', metatype });

	it.each([
		['PUT /user/:id', UpdateUserDTO, { hash: 'the-next-password', currentPassword: 'the-current-one' }],
		[
			'POST /email-reset/request-change-email',
			ResetEmailRequestDTO,
			{ email: 'marie@example.com', currentPassword: 'the-current-one' }
		]
	])('of %s keeps the current password', async (_route, body, sent) => {
		await expect(throughPipe(body, sent)).resolves.toMatchObject(sent);
	});
});
