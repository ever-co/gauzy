import '../entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../context';
import {
	Employee,
	Organization,
	OrganizationContact,
	OrganizationProject,
	OrganizationTeam,
	Task,
	User
} from '../entities/internal';
import { relationEdges, relationGraphOf } from '../testing/relation-graph';
import { ORGANIZATION_SENSITIVE_RELATIONS } from './organization-sensitive-relations.config';
import { assertSensitiveRelationsAllowed } from './sensitive-relations.helper';
import {
	REACHED_ROW_SENSITIVE_RELATIONS,
	TRACKED_DATA_SENSITIVE_RELATIONS
} from './tracked-data-sensitive-relations.config';

/**
 * An employee reads their own profile with their address. The same relation loaded from a team, a task or a project
 * answers a colleague's home address or phone numbers, so there it asks for ORG_EMPLOYEES_VIEW.
 */
describe('an employee reached through another row', () => {
	let granted: PermissionsEnum[];
	const check = (root: Function, relations: unknown) => () =>
		assertSensitiveRelationsAllowed(relationGraphOf(root), relations);

	beforeEach(() => {
		granted = [];
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as any);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
	});

	afterEach(() => jest.restoreAllMocks());

	const forms: Array<[string, unknown]> = [
		['the array form, which `relations[0]=` is parsed into', ['members.employee.contact']],
		['the comma-separated form', 'members,members.employee.contact'],
		['the object form', { members: { employee: { contact: true } } }],
		['an array of objects', [{ members: { employee: { contact: 'x' } } }]]
	];

	it.each(forms)('refuses the address from a team without ORG_EMPLOYEES_VIEW, in %s', (_form, relations) => {
		expect(check(OrganizationTeam, relations)).toThrow(ForbiddenException);
		expect(check(OrganizationTeam, relations)).toThrow(new RegExp(PermissionsEnum.ORG_EMPLOYEES_VIEW));
	});

	it.each(forms)('answers it with ORG_EMPLOYEES_VIEW, in %s', (_form, relations) => {
		granted = [PermissionsEnum.ORG_EMPLOYEES_VIEW];

		expect(check(OrganizationTeam, relations)).not.toThrow();
	});

	it('walks a path whose only gated name is declared for reached rows alone', () => {
		const declaredElsewhere = [
			...Object.keys(ORGANIZATION_SENSITIVE_RELATIONS),
			...Object.keys(ORGANIZATION_SENSITIVE_RELATIONS['organization']),
			...Object.values(TRACKED_DATA_SENSITIVE_RELATIONS).flatMap((relations) => Object.keys(relations))
		];
		expect(declaredElsewhere).not.toContain('phoneNumbers');

		expect(check(Task, ['members.phoneNumbers'])).toThrow(new RegExp(PermissionsEnum.ORG_EMPLOYEES_VIEW));
	});

	it.each(['timeOffRequests', 'requestApprovals', 'settings', 'favorites', 'assignedComments'])(
		'refuses %s of a colleague to a caller who may not act for them, and leaves the employee’s own alone',
		(relation) => {
			granted = [PermissionsEnum.ORG_EMPLOYEES_VIEW];
			expect(check(OrganizationTeam, [`members.employee.${relation}`])).toThrow(
				new RegExp(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)
			);
			expect(check(Employee, [relation])).not.toThrow();

			granted = [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE];
			expect(check(OrganizationTeam, [`members.employee.${relation}`])).not.toThrow();
		}
	);

	it.each([[['contact']], [['phoneNumbers']], [{ contact: true }]])(
		'leaves a read that starts at the employee alone: %j',
		(relations) => {
			expect(check(Employee, relations)).not.toThrow();
		}
	);

	it('gates a path that starts at the employee and comes back to a colleague', () => {
		expect(check(Employee, ['teams.organizationTeam.members.employee.contact'])).toThrow(ForbiddenException);
	});

	it('keeps the contact of an organization and of a client as they were', () => {
		expect(check(Task, ['organization.contact'])).toThrow(new RegExp(PermissionsEnum.ORG_CONTACT_VIEW));
		expect(check(Organization, ['contact'])).toThrow(new RegExp(PermissionsEnum.ORG_CONTACT_VIEW));
		expect(check(OrganizationContact, ['contact'])).not.toThrow();
		expect(check(OrganizationProject, ['organizationContact.contact'])).not.toThrow();
	});

	it('keeps the permissions that already guard an employee reached through another row', () => {
		granted = [PermissionsEnum.ORG_EMPLOYEES_VIEW];

		expect(check(OrganizationTeam, ['members.employee.timeLogs'])).toThrow(
			new RegExp(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)
		);
		expect(check(Task, ['organization.employees.user'])).toThrow(new RegExp(PermissionsEnum.ORG_USERS_VIEW));
	});

	/**
	 * Clients released until 2024 asked `/user/me` for `employee.contact`. A user has had no `employee` relation since,
	 * so the walk finds no employee there and the answer such a client gets is not this check's to change.
	 */
	it('refuses nothing on a path a user row does not have, and still gates a colleague reached from one', () => {
		const fromUser = relationEdges().filter(({ from, to }) => from === User.name && to === Employee.name);
		expect(fromUser).toEqual([]);

		expect(check(User, ['employee.contact', 'role.rolePermissions'])).not.toThrow();
		expect(check(User, ['defaultTeam.members.employee.contact'])).toThrow(ForbiddenException);
	});

	it('names only relations the entities declare, and none another table gates on the same entity', () => {
		const declared = new Set(relationEdges().map(({ from, property }) => `${from}.${property}`));

		for (const [entity, relations] of Object.entries(REACHED_ROW_SENSITIVE_RELATIONS)) {
			for (const relation of Object.keys(relations)) {
				expect(declared).toContain(`${entity}.${relation}`);
				expect(Object.keys(TRACKED_DATA_SENSITIVE_RELATIONS[entity] ?? {})).not.toContain(relation);
			}
		}
	});
});
