/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { awaitingOwnerToken, holdsProvenAddress } from '../auth/proven-address';
import { UserService } from './user.service';

/**
 * An administrator may set the password of a member of their tenant. They then know it, so signing in with it says
 * nothing about who holds the address: until its owner confirms it again, the account opens its own workspace only.
 */

const ADMIN = 'user-admin';
const MARIE = 'user-marie';
const VERIFIED_AT = new Date('2026-12-01T09:00:00.000Z');

function updateMarie(caller: string, stored: Record<string, unknown> = {}) {
	const user = {
		id: MARIE,
		email: 'marie@example.com',
		emailVerifiedAt: VERIFIED_AT,
		emailToken: null,
		role: { id: 'role-employee', name: RolesEnum.EMPLOYEE },
		...stored
	};
	const save = jest.fn(async (entity: Record<string, unknown>) => Object.assign(user, entity));
	const service: any = Object.create(UserService.prototype);
	Object.assign(service, {
		findOneByIdString: jest.fn(async () => ({ ...user })),
		findOneByWhereOptions: jest.fn(async () => user),
		assertCanAssignRoles: jest.fn(async () => undefined),
		assertOrganizationPreferencesAreMemberships: jest.fn(async () => undefined),
		liftAgentRestrictionsOnMoveIntoEEAOrUK: jest.fn(async () => undefined),
		getPasswordHash: jest.fn(async (password: string) => `hashed:${password}`),
		moveToUnconfirmedAddress: jest.fn(async (_id: string, email: string) => {
			Object.assign(user, { email, emailVerifiedAt: null, emailToken: null });
		}),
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
	const update = (body: Record<string, unknown>) => service.updateProfile(MARIE, body);
	return { user: user as any, update };
}

afterEach(() => jest.restoreAllMocks());

describe('UserService.updateProfile: a password set by somebody else', () => {
	it('keeps the account verified, and waits for its owner to confirm the address', async () => {
		const { user, update } = updateMarie(ADMIN);

		await update({ hash: 'chosen-by-the-admin' });

		expect(user.hash).toBe('hashed:chosen-by-the-admin');
		expect(user.emailVerifiedAt).toBe(VERIFIED_AT);
		expect(holdsProvenAddress(user)).toBe(false);
	});

	it('changes nothing for a person who sets their own', async () => {
		const { user, update } = updateMarie(MARIE);

		await update({ hash: 'chosen-by-marie' });

		expect(user.hash).toBe('hashed:chosen-by-marie');
		expect(holdsProvenAddress(user)).toBe(true);
	});

	it('changes nothing when the administrator edits the rest of the profile', async () => {
		const { user, update } = updateMarie(ADMIN);

		await update({ firstName: 'Marie-Anne' });

		expect(holdsProvenAddress(user)).toBe(true);
	});

	it('keeps the confirmation link already sent to an account that waits for one', async () => {
		const emailToken = awaitingOwnerToken('link-hash');
		const { user, update } = updateMarie(ADMIN, { emailToken });

		await update({ hash: 'chosen-by-the-admin' });

		expect(user.emailToken).toBe(emailToken);
	});

	it('leaves a new address unconfirmed when both change at once', async () => {
		const { user, update } = updateMarie(ADMIN);

		await update({ hash: 'chosen-by-the-admin', email: 'marie.new@example.com' });

		expect(user).toMatchObject({ email: 'marie.new@example.com', emailVerifiedAt: null, emailToken: null });
	});
});
