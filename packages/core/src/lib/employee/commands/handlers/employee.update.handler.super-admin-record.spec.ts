// Only the shape of the services is needed: the real ones pull the whole core entity graph in.
jest.mock('./../../employee.service', () => ({ EmployeeService: class EmployeeService {} }));
jest.mock('./../../../activity-log/activity-log.service', () => ({ ActivityLogService: class ActivityLogService {} }));

import { ForbiddenException } from '@nestjs/common';
import { IEmployeeUpdateInput, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from './../../../core/context';
import { EmployeeUpdateCommand } from './../employee.update.command';
import { EmployeeUpdateHandler } from './employee.update.handler';

/**
 * A person whose employee records are all inactive or archived cannot sign in, so switching the record of a Super Admin
 * follows the rule of removing it. `PUT /employee/:id`, `PUT /employee/:id/profile`, `updateEmployee` and
 * `updateEmployeeProfile` all save through this handler. A changed work date switches the record too.
 */
describe('EmployeeUpdateHandler: who switches the employee record of a Super Admin', () => {
	const RECORD = 'employee-of-the-target';
	const START = '2026-01-05T00:00:00.000Z';
	const END = '2026-10-30T00:00:00.000Z';
	const CLOSED = { isActive: false, isArchived: true, endWork: new Date(END) };

	let stored: Record<string, unknown>;
	let create: jest.Mock;
	let handler: EmployeeUpdateHandler;

	const signIn = (role: RolesEnum, permissions: PermissionsEnum[] = [], id = 'user-caller') => {
		const granted = [PermissionsEnum.ORG_EMPLOYEES_EDIT, ...permissions];
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id, role: { name: role } } as never);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(id);
		jest.spyOn(RequestContext, 'hasRole').mockImplementation((name) => name === role);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
			granted.includes(permission as PermissionsEnum)
		);
	};

	const store = (role: RolesEnum, values: Record<string, unknown> = {}) => {
		stored = {
			id: RECORD,
			tenantId: 'tenant-1',
			organization: { id: 'organization-1' },
			isActive: true,
			isArchived: false,
			startedWorkOn: new Date(START),
			endWork: null,
			user: { id: 'user-target', role: { name: role } },
			...values
		};
	};

	const save = (input: Record<string, unknown>) =>
		handler.execute(new EmployeeUpdateCommand(RECORD, input as IEmployeeUpdateInput));

	beforeEach(() => {
		create = jest.fn(async (entity) => ({ ...stored, ...entity }));
		const findOneByIdString = jest.fn(async () => ({ ...stored }));
		handler = new EmployeeUpdateHandler(
			{ findOneByIdString, create } as never,
			{} as never,
			{ publish: jest.fn() } as never
		);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['switches it off', {}, { isActive: false }],
		['archives it', {}, { isArchived: true }],
		['ends the work', {}, { endWork: END }],
		['ends the work and states the stored flags', {}, { endWork: END, isActive: true, isArchived: false }],
		['switches it back on', CLOSED, { isActive: true, isArchived: false }],
		['resumes the work', CLOSED, { endWork: null }]
	])('refuses an Admin who %s', async (_name, values, input) => {
		signIn(RolesEnum.ADMIN);
		store(RolesEnum.SUPER_ADMIN, values);

		await expect(save(input)).rejects.toThrow(ForbiddenException);
		expect(create).not.toHaveBeenCalled();
	});

	it.each([
		['sends the whole form back unchanged', { isActive: true, isArchived: false, startedWorkOn: START, endWork: null }],
		['corrects the start date', { startedWorkOn: '2026-02-01T00:00:00.000Z' }],
		['edits another field', { description: 'Founder' }]
	])('CONTROL: an Admin still %s', async (_name, input) => {
		signIn(RolesEnum.ADMIN);
		store(RolesEnum.SUPER_ADMIN);

		await save(input);
		expect(create).toHaveBeenCalledWith(expect.objectContaining({ ...input, id: RECORD }));
	});

	it('CONTROL: an Admin still edits a closed record without switching it', async () => {
		signIn(RolesEnum.ADMIN);
		store(RolesEnum.SUPER_ADMIN, CLOSED);

		await save({ isActive: false, isArchived: true, endWork: END, description: 'Left in October' });
		expect(create).toHaveBeenCalledTimes(1);
	});

	it.each([RolesEnum.ADMIN, RolesEnum.EMPLOYEE])('CONTROL: an Admin still switches the record of a %s', async (role) => {
		signIn(RolesEnum.ADMIN);
		store(role);

		await save({ isActive: false, isArchived: true });
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('CONTROL: a Super Admin switches the record of another one', async () => {
		signIn(RolesEnum.SUPER_ADMIN);
		store(RolesEnum.SUPER_ADMIN);

		await save({ isActive: false });
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('CONTROL: so does a role that edits Super Admins', async () => {
		signIn(RolesEnum.ADMIN, [PermissionsEnum.SUPER_ADMIN_EDIT]);
		store(RolesEnum.SUPER_ADMIN);

		await save({ isActive: false });
		expect(create).toHaveBeenCalledTimes(1);
	});
});
