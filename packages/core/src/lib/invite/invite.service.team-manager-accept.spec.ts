/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or handler — the
 * entity graph has to finish initializing before anything applies the custom validators.
 * See invite-accept.security.spec.ts.
 */
import '../core/entities/internal';
import { InviteActionEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { InviteService } from './invite.service';

/**
 * Tomasz accepts Diane's invitation to Platform as a manager (ever-co/ever-teams#5739) from an account of another
 * workspace. Whether that workspace already has an account for him or one is created, his membership of Platform takes
 * the MANAGER role of the invitation's workspace and the `isManager` flag, as making a member a manager gives them. An
 * invitation that does not ask for it is accepted as before, and reads no role.
 */
const TENANT = 'tenant-1';
const OTHER_TENANT = 'tenant-other';
const ORGANIZATION = 'org-1';
const PLATFORM = { id: 'team-platform', name: 'Platform' };
const EMPLOYEE_ROLE = { id: 'role-employee', name: RolesEnum.EMPLOYEE };
const MANAGER_ROLE = { id: 'role-manager', name: RolesEnum.MANAGER };

describe('InviteService - accepting an invitation that makes its invitee a manager of its team', () => {
	afterEach(() => jest.restoreAllMocks());

	describe('handleInvitationResponse in another workspace', () => {
		function build(isTeamManager: boolean, invitedTenantUser: unknown) {
			const user = {
				id: 'user-tomasz',
				email: 'tomasz.nowak@example.com',
				tenantId: TENANT,
				emailVerifiedAt: new Date('2026-01-01T00:00:00Z')
			};
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as never);
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);

			const row = {
				id: 'invite-1',
				email: user.email,
				token: 'token-1',
				code: '482913',
				fullName: 'Tomasz Nowak',
				organizationId: ORGANIZATION,
				invitedByUserId: 'user-diane',
				tenantId: OTHER_TENANT,
				tenant: { id: OTHER_TENANT },
				role: EMPLOYEE_ROLE,
				isTeamManager,
				teams: [PLATFORM]
			};
			const qb = {
				setFindOptions: jest.fn(),
				andWhere: jest.fn(),
				where: jest.fn((fn: (query: unknown) => void) => fn(qb)),
				getOne: jest.fn(async () => row)
			};
			const deps = {
				typeOrmRepository: {
					metadata: { tableName: 'invite' },
					createQueryBuilder: jest.fn(() => qb),
					findOne: jest.fn(async () => ({ id: 'invite-1' }))
				},
				typeOrmUserRepository: { findOne: jest.fn(async () => invitedTenantUser) },
				typeOrmEmployeeRepository: { findOneOrFail: jest.fn(async () => ({ id: 'employee-tomasz' })) },
				typeOrmOrganizationTeamEmployeeRepository: { save: jest.fn(async (value: unknown) => value) },
				roleService: { typeOrmRoleRepository: { findOne: jest.fn(async () => MANAGER_ROLE) } },
				claimInvite: jest.fn(async () => true),
				releaseInvite: jest.fn(async () => undefined),
				updateInviteStatus: jest.fn(async () => undefined),
				createUser: jest.fn(async () => ({ id: 'user-new' }))
			};
			const service: InviteService = Object.create(InviteService.prototype);
			Object.assign(service, deps);
			const accept = () =>
				service.handleInvitationResponse(
					'invite-1',
					InviteActionEnum.ACCEPTED,
					'http://localhost:3030',
					'en' as never
				);
			return { accept, qb, ...deps };
		}

		const existingAccount = { id: 'user-tomasz-other', roleId: EMPLOYEE_ROLE.id };

		it('reads isTeamManager with the invitation', async () => {
			const deps = build(true, existingAccount);

			await deps.accept();

			const [findOptions] = deps.qb.setFindOptions.mock.calls[0] as unknown as [{ select: object }];
			expect(findOptions.select).toMatchObject({ isTeamManager: true });
		});

		it("makes that workspace's existing account a manager of the team", async () => {
			const deps = build(true, existingAccount);

			await deps.accept();

			expect(deps.typeOrmOrganizationTeamEmployeeRepository.save).toHaveBeenCalledWith(
				expect.objectContaining({
					employeeId: 'employee-tomasz',
					organizationTeamId: PLATFORM.id,
					roleId: MANAGER_ROLE.id,
					isManager: true
				})
			);
			expect(deps.roleService.typeOrmRoleRepository.findOne).toHaveBeenCalledWith({
				where: { tenantId: OTHER_TENANT, name: RolesEnum.MANAGER }
			});
		});

		it("adds that workspace's existing account as a member for an invitation that does not ask for it", async () => {
			const deps = build(false, existingAccount);

			await deps.accept();

			const [saved] = deps.typeOrmOrganizationTeamEmployeeRepository.save.mock.calls[0] as unknown as [object];
			expect(saved).toMatchObject({ roleId: EMPLOYEE_ROLE.id });
			expect(saved).not.toHaveProperty('isManager');
			expect(deps.roleService.typeOrmRoleRepository.findOne).not.toHaveBeenCalled();
		});

		it('creates the account there with the manager columns for its team', async () => {
			const deps = build(true, null);

			await deps.accept();

			expect(deps.createUser).toHaveBeenCalledWith(expect.anything(), PLATFORM.id, 'en', {
				roleId: MANAGER_ROLE.id,
				isManager: true
			});
		});

		it('creates the account there with no manager column for an invitation that does not ask for it', async () => {
			const deps = build(false, null);

			await deps.accept();

			expect(deps.createUser).toHaveBeenCalledWith(expect.anything(), PLATFORM.id, 'en', {});
		});
	});

	describe('createUser', () => {
		function build() {
			jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(null);
			const deps = {
				typeOrmUserRepository: {
					create: jest.fn((row: object) => ({ ...row })),
					save: jest.fn(async (row: object) => ({ id: 'user-new', ...row })),
					update: jest.fn(async () => undefined),
					findOne: jest.fn(async () => ({ id: 'user-new', tenantId: OTHER_TENANT, roleId: EMPLOYEE_ROLE.id }))
				},
				userOrganizationService: { addUserToOrganization: jest.fn(async () => undefined) },
				typeOrmEmployeeRepository: { save: jest.fn(async () => ({ id: 'employee-new' })) },
				typeOrmOrganizationTeamEmployeeRepository: { save: jest.fn(async (row: unknown) => row) },
				emailService: { welcomeUser: jest.fn() },
				logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() }
			};
			const service: InviteService = Object.create(InviteService.prototype);
			Object.assign(service, deps);
			const input = {
				user: { email: 'tomasz.nowak@example.com', tenant: { id: OTHER_TENANT }, role: EMPLOYEE_ROLE },
				organizationId: ORGANIZATION,
				inviteId: 'invite-1'
			};
			return { service, input, ...deps };
		}

		it('makes the membership of the team a manager one with the manager columns', async () => {
			const { service, input, typeOrmOrganizationTeamEmployeeRepository } = build();

			await service.createUser(input as never, PLATFORM.id, 'en' as never, {
				roleId: MANAGER_ROLE.id,
				isManager: true
			});

			expect(typeOrmOrganizationTeamEmployeeRepository.save).toHaveBeenCalledWith(
				expect.objectContaining({ organizationTeamId: PLATFORM.id, roleId: MANAGER_ROLE.id, isManager: true })
			);
		});

		it("gives the membership the account's role, as before, without them", async () => {
			const { service, input, typeOrmOrganizationTeamEmployeeRepository } = build();

			await service.createUser(input as never, PLATFORM.id, 'en' as never);

			const [saved] = typeOrmOrganizationTeamEmployeeRepository.save.mock.calls[0] as unknown as [object];
			expect(saved).toMatchObject({ organizationTeamId: PLATFORM.id, roleId: EMPLOYEE_ROLE.id });
			expect(saved).not.toHaveProperty('isManager');
		});
	});
});
