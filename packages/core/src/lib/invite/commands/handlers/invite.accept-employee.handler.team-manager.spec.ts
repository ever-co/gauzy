import { InviteAcceptEmployeeHandler } from './invite.accept-employee.handler';

/**
 * Tomasz accepts Diane's invitation to Platform as a manager (ever-co/ever-teams#5739): his membership of Platform takes
 * the MANAGER role and the `isManager` flag, as making a member a manager of the team gives them. A member invitation
 * gives a plain membership, as before, and reads no role.
 */
const TENANT = 'tenant-1';
const ORGANIZATION = 'organization-1';
const MANAGER_ROLE = { id: 'role-manager', name: 'MANAGER' };
const TOMASZ = { id: 'employee-tomasz', organizationId: ORGANIZATION, tenantId: TENANT };

type SavedMember = { employee?: { id: string }; isManager?: boolean; roleId?: string };

function build(isTeamManager: boolean | undefined, members: { employeeId: string; isActive?: boolean }[] = []) {
	const inviteService = { findTeamManagerRole: jest.fn(async () => MANAGER_ROLE) };
	const savedMembers: SavedMember[] = [];
	const teamRepository = {
		create: jest.fn((row) => ({ ...row })),
		save: jest.fn(async (team: { members: SavedMember[] }) => {
			savedMembers.push(...team.members.filter((member) => member.employee));
			return team;
		})
	};
	const handler = new InviteAcceptEmployeeHandler(
		inviteService as never,
		undefined as never,
		undefined as never,
		undefined as never,
		undefined as never,
		undefined as never,
		undefined as never,
		teamRepository as never,
		undefined as never,
		undefined as never
	);
	const invite = {
		id: 'invite-1',
		tenantId: TENANT,
		organizationId: ORGANIZATION,
		isTeamManager,
		teams: [{ id: 'team-platform', name: 'Platform', members }]
	};
	const join = () => handler.updateEmployeeMemberships(invite as never, TOMASZ as never);
	return { join, inviteService, savedMembers, teamRepository };
}

describe('InviteAcceptEmployeeHandler - the team memberships of an accepted invitation', () => {
	it('makes the invitee of a manager invitation a manager of its team', async () => {
		const { join, savedMembers, inviteService } = build(true);

		await join();

		expect(savedMembers).toHaveLength(1);
		expect(savedMembers[0]).toMatchObject({
			employee: TOMASZ,
			isManager: true,
			roleId: MANAGER_ROLE.id,
			organizationId: ORGANIZATION,
			tenantId: TENANT
		});
		expect(inviteService.findTeamManagerRole).toHaveBeenCalledWith(TENANT);
	});

	it.each([false, undefined])(
		'gives the invitee of an invitation with isTeamManager %s a plain membership, and reads no role',
		async (isTeamManager) => {
			const { join, savedMembers, inviteService } = build(isTeamManager);

			await join();

			expect(savedMembers).toHaveLength(1);
			expect(savedMembers[0].isManager).toBeUndefined();
			expect(savedMembers[0].roleId).toBeUndefined();
			expect(inviteService.findTeamManagerRole).not.toHaveBeenCalled();
		}
	);

	it('leaves an active membership the invitee already has as it is', async () => {
		const { join, teamRepository } = build(true, [{ employeeId: TOMASZ.id, isActive: true }]);

		await join();

		expect(teamRepository.save).not.toHaveBeenCalled();
	});
});
