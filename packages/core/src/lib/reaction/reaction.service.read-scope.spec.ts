/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { In } from 'typeorm';
import { IUser, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { CrudService } from '../core/crud/crud.service';
import { InMemoryTenantRepository } from '../core/testing/tenant-isolation/in-memory-tenant-repository';
import { asTenantUser } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { MultiORMEnum } from '../core/utils';
import { Reaction } from './reaction.entity';
import { ReactionService } from './reaction.service';

/** `GET /reaction`, `GET /reaction/count` and `reactions` state no permission: the rows are kept by their employee. */
describe('ReactionService — whose reactions a caller lists', () => {
	const TENANT = 'a0000000-0000-4000-8000-000000000001';
	const ORGANIZATION = 'b0000000-0000-4000-8000-000000000001';
	const AUTHOR_EMPLOYEE = 'd0000000-0000-4000-8000-000000000001';

	let service: ReactionService;
	let list: jest.SpyInstance;
	let count: jest.SpyInstance;

	const signIn = (user: Partial<IUser>, role: RolesEnum, permissions: PermissionsEnum[] = []) => {
		asTenantUser(
			{
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				user: { ...user, tenantId: TENANT, lastOrganizationId: ORGANIZATION } as IUser
			},
			{ permissions }
		);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(user.id);
		jest.spyOn(RequestContext, 'currentRoleName').mockReturnValue(role);
	};

	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		const repository = new InMemoryTenantRepository<Reaction>(
			new Set(['id', 'tenantId', 'organizationId', 'employeeId'])
		);
		// The conditions are what is checked: the in-memory repository does not evaluate the `Not` that leaves chat out.
		list = jest.spyOn(repository, 'findAndCount').mockResolvedValue([[], 0]);
		count = jest.spyOn(repository, 'count').mockResolvedValue(0);
		service = new ReactionService(repository as never, {} as never, {} as never, {} as never);
	});

	afterEach(() => jest.restoreAllMocks());

	const readConditions = async () => {
		await service.findAll();
		await service.countBy();
		return [list.mock.calls[0][0].where, count.mock.calls[0][0].where];
	};

	it('lists none to a caller with no employee record', async () => {
		signIn({ id: 'viewer-user' }, RolesEnum.VIEWER);

		for (const where of await readConditions()) {
			expect(where).toMatchObject({ tenantId: TENANT, employeeId: In([]) });
		}
	});

	it('lists an employee their own', async () => {
		signIn({ id: 'author-user', employeeId: AUTHOR_EMPLOYEE }, RolesEnum.EMPLOYEE);

		for (const where of await readConditions()) {
			expect(where).toMatchObject({ tenantId: TENANT, employeeId: AUTHOR_EMPLOYEE });
		}
	});

	it.each([
		{ reader: 'an administrator with no employee record', user: { id: 'admin-user' }, role: RolesEnum.ADMIN },
		{
			reader: 'a CHANGE_SELECTED_EMPLOYEE holder',
			user: { id: 'lead-user', employeeId: 'lead-employee' },
			role: RolesEnum.MANAGER,
			permissions: [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE]
		}
	])('lists every one to $reader', async ({ user, role, permissions }) => {
		signIn(user, role, permissions);

		for (const where of await readConditions()) {
			expect(where).toMatchObject({ tenantId: TENANT });
			expect(where).not.toHaveProperty('employeeId');
		}
	});
});
