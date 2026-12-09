/**
 * This import must stay FIRST, before any import that pulls a core service or handler: the
 * entity graph has to finish initializing before anything applies the custom validators.
 * See invite-accept.security.spec.ts.
 */
import '../core/entities/internal';
import { DataSource, EntitySchema as TypeOrmEntitySchema } from 'typeorm';
import { EntityCaseNamingStrategy, EntitySchema as MikroOrmEntitySchema, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import { IInvite, InviteStatusEnum, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS, TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { CrudService } from '../core/crud/crud.service';
import { BaseEntity } from '../core/entities/base.entity';
import { MikroOrmBaseEntityRepository } from '../core/repository/mikro-orm-base-entity.repository';
import { MultiORMEnum } from '../core/utils';
import { InviteService } from './invite.service';

/**
 * The users page shows who invited a user from their accepted invitations. It must never show an invitation the
 * invitation list (`GET /invite`) hides from the caller: none of another tenant, which the tenant-aware read the
 * service makes leaves out, none without ORG_INVITE_VIEW, and for a caller without
 * ALL_ORG_VIEW, ALL_ORG_EDIT or CHANGE_SELECTED_EMPLOYEE, only the invitations of the teams they manage and of no team.
 * On MikroORM `userId` and `invitedByUserId` are `persist: false` mirrors of their relations, as the platform maps
 * them, and must still be answered.
 */

const TENANT = 'tenant-1';
const OTHER_TENANT = 'tenant-2';
const ORGANIZATION = 'organization-1';
const CALLER = 'caller-user';
const EMPLOYEE = 'caller-employee';
const MARIE = 'user-marie';
const ZOE = 'user-zoe';
const LEO = 'user-leo';
const ANA = 'user-ana';
const MANAGED_TEAM = 'team-managed';
const OTHER_TEAM = 'team-other';
const INVITE_PERMISSIONS = [PermissionsEnum.ORG_INVITE_VIEW, PermissionsEnum.ORG_INVITE_EDIT];

interface ISpecTeam {
	id: string;
	name: string;
	createdByUserId?: string;
	deletedAt?: Date;
	members?: unknown;
}

interface ISpecMember {
	id: string;
	organizationTeamId?: string;
	employeeId: string;
	isManager?: boolean;
	roleId?: string;
	organizationTeam?: unknown;
	role?: unknown;
}

interface ISpecInvite {
	id: string;
	email: string;
	tenantId: string;
	status: string;
	userId?: string;
	invitedByUserId?: string;
	createdAt: string;
	tenant?: unknown;
	user?: unknown;
	invitedByUser?: unknown;
	teams?: unknown;
}

class SpecUser {
	id!: string;
}

class SpecRole {
	id!: string;
	name!: string;
}

class SpecTeam implements ISpecTeam {
	id!: string;
	name!: string;
	createdByUserId?: string;
	deletedAt?: Date;
	members?: unknown;
}

class SpecMember implements ISpecMember {
	id!: string;
	employeeId!: string;
	isManager?: boolean;
	organizationTeam?: unknown;
	role?: unknown;
}

class SpecInvite implements ISpecInvite {
	id!: string;
	email!: string;
	tenantId!: string;
	status!: string;
	userId?: string;
	invitedByUserId?: string;
	createdAt!: string;
	user?: unknown;
	invitedByUser?: unknown;
	teams?: unknown;
}

/** A store read through the CRUD base, as the service and its team service read theirs. */
class SpecStore extends CrudService<BaseEntity> {}

/** The invitations read through the tenant-aware base, which scopes every read of the service to the caller's tenant. */
class SpecScopedStore extends TenantAwareCrudService<never> {}

/** The tenant-aware read itself, kept before a spec replaces it on the prototype. */
const tenantAwareFind = TenantAwareCrudService.prototype.find;

const TYPEORM_TENANT = new TypeOrmEntitySchema<{ id: string; deletedAt?: Date }>({
	name: 'AcceptedTenant',
	tableName: 'tenant',
	columns: {
		id: { primary: true, type: 'varchar' },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
	}
});

const TYPEORM_ROLE = new TypeOrmEntitySchema<SpecRole>({
	name: 'AcceptedRole',
	tableName: 'role',
	columns: { id: { primary: true, type: 'varchar' }, name: { type: 'varchar' } }
});

const TYPEORM_TEAM = new TypeOrmEntitySchema<ISpecTeam>({
	name: 'AcceptedTeam',
	tableName: 'organization_team',
	columns: {
		id: { primary: true, type: 'varchar' },
		name: { type: 'varchar' },
		createdByUserId: { type: 'varchar', nullable: true },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
	},
	relations: { members: { type: 'one-to-many', target: 'AcceptedMember', inverseSide: 'organizationTeam' } }
});

const TYPEORM_MEMBER = new TypeOrmEntitySchema<ISpecMember>({
	name: 'AcceptedMember',
	tableName: 'organization_team_employee',
	columns: {
		id: { primary: true, type: 'varchar' },
		organizationTeamId: { type: 'varchar' },
		employeeId: { type: 'varchar' },
		isManager: { type: 'boolean', nullable: true },
		roleId: { type: 'varchar', nullable: true }
	},
	relations: {
		organizationTeam: { type: 'many-to-one', target: 'AcceptedTeam', joinColumn: { name: 'organizationTeamId' } },
		role: { type: 'many-to-one', target: 'AcceptedRole', joinColumn: { name: 'roleId' } }
	}
});

const TYPEORM_INVITE = new TypeOrmEntitySchema<ISpecInvite>({
	name: 'AcceptedInvite',
	tableName: 'invite',
	columns: {
		id: { primary: true, type: 'varchar' },
		email: { type: 'varchar' },
		tenantId: { type: 'varchar' },
		status: { type: 'varchar' },
		userId: { type: 'varchar', nullable: true },
		invitedByUserId: { type: 'varchar', nullable: true },
		createdAt: { type: 'varchar' }
	},
	relations: {
		tenant: { type: 'many-to-one', target: 'AcceptedTenant', joinColumn: { name: 'tenantId' } },
		teams: {
			type: 'many-to-many',
			target: 'AcceptedTeam',
			joinTable: {
				name: 'invite_organization_team',
				joinColumn: { name: 'inviteId', referencedColumnName: 'id' },
				inverseJoinColumn: { name: 'organizationTeamId', referencedColumnName: 'id' }
			}
		}
	}
});

const MIKRO_ORM_USER = new MikroOrmEntitySchema<SpecUser>({
	class: SpecUser,
	tableName: 'user',
	properties: { id: { type: 'string', primary: true } }
});

const MIKRO_ORM_ROLE = new MikroOrmEntitySchema<SpecRole>({
	class: SpecRole,
	tableName: 'role',
	properties: { id: { type: 'string', primary: true }, name: { type: 'string' } }
});

const MIKRO_ORM_TEAM = new MikroOrmEntitySchema<SpecTeam>({
	class: SpecTeam,
	tableName: 'organization_team',
	filters: { [SOFT_DELETABLE_FILTER]: { name: SOFT_DELETABLE_FILTER, cond: { deletedAt: null }, default: true } },
	properties: {
		id: { type: 'string', primary: true },
		name: { type: 'string' },
		createdByUserId: { type: 'string', nullable: true },
		deletedAt: { type: 'Date', nullable: true },
		members: { kind: '1:m', entity: () => SpecMember, mappedBy: 'organizationTeam' } as never
	}
});

const MIKRO_ORM_MEMBER = new MikroOrmEntitySchema<SpecMember>({
	class: SpecMember,
	tableName: 'organization_team_employee',
	properties: {
		id: { type: 'string', primary: true },
		employeeId: { type: 'string' },
		isManager: { type: 'boolean', nullable: true },
		organizationTeam: { kind: 'm:1', entity: () => SpecTeam, fieldName: 'organizationTeamId' } as never,
		role: { kind: 'm:1', entity: () => SpecRole, fieldName: 'roleId', nullable: true } as never
	}
});

/** The invitation as the platform maps it on MikroORM: each relation owns its column, the `xId` beside it mirrors it. */
const MIKRO_ORM_INVITE = new MikroOrmEntitySchema<SpecInvite>({
	class: SpecInvite,
	tableName: 'invite',
	properties: {
		id: { type: 'string', primary: true },
		email: { type: 'string' },
		tenantId: { type: 'string' },
		status: { type: 'string' },
		createdAt: { type: 'string' },
		user: { kind: 'm:1', entity: () => SpecUser, joinColumn: 'userId', nullable: true } as never,
		userId: { type: 'string', persist: false, nullable: true },
		invitedByUser: { kind: 'm:1', entity: () => SpecUser, joinColumn: 'invitedByUserId', nullable: true } as never,
		invitedByUserId: { type: 'string', persist: false, nullable: true },
		teams: {
			kind: 'm:n',
			entity: () => SpecTeam,
			owner: true,
			pivotTable: 'invite_organization_team',
			joinColumn: 'inviteId',
			inverseJoinColumn: 'organizationTeamId'
		} as never
	}
});

/**
 * The invitations stored: Zoe's of the caller's team and a later one of no team, Leo's of another team, and one Zoe
 * accepted in another tenant, which no read of the caller's tenant answers.
 */
const INVITES = [
	{
		id: 'invite-zoe-managed',
		userId: ZOE,
		status: InviteStatusEnum.ACCEPTED,
		at: '2026-10-01',
		teams: [MANAGED_TEAM]
	},
	{ id: 'invite-leo-other', userId: LEO, status: InviteStatusEnum.ACCEPTED, at: '2026-10-02', teams: [OTHER_TEAM] },
	{ id: 'invite-ana-none', userId: ANA, status: InviteStatusEnum.ACCEPTED, at: '2026-10-03', teams: [] },
	{ id: 'invite-ana-rejected', userId: ANA, status: InviteStatusEnum.REJECTED, at: '2026-10-04', teams: [] },
	{ id: 'invite-zoe-later', userId: ZOE, status: InviteStatusEnum.ACCEPTED, at: '2026-10-05', teams: [] },
	{
		id: 'invite-zoe-other-tenant',
		userId: ZOE,
		status: InviteStatusEnum.ACCEPTED,
		at: '2026-10-06',
		teams: [],
		tenantId: OTHER_TENANT
	}
];

async function seed(
	execute: (sql: string, params: unknown[]) => Promise<unknown>,
	withUsers: boolean,
	withTenants: boolean
) {
	if (withTenants) {
		for (const id of [TENANT, OTHER_TENANT]) {
			await execute('INSERT INTO tenant (id) VALUES (?)', [id]);
		}
	}
	if (withUsers) {
		for (const id of [MARIE, ZOE, LEO, ANA]) {
			await execute('INSERT INTO "user" (id) VALUES (?)', [id]);
		}
	}
	await execute('INSERT INTO role (id, name) VALUES (?, ?)', ['role-employee', RolesEnum.EMPLOYEE]);
	for (const team of [MANAGED_TEAM, OTHER_TEAM]) {
		await execute('INSERT INTO organization_team (id, name) VALUES (?, ?)', [team, team]);
	}
	const member =
		'INSERT INTO organization_team_employee (id, organizationTeamId, employeeId, isManager) VALUES (?, ?, ?, ?)';
	await execute(member, ['member-manager', MANAGED_TEAM, EMPLOYEE, 1]);
	for (const row of INVITES) {
		const columns = 'id, email, tenantId, status, userId, invitedByUserId, createdAt';
		const tenantId = row.tenantId ?? TENANT;
		const values = [row.id, `${row.id}@example.com`, tenantId, row.status, row.userId, MARIE, row.at];
		await execute(`INSERT INTO invite (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?)`, values);
		for (const teamId of row.teams) {
			await execute('INSERT INTO invite_organization_team (inviteId, organizationTeamId) VALUES (?, ?)', [
				row.id,
				teamId
			]);
		}
	}
}

function signIn(permissions: PermissionsEnum[]) {
	const user = { id: CALLER, tenantId: TENANT, lastOrganizationId: ORGANIZATION, employeeId: EMPLOYEE, permissions };
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as never);
}

describe.each([MultiORMEnum.TypeORM, MultiORMEnum.MikroORM])(
	'InviteService.findAcceptedInvitationsInReach as %s reads it',
	(orm) => {
		let invites: SpecScopedStore;
		let teams: SpecStore;
		let inviteRepository: unknown;
		let close: () => Promise<void>;

		async function openTypeOrmStore() {
			const dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities: [TYPEORM_TENANT, TYPEORM_ROLE, TYPEORM_TEAM, TYPEORM_MEMBER, TYPEORM_INVITE],
				synchronize: true,
				logging: false,
				invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
			});
			await dataSource.initialize();
			await seed((sql, params) => dataSource.query(sql, params), false, true);
			inviteRepository = dataSource.getRepository(TYPEORM_INVITE);
			invites = new SpecScopedStore(inviteRepository as never, {} as never);
			teams = new SpecStore(dataSource.getRepository(TYPEORM_TEAM), {} as never);
			close = () => dataSource.destroy();
		}

		async function openMikroOrmStore() {
			const mikroOrm = await MikroORM.init<BetterSqliteDriver>({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities: [MIKRO_ORM_USER, MIKRO_ORM_ROLE, MIKRO_ORM_TEAM, MIKRO_ORM_MEMBER, MIKRO_ORM_INVITE],
				autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
				namingStrategy: EntityCaseNamingStrategy,
				allowGlobalContext: true
			});
			await mikroOrm.schema.createSchema();
			const connection = mikroOrm.em.getConnection();
			await seed((sql, params) => connection.execute(sql, params as never[]), true, false);
			const inviteStore = new MikroOrmBaseEntityRepository(mikroOrm.em.fork() as never, SpecInvite);
			const teamStore = new MikroOrmBaseEntityRepository(mikroOrm.em.fork() as never, SpecTeam);
			invites = new SpecScopedStore({} as never, inviteStore as never);
			teams = new SpecStore({} as never, teamStore as never);
			close = () => mikroOrm.close(true);
		}

		beforeAll(async () => {
			if (orm === MultiORMEnum.TypeORM) {
				await openTypeOrmStore();
				return;
			}
			await openMikroOrmStore();
		});

		afterAll(async () => {
			await close?.();
		});

		beforeEach(() => {
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(orm);
			// The service's own read, as the tenant-aware base runs it, over the invitation table of this spec.
			jest.spyOn(TenantAwareCrudService.prototype, 'find').mockImplementation((options) =>
				tenantAwareFind.call(invites, options)
			);
		});

		afterEach(() => jest.restoreAllMocks());

		function service(): InviteService {
			const built: InviteService = Object.create(InviteService.prototype);
			Object.assign(built, { organizationTeamService: teams, typeOrmRepository: inviteRepository });
			return built;
		}

		function idsOf(rows: IInvite[]): string[] {
			return rows.map((row) => row.id);
		}

		it('answers a caller confined to their teams the accepted invitations of those teams and of no team only', async () => {
			signIn(INVITE_PERMISSIONS);

			const rows = await service().findAcceptedInvitationsInReach([ZOE, LEO, ANA]);

			expect(idsOf(rows)).toEqual(['invite-zoe-managed', 'invite-ana-none', 'invite-zoe-later']);
		});

		it('answers who accepted and who invited, which MikroORM holds in relation mirrors', async () => {
			signIn(INVITE_PERMISSIONS);

			const [first] = await service().findAcceptedInvitationsInReach([ZOE]);

			expect(first.userId).toBe(ZOE);
			expect(first.invitedByUserId).toBe(MARIE);
		});

		it('answers every accepted invitation to a caller reaching every team', async () => {
			signIn([...INVITE_PERMISSIONS, PermissionsEnum.ALL_ORG_VIEW]);

			const rows = await service().findAcceptedInvitationsInReach([ZOE, LEO, ANA]);

			const expected = ['invite-zoe-managed', 'invite-leo-other', 'invite-ana-none', 'invite-zoe-later'];
			expect(idsOf(rows)).toEqual(expected);
		});

		it('answers nothing, and reads nothing, to a caller the invitation list refuses', async () => {
			signIn([PermissionsEnum.ORG_USERS_VIEW, PermissionsEnum.ALL_ORG_VIEW]);
			const find = jest.spyOn(TenantAwareCrudService.prototype, 'find');

			const rows = await service().findAcceptedInvitationsInReach([ZOE, LEO, ANA]);

			expect(rows).toEqual([]);
			expect(find).not.toHaveBeenCalled();
		});
	}
);
