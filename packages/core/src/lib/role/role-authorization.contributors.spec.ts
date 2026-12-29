import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
	CredentialKind,
	IAuthorizationStateContribution,
	IAuthorizationStateContributor,
	PermissionsEnum,
	RolesEnum,
	UserTypeEnum
} from '@gauzy/contracts';

// Only DI metadata is needed; the real modules drag in the whole core entity graph, which cannot be
// required in isolation (pre-existing circular import).
jest.mock('./role.entity', () => ({ Role: class Role {} }));
jest.mock('./repository/type-orm-role.repository', () => ({
	TypeOrmRoleRepository: class TypeOrmRoleRepository {}
}));
jest.mock('./repository/mikro-orm-role.repository', () => ({
	MikroOrmRoleRepository: class MikroOrmRoleRepository {}
}));
jest.mock('../core/utils', () => ({
	getORMType: () => 'typeorm',
	MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
	parseTypeORMFindToMikroOrm: (options: any) => ({ where: options.where, mikroOptions: {} })
}));

import {
	AUTHORIZATION_STATE_CONTRIBUTORS,
	AuthorizationStateContributors,
	provideAuthorizationStateContributors,
	USER_TYPE_FLAG
} from './authorization-state-contributor';
import { MikroOrmRoleRepository } from './repository/mikro-orm-role.repository';
import { TypeOrmRoleRepository } from './repository/type-orm-role.repository';
import { RoleAuthorizationService } from './role-authorization.service';

const ROLE_PERMISSIONS = [PermissionsEnum.ORG_TEAM_VIEW, PermissionsEnum.PROFILE_EDIT];
const ROLE_STATE_KEY = 'authz_role_state_role-1';

const ROLE = {
	id: 'role-1',
	name: RolesEnum.EMPLOYEE,
	tenantId: 'tenant-1',
	rolePermissions: ROLE_PERMISSIONS.map((permission) => ({
		permission,
		enabled: true,
		isActive: true,
		isArchived: false
	}))
};

/** A contributor that answers the same thing for every user. */
const answering = (contribution: IAuthorizationStateContribution): IAuthorizationStateContributor => ({
	contribute: async () => contribution
});

function build(contributors?: AuthorizationStateContributors, role: unknown = ROLE) {
	const cache = new Map<string, any>();
	const cacheManager = {
		get: async (key: string) => cache.get(key),
		set: async (key: string, value: unknown) => {
			cache.set(key, value);
		}
	};
	const repository = { findOne: jest.fn(async () => role) };
	const service = new RoleAuthorizationService(
		repository as any,
		repository as any,
		cacheManager as any,
		contributors
	);

	return { service, cache, repository };
}

const userOf = (id = 'user-1', overrides: Record<string, unknown> = {}): any => ({
	id,
	tenantId: 'tenant-1',
	roleId: 'role-1',
	...overrides
});

