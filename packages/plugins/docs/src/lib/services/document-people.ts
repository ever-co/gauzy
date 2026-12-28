import { IEmployee, IOrganizationTeam, PermissionsEnum } from '@gauzy/contracts';
import { Employee, OrganizationTeam, RequestContext } from '@gauzy/core';
import type { DocumentShare } from '../entities/document-share.entity';

/** What the members list of an organization shows of a colleague's employee record. */
const COLLEAGUE_EMPLOYEE_FIELDS: readonly (keyof IEmployee)[] = [
	'id',
	'tenantId',
	'organizationId',
	'userId',
	'fullName',
	'profile_link',
	'isActive',
	'isArchived',
	'isOnline',
	'isAway',
	'isPlaceholder'
];

/** What names and pictures a team, without its settings. */
const TEAM_FIELDS: readonly (keyof IOrganizationTeam)[] = [
	'id',
	'tenantId',
	'organizationId',
	'name',
	'color',
	'emoji',
	'logo',
	'image',
	'imageId',
	'prefix',
	'public',
	'profile_link',
	'isActive',
	'isArchived'
];

/** The permissions the platform's own routes ask for before they answer the whole row. */
const EMPLOYEE_READERS = [PermissionsEnum.ORG_EMPLOYEES_VIEW, PermissionsEnum.ORG_EMPLOYEES_EDIT];
const TEAM_READERS = [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TEAM_VIEW];

/**
 * Keeps the employee or team a document is shared with to what the caller may read of them elsewhere.
 *
 * The share joins the whole row, and the creator of a page may share it with any colleague. The share is changed in
 * place, so it keeps its class.
 *
 * @param share The share as read.
 * @returns The same share.
 */
export function withPublicGrantee(share: DocumentShare): DocumentShare {
	if (share.employee) {
		share.employee = readableEmployee(share.employee);
	}
	if (share.team) {
		share.team = readableTeam(share.team);
	}
	return share;
}

function readableEmployee(employee: IEmployee): Employee {
	const isCaller = !!employee.userId && employee.userId === RequestContext.currentUserId();
	if (isCaller || RequestContext.hasAnyPermission(EMPLOYEE_READERS)) {
		return employee as Employee;
	}
	return new Employee(only(employee, COLLEAGUE_EMPLOYEE_FIELDS) as Partial<Employee>);
}

function readableTeam(team: IOrganizationTeam): OrganizationTeam {
	if (RequestContext.hasAnyPermission(TEAM_READERS)) {
		return team as OrganizationTeam;
	}
	return new OrganizationTeam(only(team, TEAM_FIELDS) as Partial<OrganizationTeam>);
}

/** A copy of a row that holds the named fields it has, and nothing else. */
function only<T extends object>(row: T, fields: readonly (keyof T)[]): Partial<T> {
	const kept: Partial<T> = {};
	for (const field of fields) {
		if (field in row) {
			kept[field] = row[field];
		}
	}
	return kept;
}
