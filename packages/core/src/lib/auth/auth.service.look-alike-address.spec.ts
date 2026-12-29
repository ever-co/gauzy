import { LanguagesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { MultiORMEnum } from '../core/utils';
import { AuthService } from './auth.service';

/**
 * MySQL's usual collations take `é` for `e`, so a lookup by the address of one person also finds the account of
 * another. Every repository below answers like that: both accounts, whichever address was asked for.
 */
describe('AuthService - an address the database takes for another one', () => {
	const OWNER = { id: 'owner', email: 'ann@example.com', tenantId: 'tenant-a', tenant: { id: 'tenant-a' } };
	const LOOK_ALIKE = {
		id: 'look-alike',
		email: 'ann@éxample.com',
		tenantId: 'tenant-b',
		tenant: { id: 'tenant-b' }
	};

	let service: any;
	let found: Array<Record<string, unknown>>;
	let written: string[];
	let mails: Array<Record<string, unknown>>;

	beforeEach(() => {
		found = [OWNER, LOOK_ALIKE];
		written = [];
		mails = [];

		const lookup = {
			find: jest.fn(async () => found),
			findOne: jest.fn(async () => found[0])
		};
		const recordWrite = jest.fn(async (id: string) => {
			written.push(id);
		});

		service = Object.create(AuthService.prototype);
		Object.assign(service, {
			ormType: MultiORMEnum.TypeORM,
			typeOrmUserRepository: { ...lookup, update: recordWrite },
			mikroOrmUserRepository: { ...lookup, nativeUpdate: recordWrite },
			typeOrmPasswordResetRepository: { delete: jest.fn(async () => undefined) },
			userService: { find: lookup.find },
			commandBus: { execute: jest.fn(async () => undefined) },
			emailService: {
				sendMagicLoginCode: jest.fn(async (mail: Record<string, unknown>) => {
					mails.push(mail);
				}),
				requestPassword: jest.fn((user: Record<string, unknown>) => mails.push({ email: user.email })),
				multiTenantResetPassword: jest.fn((email: string, links: unknown[]) => mails.push({ email, links }))
			},
			logger: { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() }
		});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	describe.each([MultiORMEnum.TypeORM, MultiORMEnum.MikroORM])('sign-in code, on %s', (ormType) => {
		beforeEach(() => {
			service.ormType = ormType;
		});

		it('is written to the account of the typed address only', async () => {
			await service.sendWorkspaceSigninCode({ email: LOOK_ALIKE.email }, LanguagesEnum.ENGLISH);

			expect(written).toEqual([LOOK_ALIKE.id]);
			expect(mails.map((mail) => mail.email)).toEqual([LOOK_ALIKE.email]);
		});

		it('is not made at all when only the other account exists', async () => {
			found = [OWNER];

			await service.sendWorkspaceSigninCode({ email: LOOK_ALIKE.email }, LanguagesEnum.ENGLISH);

			expect(written).toEqual([]);
			expect(mails).toEqual([]);
		});

		it('still reaches an account whose address was typed in upper case, at its stored address', async () => {
			found = [OWNER];

			await service.sendWorkspaceSigninCode({ email: 'ANN@example.com' }, LanguagesEnum.ENGLISH);

			expect(written).toEqual([OWNER.id]);
			expect(mails.map((mail) => mail.email)).toEqual([OWNER.email]);
		});
	});

	describe('forgotten password', () => {
		it('mails no link for the account of the other address', async () => {
			await service.requestResetPassword({ email: LOOK_ALIKE.email }, LanguagesEnum.ENGLISH);

			expect(mails).toEqual([{ email: LOOK_ALIKE.email }]);
		});

		it('still mails one link per workspace of the same address', async () => {
			found = [OWNER, { ...OWNER, id: 'owner-2', tenantId: 'tenant-c' }];

			await service.requestResetPassword({ email: OWNER.email }, LanguagesEnum.ENGLISH);

			expect(mails).toHaveLength(1);
			expect(mails[0].email).toBe(OWNER.email);
			expect(mails[0].links).toHaveLength(2);
		});
	});

	describe('workspaces of a signed-in person', () => {
		beforeEach(() => {
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue(LOOK_ALIKE as never);
			service.sharesProvenAddress = () => true;
			service.serialize = (user: unknown) => user;
			service.createUserSigninWorkspaceResponse = jest.fn(async ({ users }) => ({ users }));
		});

		it('lists those of the very same address only', async () => {
			const { users } = await service.getUserWorkspaces();

			expect(users).toEqual([LOOK_ALIKE]);
		});

		it('opens none of the other address', async () => {
			service.typeOrmEmployeeRepository = { findOne: jest.fn(async () => null) };
			service.asksForTwoFactorCode = jest.fn(async () => true);

			await expect(service.switchWorkspace(OWNER.tenantId)).rejects.toThrow();

			expect(service.asksForTwoFactorCode).not.toHaveBeenCalled();
		});
	});

	/** Failed attempts are counted per typed address, so another spelling would come with a new count for one account. */
	describe('guessing at the account of the other address', () => {
		const PASSWORD = 'made-up-password';

		beforeEach(() => {
			found = [OWNER];
			const attempt = { succeed: jest.fn(), fail: jest.fn(), release: jest.fn() };
			service.loginAttemptService = { begin: jest.fn(async () => attempt) };
			service.passwordHashService = { verify: jest.fn(async () => true), needsRehash: () => false };
			service.userService.invalidateMagicCode = jest.fn(async () => 1);
			service.createUserSigninWorkspaceResponse = jest.fn(async ({ users }) => ({
				total_workspaces: users.length
			}));
		});

		it('tries no password on it', async () => {
			await expect(service.login({ email: LOOK_ALIKE.email, password: PASSWORD })).rejects.toThrow();
			await expect(
				service.signinWorkspacesByEmailPassword({ email: LOOK_ALIKE.email, password: PASSWORD }, false)
			).rejects.toThrow();

			expect(service.passwordHashService.verify).not.toHaveBeenCalled();
		});

		it('accepts no code for it', async () => {
			await expect(
				service.signinWorkspacesByMagicCode({ email: LOOK_ALIKE.email, code: 'ABC123' }, false)
			).rejects.toThrow();
			await expect(
				service.signinWorkspacesByMagicCode({ email: OWNER.email, code: 'ABC123' }, false)
			).resolves.toEqual({ total_workspaces: 1 });
		});
	});

	it('opens a new workspace account instead of taking over the unfinished one of the other address', async () => {
		const created = { id: 'new', email: LOOK_ALIKE.email };
		const accounts = {
			findUnfinished: jest.fn(async () => ({ ...OWNER, tenantId: null })),
			create: jest.fn(async () => created),
			proveAddress: jest.fn()
		};
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(LOOK_ALIKE as never);
		service.findActiveUser = jest.fn(async () => ({ ...LOOK_ALIKE, emailVerifiedAt: new Date() }));
		service.assertWorkspaceEntitlement = jest.fn();
		service.withWorkspaceOpeningLock = jest.fn(async (_email: string, open: (a: typeof accounts) => unknown) =>
			open(accounts)
		);
		service.generateToken = (account: { id: string }) => `token-for-${account.id}`;

		await expect(service.openWorkspace()).resolves.toEqual({ email: LOOK_ALIKE.email, token: 'token-for-new' });
		expect(accounts.proveAddress).not.toHaveBeenCalled();
	});

	it('signs a social account in to no account of the other address', async () => {
		const identity = { email: LOOK_ALIKE.email, rawEmail: LOOK_ALIKE.email };

		await expect(service.findActiveUsersBySocialEmail(identity)).resolves.toEqual([LOOK_ALIKE]);
	});
});
