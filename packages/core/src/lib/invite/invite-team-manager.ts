import { ID, IInvite, IOrganizationTeam, IOrganizationTeamEmployee, IRole } from '@gauzy/contracts';
import { mayFlagTeamManagers } from '../organization-team-employee/team-manager-membership';
import type { OrganizationTeamEmployee } from '../organization-team-employee/organization-team-employee.entity';

/** The columns of a team membership that make its member a manager of the team. */
export type TeamManagerColumns = Pick<IOrganizationTeamEmployee, 'roleId' | 'isManager'>;

/** A membership of the caller, as read to decide which teams they may invite managers to. */
export type CallerTeamMembership = Pick<
	OrganizationTeamEmployee,
	'organizationTeamId' | 'employeeId' | 'isManager' | 'isActive' | 'isArchived'
>;

/** Reads the MANAGER role of a tenant, or null when the tenant has none. */
export interface TeamManagerRoleReader {
	findTeamManagerRole(tenantId: ID): Promise<Pick<IRole, 'id'> | null>;
}

/**
 * The columns that make a new membership a manager one: the `isManager` flag, and the MANAGER role when the tenant has
 * it. These are the columns making a member a manager of a team writes for a caller who acts for the team's members.
 *
 * @param managerRole - The MANAGER role of the invitation's tenant, or null.
 */
export function teamManagerColumnsOf(managerRole: Pick<IRole, 'id'> | null): Partial<TeamManagerColumns> {
	if (!managerRole?.id) {
		return { isManager: true };
	}
	return { isManager: true, roleId: managerRole.id };
}

/**
 * The columns the memberships an accepted invitation creates take: the manager ones for an invitation that makes its
 * invitee a manager of its teams, none for any other, whose memberships are created as before. Only an invitation that
 * makes a manager reads the role.
 *
 * @param invite - The invitation being accepted.
 * @param roles - Reads the MANAGER role of the invitation's tenant.
 */
export async function teamManagerColumnsOfInvite(
	invite: Pick<IInvite, 'isTeamManager' | 'tenantId'>,
	roles: TeamManagerRoleReader
): Promise<Partial<TeamManagerColumns>> {
	if (invite.isTeamManager !== true) {
		return {};
	}
	const managerRole = await roles.findTeamManagerRole(invite.tenantId);
	return teamManagerColumnsOf(managerRole);
}

/**
 * The teams among `teams` that the caller may not invite managers to. Making a member a manager of a team gives the
 * flag only to a caller who may act for its members (`mayFlagTeamManagers`): someone who acts for every employee, or a
 * flagged manager of that team. An invitation that gives the flag on accept takes the same caller.
 *
 * @param teams - The teams of the invitation.
 * @param callerMemberships - The caller's memberships of those teams.
 * @param callerEmployeeId - The caller's employee, or null.
 * @param actsForEveryEmployee - Whether the caller holds CHANGE_SELECTED_EMPLOYEE.
 */
export function teamsOutOfManagerReach<T extends Pick<IOrganizationTeam, 'id'>>(
	teams: ReadonlyArray<T>,
	callerMemberships: ReadonlyArray<CallerTeamMembership>,
	callerEmployeeId: ID | null,
	actsForEveryEmployee: boolean
): T[] {
	return teams.filter((team) => {
		const membershipsOfTeam = callerMemberships.filter((member) => member.organizationTeamId === team.id);
		return !mayFlagTeamManagers(membershipsOfTeam, callerEmployeeId, actsForEveryEmployee);
	});
}
