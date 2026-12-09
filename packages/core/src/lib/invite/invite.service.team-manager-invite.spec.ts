/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or handler — the
 * entity graph has to finish initializing before anything applies the custom validators.
 * See invite-accept.security.spec.ts.
 */
import '../core/entities/internal';
import { ForbiddenException } from '@nestjs/common';
import { InvitationTypeEnum, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { InviteService } from './invite.service';

/**
 * Diane invites Tomasz to Platform as a manager (ever-co/ever-teams#5739). The invitation carries the Employee role and
 * `isTeamManager`. Only a caller who may make managers of the team with their members' work sends or resends one:
 * someone who acts for every employee, or a flagged manager of that team, as making a member a manager gives the flag
 * only to them. An invitation that does not ask for it is sent as before.
 */
const TENANT = 'tenant-1';
const ORGANIZATION = 'org-1';
const PLATFORM = { id: 'team-platform', name: 'Platform' };
const EMPLOYEE_ROLE = { id: 'role-employee', name: RolesEnum.EMPLOYEE };
const ADMIN_ROLE = { id: 'role-admin', name: RolesEnum.ADMIN };
const DIANE = 'employee-diane';

/** Thrown by the stubbed saveMany so the test stops before the e-mail side effects. */
class Saved extends Error {
	constructor(readonly invites: any[]) {
		super('saved');
	}
}

type Caller = { actsForEveryEmployee: boolean; memberships?: Record<string, unknown>[] };

function stubCaller({ actsForEveryEmployee }: Caller) {
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-diane');
	jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(DIANE);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
		(permission) => permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE && actsForEveryEmployee
	);
}

