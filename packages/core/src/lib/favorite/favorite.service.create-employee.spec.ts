/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — see
 * `favorite.resolver.spec.ts` / `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { BaseEntityEnum, IUser, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { asTenantUser, createTenantFixture } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { FavoriteService } from './favorite.service';
import { managerWithoutTables } from '../core/testing/manager-without-tables';

/**
 * `POST /favorite` (and `createFavorite`) take the employee of the favorite from the request body only for a caller
 * who may act for other employees (an admin, a CHANGE_SELECTED_EMPLOYEE holder); any other caller files a favorite on
 * their own list only.
 */
describe('FavoriteService.create — whose favorite it is', () => {
	const NAMED_EMPLOYEE = 'named-employee';
	const input = {
		entity: BaseEntityEnum.Task,
		entityId: 'task-1',
		organizationId: 'org-1',
		employeeId: NAMED_EMPLOYEE
	};

	let restore: () => void;
	let service: FavoriteService;
	let saved: jest.Mock;

	beforeEach(() => {
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		service = new FavoriteService(
			{} as never,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{
				metadata: { tableName: 'favorite', hasColumnWithPropertyPath: () => true },
				manager: managerWithoutTables
			} as any,
			{} as never,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			{ findOneByIdString: jest.fn(async (id: string) => ({ id })) } as any
		);
		jest.spyOn(service, 'findOneByWhereOptions').mockRejectedValue(new Error('none'));
		saved = jest.fn(async (favorite) => favorite);
		jest.spyOn(service, 'save').mockImplementation(saved);
	});

	afterEach(() => {
		restore?.();
		jest.restoreAllMocks();
	});

	it('refuses a caller with no employee record who names another employee', async () => {
		({ restore } = asTenantUser(createTenantFixture()));

		// (create() answers every failure as a 400 that carries the reason)
		await expect(service.create(input)).rejects.toThrow(/may act for other employees/);
		expect(saved).not.toHaveBeenCalled();
	});

	it('CONTROL: an employee files the favorite on their own list, whatever the body names', async () => {
		({ restore } = asTenantUser(createTenantFixture({ user: { employeeId: 'own-employee' } as IUser })));

		await service.create(input);

		expect(saved.mock.calls[0][0]).toMatchObject({ employeeId: 'own-employee' });
	});

	it('CONTROL: a caller who may act for other employees files it for the employee they name', async () => {
		({ restore } = asTenantUser(createTenantFixture({ user: { employeeId: 'own-employee' } as IUser }), {
			permissions: [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE]
		}));

		await service.create(input);

		expect(saved.mock.calls[0][0]).toMatchObject({ employeeId: NAMED_EMPLOYEE });
	});

	it('CONTROL: an admin with no employee record files it for the employee they name', async () => {
		({ restore } = asTenantUser(createTenantFixture()));
		(RequestContext.hasRoles as jest.Mock).mockImplementation((roles: RolesEnum[]) =>
			roles.includes(RolesEnum.ADMIN)
		);

		await service.create(input);

		expect(saved.mock.calls[0][0]).toMatchObject({ employeeId: NAMED_EMPLOYEE });
	});
});
