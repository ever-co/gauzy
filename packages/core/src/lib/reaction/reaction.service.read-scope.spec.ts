/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { IUser, PermissionsEnum, ReactionEntityEnum, RolesEnum } from '@gauzy/contracts';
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
	const REACTION = 'c0000000-0000-4000-8000-000000000001';
	const AUTHOR_EMPLOYEE = 'd0000000-0000-4000-8000-000000000001';

	let service: ReactionService;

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
		repository.seed({
			id: REACTION,
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			employeeId: AUTHOR_EMPLOYEE,
			entity: ReactionEntityEnum.Comment
		} as Reaction);
		service = new ReactionService(repository as never, {} as never, {} as never, {} as never);
	});

	afterEach(() => jest.restoreAllMocks());

	it('lists none to a caller with no employee record', async () => {
		signIn({ id: 'viewer-user' }, RolesEnum.VIEWER);

		expect(await service.findAll()).toEqual({ items: [], total: 0 });
		expect(await service.countBy()).toBe(0);
	});

	it.each([
		{ reader: 'its employee', user: { id: 'author-user', employeeId: AUTHOR_EMPLOYEE }, role: RolesEnum.EMPLOYEE },
		{ reader: 'an administrator with no employee record', user: { id: 'admin-user' }, role: RolesEnum.ADMIN },
		{
			reader: 'a CHANGE_SELECTED_EMPLOYEE holder',
			user: { id: 'lead-user', employeeId: 'lead-employee' },
			role: RolesEnum.MANAGER,
			permissions: [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE]
		}
	])('lists it to $reader', async ({ user, role, permissions }) => {
		signIn(user, role, permissions);

		expect(await service.findAll()).toMatchObject({ items: [{ id: REACTION }], total: 1 });
	});
});
