// The handler is exercised with its collaborators stubbed; importing the real services drags in the whole
// core entity graph (pre-existing circular import). Same technique as employee.create.handler.agent-account.spec.ts.
jest.mock('../../../auth/auth.service', () => ({ AuthService: class AuthService {} }));
jest.mock('../../../user-organization/user-organization.services', () => ({
	UserOrganizationService: class UserOrganizationService {}
}));
jest.mock('../../employee.service', () => ({ EmployeeService: class EmployeeService {} }));
jest.mock('../../../email-send/email.service', () => ({ EmailService: class EmailService {} }));
jest.mock('../../../role/role.service', () => ({ RoleService: class RoleService {} }));
jest.mock('../../../user/user.service', () => ({ UserService: class UserService {} }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../../../core/context';
import { EmployeeCreateCommand } from '../employee.create.command';
import { EmployeeCreateHandler } from './employee.create.handler';

/**
 * `POST /employee` and `POST /employee/bulk` pass their body on unchecked, and a save that names a stored row writes
 * that row. A create files a new employee: a stored one is edited through the update, whose rules it applies.
 */
describe('EmployeeCreateHandler: a create never writes a stored employee', () => {
	const STORED = 'employee-stored';
	const PERSON = { id: 'user-person', email: 'ada@example.com', role: { name: RolesEnum.EMPLOYEE } };

	let create: jest.Mock;
	let findOneByIdString: jest.Mock;
	let handler: EmployeeCreateHandler;

	const file = (input: Record<string, unknown>) =>
		handler.execute(new EmployeeCreateCommand({ organizationId: 'organization-1', ...input } as never));

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		create = jest.fn(async (employee) => ({ id: 'employee-new', ...employee }));
		findOneByIdString = jest.fn(async (id: string) => {
			if (id !== STORED) {
				throw new NotFoundException();
			}
			return { id };
		});
		const employeeService = {
			assertNotAgentAccount: jest.fn(),
			assertNotPlaceholderAccount: jest.fn(),
			findOneByWhereOptions: jest.fn().mockRejectedValue(new NotFoundException()),
			findOneByIdString,
			create
		};
		const userService = {
			findOneByOptions: jest.fn().mockResolvedValue(PERSON),
			findOneByIdString: jest.fn().mockResolvedValue(PERSON)
		};
		handler = new EmployeeCreateHandler(
			{ execute: jest.fn() } as never,
			employeeService as never,
			{ addUserToOrganization: jest.fn() } as never,
			{} as never,
			{ welcomeUser: jest.fn() } as never,
			{} as never,
			userService as never
		);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['the user by id', { userId: PERSON.id }],
		['the user by e-mail', { user: { email: PERSON.email } }]
	])('refuses the id of a stored employee in a body that names %s', async (_name, person) => {
		await expect(file({ id: STORED, isActive: false, ...person })).rejects.toThrow(BadRequestException);

		expect(create).not.toHaveBeenCalled();
		// A removed employee is a stored one too.
		expect(findOneByIdString).toHaveBeenCalledWith(STORED, { withDeleted: true });
	});

	it('CONTROL: files a new employee under an id of the caller that no employee has', async () => {
		await file({ id: 'employee-chosen', userId: PERSON.id });

		expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: 'employee-chosen', user: PERSON }));
	});

	it('CONTROL: files a new employee when the body names no id, without another read', async () => {
		await file({ userId: PERSON.id });

		expect(create).toHaveBeenCalledTimes(1);
		expect(findOneByIdString).not.toHaveBeenCalled();
	});
});
