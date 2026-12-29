/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: see the note in
 * `user-organization.credential-disclosure.spec.ts`.
 */
import '../core/entities/internal';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { Employee, User, UserOrganization } from '../core/entities/internal';
import { UserOrganizationService } from './user-organization.services';

/**
 * Every member of a tenant reads its memberships: the organization switcher lists their own, a people picker names
 * their colleagues. The rest of a colleague's account is for those who view or edit users.
 */

const MARIE = 'user-marie';
const PAUL = 'user-paul';

function membershipOf(userId: string): UserOrganization {
	const user = new User({
		id: userId,
		tenantId: 'tenant-1',
		firstName: 'First',
		lastName: 'Last',
		email: `${userId}@example.com`,
		imageUrl: 'https://example.com/picture.png',
		isActive: true,
		phoneNumber: '+33 1 00 00 00 00',
		lastLoginAt: new Date('2026-12-01T09:00:00.000Z'),
		role: { id: 'role-1', name: 'ADMIN' }
	} as Partial<User>);
	return new UserOrganization({
		id: `membership-${userId}`,
		userId,
		organizationId: 'organization-1',
		isActive: true,
		user
	});
}

function readAs(caller: string | null, permissions: PermissionsEnum[] = []) {
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(caller);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
	jest.spyOn(RequestContext, 'hasAnyPermission').mockImplementation((asked) =>
		asked.some((permission) => permissions.includes(permission))
	);
	const page = () => ({ items: [membershipOf(MARIE), membershipOf(PAUL)], total: 2 });
	jest.spyOn(TenantAwareCrudService.prototype, 'findAll').mockImplementation(async () => page() as any);
	jest.spyOn(TenantAwareCrudService.prototype, 'paginate').mockImplementation(async () => page() as any);

	const employees = [new Employee({ id: 'employee-paul', userId: PAUL, tenantId: 'tenant-1' })];
	const employeeService = { findEmployeesByUserIds: jest.fn(async () => employees) };
	return new UserOrganizationService({} as any, {} as any, {} as any, employeeService as any);
}

type MembershipRead = (service: UserOrganizationService) => Promise<{ items: UserOrganization[]; total: number }>;

const reads: Array<[string, MembershipRead]> = [
	['the list', (service) => service.findUserOrganizations({} as any, true)],
	['the page', (service) => service.paginate({} as any)]
];

afterEach(() => jest.restoreAllMocks());

describe.each(reads)('UserOrganizationService: the members in %s', (_name, read) => {
	it('names a colleague, without the rest of their account', async () => {
		const { items, total } = await read(readAs(MARIE));
		const paul = items[1];

		expect(total).toBe(2);
		expect(paul).toMatchObject({ id: 'membership-user-paul', userId: PAUL, organizationId: 'organization-1' });
		expect(paul.user).toBeInstanceOf(User);
		expect(paul.user).toMatchObject({ id: PAUL, firstName: 'First', lastName: 'Last', email: 'user-paul@example.com' });
		for (const field of ['phoneNumber', 'lastLoginAt', 'role', 'employee']) {
			expect(paul.user[field]).toBeUndefined();
		}
	});

	it('answers the caller their own account as before', async () => {
		const { items } = await read(readAs(MARIE));

		expect(items[0].user).toMatchObject({ id: MARIE, phoneNumber: '+33 1 00 00 00 00', role: { name: 'ADMIN' } });
	});

	it.each([PermissionsEnum.ORG_USERS_VIEW, PermissionsEnum.ORG_USERS_EDIT])(
		'answers every account whole to a caller holding %s',
		async (permission) => {
			const { items } = await read(readAs(MARIE, [permission]));

			expect(items[1].user).toMatchObject({ phoneNumber: '+33 1 00 00 00 00', role: { name: 'ADMIN' } });
		}
	);

	it('leaves the rows of a job, which has no caller, as they were read', async () => {
		const { items } = await read(readAs(null));

		expect(items[1].user).toMatchObject({ phoneNumber: '+33 1 00 00 00 00' });
	});
});
