import {
	CredentialKind,
	IAuthorizationStateContribution,
	IAuthorizationStateContributor,
	PermissionsEnum,
	RolesEnum
} from '@gauzy/contracts';
import { environment as env } from '@gauzy/config';
import { sign } from 'jsonwebtoken';

// Only DI metadata and the ORM switch are needed; the real modules drag in the whole core entity
// graph, which cannot be required in isolation (pre-existing circular import).
jest.mock('../../role/role.entity', () => ({ Role: class Role {} }));
jest.mock('../../role/repository/type-orm-role.repository', () => ({
	TypeOrmRoleRepository: class TypeOrmRoleRepository {}
}));
jest.mock('../../role/repository/mikro-orm-role.repository', () => ({
	MikroOrmRoleRepository: class MikroOrmRoleRepository {}
}));
jest.mock('../../organization/repository/type-orm-organization.repository', () => ({
	TypeOrmOrganizationRepository: class TypeOrmOrganizationRepository {}
}));
jest.mock('../../organization/repository/mikro-orm-organization.repository', () => ({
	MikroOrmOrganizationRepository: class MikroOrmOrganizationRepository {}
}));
jest.mock('../../user/repository/type-orm-user.repository', () => ({
	TypeOrmUserRepository: class TypeOrmUserRepository {}
}));
jest.mock('../../core/utils', () => ({
	getORMType: () => 'typeorm',
	MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' }
}));

import { USER_API_TOKEN_CLAIM } from '../../auth/user-api-token/user-api-token-session';
import { RequestContext } from '../../core/context';
import { RoleAuthorizationService } from '../../role/role-authorization.service';
import { RegisterAuthorizationGuard } from './register-authorization.guard';

const { SUPER_ADMIN_EDIT, ORG_USERS_EDIT } = PermissionsEnum;

/**
 * `POST /auth/register` is @Public(), so JwtStrategy does not run for it and this guard pins the caller itself. The
 * handler then asks `RequestContext.hasPermission(SUPER_ADMIN_EDIT)` before it creates a SUPER_ADMIN, so what a
 * contributor made of the caller's permissions has to be on the request here as well.
 */
describe('RegisterAuthorizationGuard and a contributed authorization state', () => {
	const caller = {
		id: 'caller-1',
		email: 'admin@example.com',
		tenantId: 'tenant-1',
		roleId: 'role-sa',
		isActive: true,
		isArchived: false
	};
	const role = {
		id: 'role-sa',
		name: RolesEnum.SUPER_ADMIN,
		tenantId: 'tenant-1',
		rolePermissions: [SUPER_ADMIN_EDIT, ORG_USERS_EDIT].map((permission) => ({
			permission,
			enabled: true,
			isActive: true,
			isArchived: false
		}))
	};

	/** Runs the guard over a registration that assigns a role, with the real `RoleAuthorizationService`. */
	async function register(contributors: IAuthorizationStateContributor[], claims: Record<string, unknown> = {}) {
		const roles = {
			findOne: async () => role,
			findOneByOrFail: async () => ({ id: 'role-1', tenantId: 'tenant-1' })
		};
		const cache = { get: async () => undefined, set: async () => undefined };
		const service = new RoleAuthorizationService(roles as any, roles as any, cache as any, contributors);
		const users = { findOne: async () => caller };
		const guard = new RegisterAuthorizationGuard(roles as any, roles as any, {} as any, {} as any, service, {
			get: () => users
		} as any);

		const token = sign({ id: caller.id, tenantId: caller.tenantId, ...claims }, env.JWT_SECRET);
		const request = {
			body: { user: { email: 'new@example.com', roleId: 'role-1' } },
			headers: { authorization: `Bearer ${token}` }
		};
		const store = new Map<string, unknown>();
		RequestContext.setClsService({
			get: (key: string) => store.get(key),
			set: (key: string, value: unknown) => store.set(key, value)
		} as any);
		store.set(RequestContext.name, new RequestContext({ req: request as any }));

		return guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) } as any);
	}

	const answering = (contribution: IAuthorizationStateContribution) => ({
		contribute: jest.fn(async () => contribution)
	});

	afterEach(() => RequestContext.setClsService(undefined as any));

	it('pins what the role grants when no contributor is bound', async () => {
		await expect(register([])).resolves.toBe(true);

		expect(RequestContext.currentPermissions()).toEqual([SUPER_ADMIN_EDIT, ORG_USERS_EDIT]);
		expect(RequestContext.currentUser()).toEqual({
			id: 'caller-1',
			tenantId: 'tenant-1',
			roleId: 'role-sa',
			role: { id: 'role-sa', name: RolesEnum.SUPER_ADMIN, tenantId: 'tenant-1' },
			permissions: [SUPER_ADMIN_EDIT, ORG_USERS_EDIT]
		});
	});

	it('holds a super admin to a ceiling, so that the handler does not let them create another one', async () => {
		await expect(register([answering({ restrictTo: [ORG_USERS_EDIT] })])).resolves.toBe(true);

		expect(RequestContext.hasPermission(SUPER_ADMIN_EDIT)).toBe(false);
		expect(RequestContext.hasPermission(ORG_USERS_EDIT)).toBe(true);
	});

	it('asks the contributors about the caller as loaded, and names the credential of the token', async () => {
		const contributor = answering({});

		await register([contributor], { [USER_API_TOKEN_CLAIM]: 'token-1' });

		expect(contributor.contribute).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'caller-1', email: 'admin@example.com' }),
			expect.objectContaining({ roleId: 'role-sa' }),
			{ tenantId: 'tenant-1', credential: { kind: CredentialKind.USER_API_TOKEN, id: 'token-1' } }
		);
		expect(RequestContext.currentUser()).not.toHaveProperty('email');
	});

	it('refuses the registration when a contributor fails', async () => {
		const failing = { contribute: async () => Promise.reject(new Error('The grants could not be read.')) };

		await expect(register([failing])).rejects.toThrow('The grants could not be read.');
		expect(RequestContext.currentUser()).toBeNull();
	});
});
