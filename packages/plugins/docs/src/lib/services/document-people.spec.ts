/**
 * A share joins the whole employee or team row it names, and the detail panel joins the whole account of whoever
 * created, changed or reviewed a page. Every role that reads documents reached them, so a colleague's phone number,
 * last sign-in or start date came along with their name.
 */
const caller = { id: 'user-1' as string | null, permissions: [] as string[] };

jest.mock('@gauzy/core', () => {
	class Row {
		constructor(input: object = {}) {
			Object.assign(this, input);
		}
	}
	return {
		User: class User extends Row {},
		Employee: class Employee extends Row {},
		OrganizationTeam: class OrganizationTeam extends Row {},
		RequestContext: {
			currentUserId: () => caller.id,
			currentTenantId: () => 'tenant-1',
			hasAnyPermission: (permissions: string[]) => permissions.some((name) => caller.permissions.includes(name))
		},
		TenantAwareCrudService: class {}
	};
});
jest.mock('../entities/document-share.entity', () => ({ DocumentShare: class {} }));
jest.mock('../repositories/type-orm-document-share.repository', () => ({ TypeOrmDocumentShareRepository: class {} }));
jest.mock('../repositories/mikro-orm-document-share.repository', () => ({ MikroOrmDocumentShareRepository: class {} }));
jest.mock('../dto/document-share.dto', () => ({}));
jest.mock('./document-access.service', () => ({ DocumentAccessService: class {} }));
jest.mock('./document-live.bridge', () => ({ DocumentLiveBridge: class {} }));
jest.mock('./document-notifier.service', () => ({ DocumentNotifierService: class {} }));
jest.mock('./document.service', () => ({ DocumentService: class {} }));

import { PermissionsEnum } from '@gauzy/contracts';
import { Employee, OrganizationTeam, User } from '@gauzy/core';
import { GetDocumentHandler } from '../queries/handlers/get-document.handler';
import { GetDocumentQuery } from '../queries/get-document.query';
import { DocumentShareService } from './document-share.service';

const userRow = (id: string) =>
	new User({
		id,
		tenantId: 'tenant-1',
		firstName: 'Marie',
		lastName: 'Duval',
		name: 'Marie Duval',
		email: 'marie@example.com',
		imageUrl: 'https://example.com/marie.png',
		phoneNumber: '+33 1 00 00 00 00',
		lastLoginAt: new Date('2026-12-01T08:00:00.000Z'),
		preferredLanguage: 'fr'
	} as never);

const employeeRow = (userId: string) =>
	new Employee({
		id: `employee-of-${userId}`,
		tenantId: 'tenant-1',
		userId,
		fullName: 'Marie Duval',
		isActive: true,
		startedWorkOn: new Date('2024-02-01T00:00:00.000Z'),
		employeeLevel: 'L3',
		linkedInUrl: 'https://example.com/in/marie'
	} as never);

const teamRow = () =>
	new OrganizationTeam({
		id: 'team-1',
		name: 'Harbor crew',
		color: '#0a7',
		emoji: '⚓',
		requirePlanToTrack: true,
		notificationDefaults: { mentions: false }
	} as never);

const PRIVATE_USER_FIELDS = ['phoneNumber', 'lastLoginAt', 'preferredLanguage'];
const PRIVATE_EMPLOYEE_FIELDS = ['startedWorkOn', 'employeeLevel', 'linkedInUrl'];

const expectNone = (row: object, fields: string[]) => {
	for (const field of fields) {
		expect(row).not.toHaveProperty(field);
	}
};

beforeEach(() => {
	caller.id = 'user-1';
	caller.permissions = [];
});

describe('DocumentShareService: who a page is shared with', () => {
	const build = () => {
		const rows = [
			{ id: 'share-1', employeeId: 'employee-of-user-2', employee: employeeRow('user-2'), access: 'VIEW' },
			{ id: 'share-2', teamId: 'team-1', team: teamRow(), access: 'EDIT' }
		];
		const repository = {
			findAndCount: jest.fn(async () => [rows, rows.length]),
			findOne: jest.fn(async () => rows[0]),
			update: jest.fn(async () => ({ affected: 1 })),
			softDelete: jest.fn(async () => ({ affected: 1 }))
		};
		const documents = { findOneScoped: jest.fn(async () => ({ id: 'page-1', createdByUserId: 'user-1' })) };
		const access = { canAdministerShares: jest.fn(async () => true) };
		return new DocumentShareService(repository as never, {} as never, documents as never, access as never, {} as never);
	};

	it('names a colleague without the rest of their employee record', async () => {
		const { items, total } = await build().findAllForDocument('page-1');
		const [share] = items;

		expect(total).toBe(2);
		expect(share.employee).toBeInstanceOf(Employee);
		expect(share.employee).toMatchObject({ id: 'employee-of-user-2', userId: 'user-2', fullName: 'Marie Duval' });
		expectNone(share.employee, PRIVATE_EMPLOYEE_FIELDS);
	});

	it('names a team without its settings', async () => {
		const { items } = await build().findAllForDocument('page-1');

		expect(items[1].team).toMatchObject({ id: 'team-1', name: 'Harbor crew', color: '#0a7', emoji: '⚓' });
		expectNone(items[1].team, ['requirePlanToTrack', 'notificationDefaults']);
	});

	it('answers a changed and a revoked share the same way', async () => {
		const changed = await build().updateShare('page-1', 'share-1', { access: 'EDIT' } as never);
		const revoked = await build().deleteShare('page-1', 'share-1');

		expectNone(changed.employee, PRIVATE_EMPLOYEE_FIELDS);
		expectNone(revoked.employee, PRIVATE_EMPLOYEE_FIELDS);
		expect(revoked.employee.fullName).toBe('Marie Duval');
	});

	it('CONTROL: keeps the whole rows for whoever may read employees and teams', async () => {
		caller.permissions = [PermissionsEnum.ORG_EMPLOYEES_VIEW, PermissionsEnum.ORG_TEAM_VIEW];

		const { items } = await build().findAllForDocument('page-1');

		expect(items[0].employee).toMatchObject({ employeeLevel: 'L3' });
		expect(items[1].team).toMatchObject({ requirePlanToTrack: true });
	});
});

describe('GetDocumentHandler: who created, changed and reviewed a page', () => {
	const read = async () => {
		const page = {
			id: 'page-1',
			name: 'Pier 3 safety checklist',
			createdByUser: userRow('user-1'),
			updatedByUser: userRow('user-2'),
			reviewedBy: employeeRow('user-2')
		};
		const documents = { findOneScoped: async () => page, canWrite: async () => true };
		return (await new GetDocumentHandler(documents as never).execute(new GetDocumentQuery('page-1'))) as any;
	};

	it('names a colleague without the rest of their account', async () => {
		const page = await read();

		expect(page.updatedByUser).toBeInstanceOf(User);
		expect(page.updatedByUser).toMatchObject({ id: 'user-2', name: 'Marie Duval', email: 'marie@example.com' });
		expectNone(page.updatedByUser, PRIVATE_USER_FIELDS);
		expect(page.reviewedBy).toMatchObject({ fullName: 'Marie Duval' });
		expectNone(page.reviewedBy, PRIVATE_EMPLOYEE_FIELDS);
	});

	it('CONTROL: keeps the caller’s own account whole, and a colleague’s for whoever manages users', async () => {
		expect((await read()).createdByUser).toHaveProperty('phoneNumber');

		caller.permissions = [PermissionsEnum.ORG_USERS_VIEW];
		expect((await read()).updatedByUser).toHaveProperty('phoneNumber');
	});
});
