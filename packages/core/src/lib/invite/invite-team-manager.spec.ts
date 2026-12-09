import { teamManagerColumnsOf, teamManagerColumnsOfInvite, teamsOutOfManagerReach } from './invite-team-manager';

/**
 * An invitation can make its invitee a manager of its teams (ever-co/ever-teams#5739). Accepting it gives the
 * membership what making a member a manager of a team gives: the MANAGER role and the `isManager` flag. Only a caller
 * who may give that flag sends one: someone who acts for every employee, or a flagged manager of the team.
 */
const TENANT = 'tenant-1';
const PLATFORM = { id: 'team-platform' };
const DESIGN = { id: 'team-design' };
const MANAGER_ROLE = { id: 'role-manager' };
const DIANE = 'employee-diane';

describe('teamManagerColumnsOf', () => {
	it('gives the flag and the MANAGER role', () => {
		expect(teamManagerColumnsOf(MANAGER_ROLE)).toEqual({ isManager: true, roleId: MANAGER_ROLE.id });
	});

	it('still gives the flag when the tenant has no MANAGER role', () => {
		expect(teamManagerColumnsOf(null)).toEqual({ isManager: true });
	});
});

describe('teamManagerColumnsOfInvite', () => {
	it('gives the manager columns for an invitation that makes its invitee a manager', async () => {
		const roles = { findTeamManagerRole: jest.fn(async () => MANAGER_ROLE) };

		const columns = await teamManagerColumnsOfInvite({ isTeamManager: true, tenantId: TENANT }, roles);

		expect(columns).toEqual({ isManager: true, roleId: MANAGER_ROLE.id });
		expect(roles.findTeamManagerRole).toHaveBeenCalledWith(TENANT);
	});

	it.each([false, null, undefined])(
		'gives no column, and reads no role, for an invitation with isTeamManager %s',
		async (isTeamManager) => {
			const roles = { findTeamManagerRole: jest.fn(async () => MANAGER_ROLE) };

			const invite = { isTeamManager: isTeamManager as boolean, tenantId: TENANT };

			await expect(teamManagerColumnsOfInvite(invite, roles)).resolves.toEqual({});
			expect(roles.findTeamManagerRole).not.toHaveBeenCalled();
		}
	);
});

describe('teamsOutOfManagerReach', () => {
	const flagged = (organizationTeamId: string, overrides: Record<string, unknown> = {}) => ({
		organizationTeamId,
		employeeId: DIANE,
		isManager: true,
		isActive: true,
		isArchived: false,
		...overrides
	});

	it('leaves every team in reach of a caller who acts for every employee', () => {
		expect(teamsOutOfManagerReach([PLATFORM, DESIGN], [], null, true)).toEqual([]);
	});

	it('leaves in reach the teams the caller manages with the flag, and only those', () => {
		const memberships = [flagged(PLATFORM.id), flagged(DESIGN.id, { isManager: false })];

		expect(teamsOutOfManagerReach([PLATFORM, DESIGN], memberships, DIANE, false)).toEqual([DESIGN]);
	});

	it('puts out of reach a team the caller manages by role alone, as making a manager gives them no flag there', () => {
		const roleOnly = flagged(PLATFORM.id, { isManager: null });

		expect(teamsOutOfManagerReach([PLATFORM], [roleOnly], DIANE, false)).toEqual([PLATFORM]);
	});

	it('puts out of reach a team whose flagged membership is archived or inactive', () => {
		const archived = flagged(PLATFORM.id, { isArchived: true });
		const inactive = flagged(DESIGN.id, { isActive: false });

		expect(teamsOutOfManagerReach([PLATFORM, DESIGN], [archived, inactive], DIANE, false)).toEqual([
			PLATFORM,
			DESIGN
		]);
	});

	it('puts every team out of reach of a caller with no employee', () => {
		expect(teamsOutOfManagerReach([PLATFORM], [flagged(PLATFORM.id)], null, false)).toEqual([PLATFORM]);
	});
});
