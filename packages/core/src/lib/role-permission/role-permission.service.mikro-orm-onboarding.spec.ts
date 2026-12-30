/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has to finish
 * initializing before the services (and the repositories they import) are evaluated.
 */
import '../core/entities/internal';
import { PrimaryGeneratedColumn, RelationId } from 'typeorm';
import { EntityCaseNamingStrategy, MikroORM, PrimaryKey } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../core/decorators/entity';
import { MikroOrmBaseEntityRepository } from '../core/repository/mikro-orm-base-entity.repository';
import { MultiORMEnum } from '../core/utils';
import { RolePermissionService } from './role-permission.service';

/**
 * A company opened under `DB_ORM=mikro-orm` gets the default permissions of its roles. The rows named their role by
 * `roleId` alone, a mirror MikroORM never writes, so the insert failed on the required column and the whole company
 * with it.
 */

const TENANT = '68000000-0000-4000-8000-00000000000a';
const ADMIN = '68000000-0000-4000-8000-000000000001';
const EMPLOYEE = '68000000-0000-4000-8000-000000000002';

/** Decorators choose their ORM while they are applied, from `DB_ORM`. */
function mappedForMikroOrm<R>(define: () => R): R {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = MultiORMEnum.MikroORM;
	try {
		return define();
	} finally {
		if (previous === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previous;
		}
	}
}

/** The three tables with the columns the step writes, mapped as the platform maps them. */
const { Tenant, Role, RolePermission } = mappedForMikroOrm(() => {
	@MultiORMEntity('onboarding_tenant')
	class OnboardingTenant {
		@PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
		@PrimaryGeneratedColumn('uuid')
		id?: string;
	}

	@MultiORMEntity('onboarding_role')
	class OnboardingRole {
		@PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
		@PrimaryGeneratedColumn('uuid')
		id?: string;
	}

	@MultiORMEntity('onboarding_role_permission')
	class OnboardingRolePermission {
		@PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
		@PrimaryGeneratedColumn('uuid')
		id?: string;

		@MultiORMColumn()
		permission: string;

		@MultiORMColumn({ nullable: true, default: false })
		enabled: boolean;

		@MultiORMManyToOne(() => OnboardingRole, { onDelete: 'CASCADE' })
		role: OnboardingRole;

		@RelationId((it: OnboardingRolePermission) => it.role)
		@MultiORMColumn({ relationId: true })
		roleId: string;

		@MultiORMManyToOne(() => OnboardingTenant, { nullable: true, onDelete: 'CASCADE' })
		tenant?: OnboardingTenant;

		@RelationId((it: OnboardingRolePermission) => it.tenant)
		@MultiORMColumn({ nullable: true, relationId: true })
		tenantId?: string;
	}

	return { Tenant: OnboardingTenant, Role: OnboardingRole, RolePermission: OnboardingRolePermission };
});

describe('RolePermissionService.updateRolesAndPermissions under MikroORM', () => {
	let orm: MikroORM<BetterSqliteDriver>;

	const execute = <R>(sql: string, values: unknown[] = []): Promise<R> =>
		orm.em.getConnection().execute(sql, values as any[]) as Promise<R>;

	beforeAll(async () => {
		orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: [Tenant, Role, RolePermission],
			namingStrategy: EntityCaseNamingStrategy,
			allowGlobalContext: true,
			discovery: { warnWhenNoEntities: false }
		});
		await execute('CREATE TABLE onboarding_tenant (id varchar PRIMARY KEY NOT NULL)');
		await execute('CREATE TABLE onboarding_role (id varchar PRIMARY KEY NOT NULL)');
		await execute(
			`CREATE TABLE onboarding_role_permission (
				id varchar PRIMARY KEY NOT NULL,
				permission varchar NOT NULL,
				enabled boolean NULL DEFAULT (0),
				roleId varchar NOT NULL REFERENCES onboarding_role (id) ON DELETE CASCADE,
				tenantId varchar NULL REFERENCES onboarding_tenant (id) ON DELETE CASCADE
			)`
		);
		await execute('INSERT INTO onboarding_tenant (id) VALUES (?)', [TENANT]);
		await execute('INSERT INTO onboarding_role (id) VALUES (?), (?)', [ADMIN, EMPLOYEE]);
	});

	afterAll(async () => {
		await orm?.close(true);
	});

	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
	});

	afterEach(() => jest.restoreAllMocks());

	it('stores every default permission with its role and its tenant', async () => {
		const service = Object.create(RolePermissionService.prototype);
		const roles = [
			{ id: ADMIN, name: RolesEnum.ADMIN },
			{ id: EMPLOYEE, name: RolesEnum.EMPLOYEE }
		];
		service._roleService = { findAll: jest.fn(async () => ({ items: roles })) };
		service.mikroOrmRepository = new MikroOrmBaseEntityRepository(orm.em.fork(), RolePermission);

		await service.updateRolesAndPermissions([{ id: TENANT, name: 'Alma company' }]);

		const stored = await execute<Array<{ roleId: string; tenantId: string; total: number; on: number }>>(
			`SELECT roleId, tenantId, count(*) AS total, sum(enabled) AS "on"
			 FROM onboarding_role_permission GROUP BY roleId, tenantId ORDER BY roleId`
		);
		const total = Object.values(PermissionsEnum).length;

		expect(stored.map(({ roleId, tenantId }) => [roleId, tenantId])).toEqual([
			[ADMIN, TENANT],
			[EMPLOYEE, TENANT]
		]);
		expect(stored.map((row) => Number(row.total))).toEqual([total, total]);
		expect(Number(stored[0].on)).toBeGreaterThan(Number(stored[1].on));
		expect(Number(stored[1].on)).toBeGreaterThan(0);
	});
});