describe('InviteService - an invitation that makes its invitee a manager of its team', () => {
	afterEach(() => jest.restoreAllMocks());

	describe('createBulk', () => {
		function build(caller: Caller, teams = [PLATFORM]) {
			stubCaller(caller);
			const teamEmployeeRepository = {
				findBy: jest.fn(async () => []),
				find: jest.fn(async () => caller.memberships ?? [])
			};
			const service: InviteService = Object.create(InviteService.prototype);
			Object.assign(service, {
				configService: { get: () => 'http://localhost:3030' },
				fetchInvitesRelations: jest.fn(async () => ({
					projects: [],
					departments: [],
					organizationContacts: [],
					organizationTeams: teams
				})),
				userService: { findOneByIdString: jest.fn(async () => ({ id: 'user-diane', role: ADMIN_ROLE })) },
				roleService: { findOneByIdString: jest.fn(async () => EMPLOYEE_ROLE) },
				organizationService: {
					findOneByIdString: jest.fn(async () => ({ id: ORGANIZATION, inviteExpiryPeriod: 7 }))
				},
				findAll: jest.fn(async () => ({ items: [], total: 0 })),
				typeOrmOrganizationTeamEmployeeRepository: teamEmployeeRepository,
				saveMany: jest.fn(async (invites: any[]) => {
					throw new Saved(invites);
				})
			});
			return { service, teamEmployeeRepository };
		}

		async function invitesOf(service: InviteService, body: Record<string, unknown>): Promise<any[]> {
			try {
				await service.createBulk(
					{
						emailIds: ['tomasz.nowak@example.com'],
						organizationId: ORGANIZATION,
						tenantId: TENANT,
						inviteType: InvitationTypeEnum.TEAM,
						teamIds: [PLATFORM.id],
						roleId: EMPLOYEE_ROLE.id,
						...body
					} as any,
					'en' as any
				);
			} catch (error) {
				if (error instanceof Saved) {
					return error.invites;
				}
				throw error;
			}
			throw new Error('saveMany was not reached');
		}

		it('stores isTeamManager with the Employee role for a caller who acts for every employee', async () => {
			const { service, teamEmployeeRepository } = build({ actsForEveryEmployee: true });

			const [invite] = await invitesOf(service, { isTeamManager: true });

			expect(invite).toMatchObject({ isTeamManager: true, roleId: EMPLOYEE_ROLE.id });
			expect(invite.teams).toEqual([PLATFORM]);
			expect(teamEmployeeRepository.find).not.toHaveBeenCalled();
		});

		it("stores it for a flagged manager of the team, read from the caller's own memberships", async () => {
			const memberships = [{ organizationTeamId: PLATFORM.id, employeeId: DIANE, isManager: true }];
			const { service, teamEmployeeRepository } = build({ actsForEveryEmployee: false, memberships });

			const [invite] = await invitesOf(service, { isTeamManager: true });

			expect(invite.isTeamManager).toBe(true);
			expect(teamEmployeeRepository.find).toHaveBeenCalledWith({
				where: expect.objectContaining({ employeeId: DIANE, tenantId: TENANT })
			});
		});

		it('refuses a manager of the team by role alone, and writes no invitation', async () => {
			const memberships = [{ organizationTeamId: PLATFORM.id, employeeId: DIANE, isManager: false }];
			const { service } = build({ actsForEveryEmployee: false, memberships });

			const sending = invitesOf(service, { isTeamManager: true });

			await expect(sending).rejects.toBeInstanceOf(ForbiddenException);
			expect((service as any).saveMany).not.toHaveBeenCalled();
		});

		it('sends an invitation that does not ask for it as before, with isTeamManager false and no extra read', async () => {
			const { service, teamEmployeeRepository } = build({ actsForEveryEmployee: false });

			const [invite] = await invitesOf(service, {});

			expect(invite.isTeamManager).toBe(false);
			expect(teamEmployeeRepository.find).not.toHaveBeenCalled();
		});

		it('reads only a boolean true as asking for it', async () => {
			const { service } = build({ actsForEveryEmployee: true });

			const [invite] = await invitesOf(service, { isTeamManager: 'true' });

			expect(invite.isTeamManager).toBe(false);
		});

		it('sends an invitation of no team as a plain one, without refusing it', async () => {
			const { service } = build({ actsForEveryEmployee: false }, []);

			const [invite] = await invitesOf(service, {
				isTeamManager: true,
				inviteType: InvitationTypeEnum.EMPLOYEE,
				teamIds: []
			});

			expect(invite.isTeamManager).toBe(false);
		});
	});

	describe('resendEmail', () => {
		function build(caller: Caller, isTeamManager: boolean, teamsWithDeleted: object[] = [PLATFORM]) {
			stubCaller(caller);
			jest.spyOn(TenantAwareCrudService.prototype as any, 'update').mockResolvedValue({} as never);
			const emailService = { inviteTeamMember: jest.fn(), inviteUser: jest.fn(), inviteEmployee: jest.fn() };
			const service: InviteService = Object.create(InviteService.prototype);
			Object.assign(service, {
				logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
				configService: { get: () => 'http://localhost:3030' },
				emailService,
				userService: { findOneByIdString: jest.fn(async () => ({ id: 'user-diane', role: ADMIN_ROLE })) },
				typeOrmOrganizationTeamEmployeeRepository: { find: jest.fn(async () => caller.memberships ?? []) },
				findOneByIdString: jest.fn(async () => ({
					id: 'invite-1',
					email: 'tomasz.nowak@example.com',
					organization: { id: ORGANIZATION, tenantId: TENANT },
					role: EMPLOYEE_ROLE,
					teams: [PLATFORM],
					isTeamManager
				})),
				// The invitation's teams with the deleted ones, as the resend's team check reads them
				findOneOrFailByOptions: jest.fn(async () => ({ success: true, record: { teams: teamsWithDeleted } }))
			});
			const resend = () =>
				service.resendEmail({ inviteId: 'invite-1', inviteType: InvitationTypeEnum.TEAM } as any, 'en' as any);
			return { resend, emailService };
		}

		it('refuses a manager of the team by role alone resending a manager invitation', async () => {
			const { resend, emailService } = build({ actsForEveryEmployee: false }, true);

			await expect(resend()).rejects.toBeInstanceOf(ForbiddenException);
			expect(emailService.inviteTeamMember).not.toHaveBeenCalled();
		});

		it('lets a caller who acts for every employee resend it', async () => {
			const { resend, emailService } = build({ actsForEveryEmployee: true }, true);

			await resend();

			expect(emailService.inviteTeamMember).toHaveBeenCalledTimes(1);
		});

		it('refuses a resend that names a deleted team the caller does not manage, as a restored team takes the grant', async () => {
			const memberships = [{ organizationTeamId: PLATFORM.id, employeeId: DIANE, isManager: true }];
			const deletedTeam = { id: 'team-design', name: 'Design', deletedAt: new Date('2026-11-20T00:00:00Z') };
			const { resend, emailService } = build({ actsForEveryEmployee: false, memberships }, true, [
				PLATFORM,
				deletedTeam
			]);

			await expect(resend()).rejects.toBeInstanceOf(ForbiddenException);
			expect(emailService.inviteTeamMember).not.toHaveBeenCalled();
		});

		it('lets a flagged manager of every team of the invitation resend it', async () => {
			const memberships = [{ organizationTeamId: PLATFORM.id, employeeId: DIANE, isManager: true }];
			const { resend, emailService } = build({ actsForEveryEmployee: false, memberships }, true);

			await resend();

			expect(emailService.inviteTeamMember).toHaveBeenCalledTimes(1);
		});

		it('resends a member invitation as before, for a manager by role alone', async () => {
			const { resend, emailService } = build({ actsForEveryEmployee: false }, false);

			await resend();

			expect(emailService.inviteTeamMember).toHaveBeenCalledTimes(1);
		});
	});

	describe('findAllInvites', () => {
		const MEMBER_ROLE_OF = { roleId: EMPLOYEE_ROLE.id, role: EMPLOYEE_ROLE };
		const MANAGER_INVITE = {
			id: 'invite-manager',
			token: 'token-manager',
			code: '111111',
			isTeamManager: true,
			...MEMBER_ROLE_OF
		};
		const MEMBER_INVITE = {
			id: 'invite-member',
			token: 'token-member',
			code: '222222',
			isTeamManager: false,
			...MEMBER_ROLE_OF
		};

		function list(caller: Caller) {
			stubCaller(caller);
			jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => {
				const mayIssueInvites = permission === PermissionsEnum.ORG_INVITE_EDIT;
				const actsForEveryone = permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE;
				return mayIssueInvites || (actsForEveryone && caller.actsForEveryEmployee);
			});
			const items = [{ ...MANAGER_INVITE }, { ...MEMBER_INVITE }];
			jest.spyOn(TenantAwareCrudService.prototype, 'findAll').mockResolvedValue({ items, total: items.length });
			// The invitations' teams, read apart from the register with the deleted ones
			jest.spyOn(TenantAwareCrudService.prototype, 'find').mockResolvedValue([
				{ id: MANAGER_INVITE.id, teams: [PLATFORM] },
				{ id: MEMBER_INVITE.id, teams: [PLATFORM] }
			] as never);
			const teamEmployeeRepository = { find: jest.fn(async () => caller.memberships ?? []) };
			const service: InviteService = Object.create(InviteService.prototype);
			Object.assign(service, {
				userService: { findOneByIdString: jest.fn(async () => ({ id: 'user-diane', role: ADMIN_ROLE })) },
				roleService: { find: jest.fn(async () => [EMPLOYEE_ROLE]) },
				typeOrmOrganizationTeamEmployeeRepository: teamEmployeeRepository
			});
			return { service, items, teamEmployeeRepository };
		}

		it("withholds a manager invitation's credentials from a manager of its team by role alone", async () => {
			const memberships = [{ organizationTeamId: PLATFORM.id, employeeId: DIANE, isManager: false }];
			const { service, items } = list({ actsForEveryEmployee: false, memberships });

			await service.findAllInvites({} as any);

			expect(items[0]).toEqual({ id: MANAGER_INVITE.id, isTeamManager: true, ...MEMBER_ROLE_OF });
			expect(items[1]).toEqual(MEMBER_INVITE);
		});

		it('keeps them for a flagged manager of its team', async () => {
			const memberships = [{ organizationTeamId: PLATFORM.id, employeeId: DIANE, isManager: true }];
			const { service, items } = list({ actsForEveryEmployee: false, memberships });

			await service.findAllInvites({} as any);

			expect(items).toEqual([MANAGER_INVITE, MEMBER_INVITE]);
		});

		it('keeps them for a caller who acts for every employee, without reading memberships', async () => {
			const { service, items, teamEmployeeRepository } = list({ actsForEveryEmployee: true });

			await service.findAllInvites({} as any);

			expect(items).toEqual([MANAGER_INVITE, MEMBER_INVITE]);
			expect(teamEmployeeRepository.find).not.toHaveBeenCalled();
		});
	});
});