describe('RoleAuthorizationService with authorization state contributors', () => {
	describe('with nothing bound', () => {
		it.each([
			['no binding', undefined],
			['an empty list', []]
		])('pins exactly what the role grants (%s)', async (_label, bound) => {
			const { service } = build(bound);

			const user = await service.attachAuthorizationState(userOf());

			expect(service.hasContributors).toBe(false);
			expect(user).toEqual({
				...userOf(),
				role: { id: 'role-1', name: RolesEnum.EMPLOYEE, tenantId: 'tenant-1' },
				permissions: ROLE_PERMISSIONS
			});
		});
	});

	describe('what a contribution does', () => {
		it('adds a permission the role does not grant', async () => {
			const { service } = build(
				answering({ add: [PermissionsEnum.INVOICES_VIEW, PermissionsEnum.PROFILE_EDIT] })
			);

			const user = await service.attachAuthorizationState(userOf());

			expect(user.permissions).toEqual([...ROLE_PERMISSIONS, PermissionsEnum.INVOICES_VIEW]);
			// The one the role grants as well is named too: a check that asks the role's rows finds them changed before
			// the state cached for the role is.
			expect(user.permissionContribution).toEqual({
				added: [PermissionsEnum.PROFILE_EDIT, PermissionsEnum.INVOICES_VIEW],
				ceiling: null
			});
		});

		it('narrows the permissions, and grants nothing by naming a permission in the ceiling', async () => {
			const { service } = build(
				answering({ restrictTo: [PermissionsEnum.PROFILE_EDIT, PermissionsEnum.INVOICES_VIEW] })
			);

			const user = await service.attachAuthorizationState(userOf());

			expect(user.permissions).toEqual([PermissionsEnum.PROFILE_EDIT]);
		});

		it('leaves nothing under an empty ceiling', async () => {
			const { service } = build(answering({ restrictTo: [] }));

			expect((await service.attachAuthorizationState(userOf())).permissions).toEqual([]);
		});

		it('holds what one contributor adds to the ceiling of another, whichever is asked first', async () => {
			const bundle = answering({ add: [PermissionsEnum.INVOICES_VIEW, PermissionsEnum.INVOICES_EDIT] });
			const scope = answering({ restrictTo: [PermissionsEnum.INVOICES_VIEW, PermissionsEnum.PROFILE_EDIT] });
			const type = answering({ restrictTo: [PermissionsEnum.INVOICES_VIEW, PermissionsEnum.INVOICES_EDIT] });

			for (const order of [
				[bundle, scope, type],
				[type, scope, bundle]
			]) {
				const user = await build(order).service.attachAuthorizationState(userOf());

				expect(user.permissions).toEqual([PermissionsEnum.INVOICES_VIEW]);
				expect(user.permissionContribution).toEqual({
					added: [PermissionsEnum.INVOICES_VIEW],
					ceiling: [PermissionsEnum.INVOICES_VIEW]
				});
			}
		});

		it('pins the flags, and nothing about the permissions when none changed', async () => {
			const { service } = build([
				answering({ flags: { [USER_TYPE_FLAG]: UserTypeEnum.PORTAL, readOnly: false } }),
				answering({ flags: { readOnly: true } })
			]);

			const user = await service.attachAuthorizationState(userOf());

			expect(user.authorizationFlags).toEqual({ [USER_TYPE_FLAG]: UserTypeEnum.PORTAL, readOnly: true });
			expect(user.permissions).toEqual(ROLE_PERMISSIONS);
			expect(user).not.toHaveProperty('permissionContribution');
		});
	});

	describe('what a contributor is asked', () => {
		it('receives the role state, the tenant and the credential of the request', async () => {
			const first = { contribute: jest.fn(async () => ({ add: [PermissionsEnum.INVOICES_VIEW] })) };
			const second = { contribute: jest.fn(async () => ({})) };
			const { service } = build([first, second]);
			const credential = { kind: CredentialKind.USER_API_TOKEN, id: 'token-1' };
			const user = userOf();

			await service.attachAuthorizationState(user, credential);

			// The second one sees the role's own state, not what the first one made of it.
			expect(second.contribute).toHaveBeenCalledWith(
				user,
				{ roleId: 'role-1', permissions: ROLE_PERMISSIONS },
				{ tenantId: 'tenant-1', credential }
			);
		});

		it('is not asked about a user whose role does not resolve, who keeps nothing', async () => {
			const contributor = { contribute: jest.fn(async () => ({ add: [PermissionsEnum.INVOICES_VIEW] })) };
			const { service } = build(contributor, null);

			const user = await service.attachAuthorizationState(userOf());

			expect(contributor.contribute).not.toHaveBeenCalled();
			expect(user.permissions).toEqual([]);
			expect(user).not.toHaveProperty('role');
		});

		it('leaves the user with no permission when it fails, because it may be the one that narrows', async () => {
			const { service } = build([
				answering({ add: [PermissionsEnum.INVOICES_VIEW] }),
				{ contribute: async () => Promise.reject(new Error('The grants could not be read.')) }
			]);
			const user = userOf();

			await expect(service.attachAuthorizationState(user)).rejects.toThrow('The grants could not be read.');

			expect(user.permissions).toEqual([]);
		});
	});

	describe('what is kept', () => {
		/** Adds one permission to one user and narrows another; both hold the same role. */
		const perUser: IAuthorizationStateContributor = {
			contribute: async (user) =>
				user.id === 'user-1'
					? { add: [PermissionsEnum.INVOICES_VIEW] }
					: { restrictTo: [PermissionsEnum.PROFILE_EDIT] }
		};

		it('never shares a contribution between two users of one role', async () => {
			const { service, cache, repository } = build(perUser);

			const first = await service.attachAuthorizationState(userOf('user-1'));
			const second = await service.attachAuthorizationState(userOf('user-2'));
			const again = await service.attachAuthorizationState(userOf('user-1'));

			expect(first.permissions).toEqual([...ROLE_PERMISSIONS, PermissionsEnum.INVOICES_VIEW]);
			expect(second.permissions).toEqual([PermissionsEnum.PROFILE_EDIT]);
			expect(again.permissions).toEqual(first.permissions);
			// The role was read once, and its cached state holds the role's own permissions alone.
			expect(repository.findOne).toHaveBeenCalledTimes(1);
			expect([...cache.keys()]).toEqual([ROLE_STATE_KEY]);
			expect(cache.get(ROLE_STATE_KEY).permissions).toEqual(ROLE_PERMISSIONS);
		});

		it('applies a changed answer at the next request', async () => {
			let contribution: IAuthorizationStateContribution = {
				add: [PermissionsEnum.INVOICES_VIEW],
				flags: { elevated: true }
			};
			const { service } = build({ contribute: async () => contribution });
			const user = await service.attachAuthorizationState(userOf());
			expect(user.permissions).toContain(PermissionsEnum.INVOICES_VIEW);

			contribution = {};
			await service.attachAuthorizationState(user);

			expect(user.permissions).toEqual(ROLE_PERMISSIONS);
			expect(user).not.toHaveProperty('authorizationFlags');
			expect(user).not.toHaveProperty('permissionContribution');
		});

		it('does not let a contributor change the state the role cache keeps', async () => {
			const { service, cache } = build({
				contribute: async (user) => {
					(user as { permissions?: string[] }).permissions.push(PermissionsEnum.ALL_ORG_EDIT);
					return {};
				}
			});

			const user = await service.attachAuthorizationState(userOf());

			expect(cache.get(ROLE_STATE_KEY).permissions).toEqual(ROLE_PERMISSIONS);
			expect(user.permissions).toEqual(ROLE_PERMISSIONS);
		});
	});

	describe('the binding', () => {
		@Injectable()
		class Bundles implements IAuthorizationStateContributor {
			async contribute(): Promise<IAuthorizationStateContribution> {
				return { add: [PermissionsEnum.INVOICES_VIEW] };
			}
		}

		@Injectable()
		class Scopes implements IAuthorizationStateContributor {
			async contribute(): Promise<IAuthorizationStateContribution> {
				return { restrictTo: [PermissionsEnum.INVOICES_VIEW] };
			}
		}

		const core = [
			RoleAuthorizationService,
			{ provide: TypeOrmRoleRepository, useValue: { findOne: async () => ROLE } },
			{ provide: MikroOrmRoleRepository, useValue: {} },
			{ provide: CACHE_MANAGER, useValue: { get: async () => undefined, set: async () => undefined } }
		];

		it('joins the contributors of several packages', async () => {
			const module = await Test.createTestingModule({
				providers: [...core, Bundles, Scopes, provideAuthorizationStateContributors([Bundles, Scopes])]
			}).compile();

			const user = await module.get(RoleAuthorizationService).attachAuthorizationState(userOf());

			expect(user.permissions).toEqual([PermissionsEnum.INVOICES_VIEW]);
		});

		it('takes one contributor as well as a list', async () => {
			const module = await Test.createTestingModule({
				providers: [...core, { provide: AUTHORIZATION_STATE_CONTRIBUTORS, useClass: Bundles }]
			}).compile();

			const user = await module.get(RoleAuthorizationService).attachAuthorizationState(userOf());

			expect(user.permissions).toEqual([...ROLE_PERMISSIONS, PermissionsEnum.INVOICES_VIEW]);
		});

		it('is optional', async () => {
			const module = await Test.createTestingModule({ providers: core }).compile();

			expect(module.get(RoleAuthorizationService).hasContributors).toBe(false);
		});
	});
});
