/**
 * `@gauzy/core` for this plugin's specs, without its barrel, which boots the whole application graph: the platform's
 * own decorators, repository base and migration helpers, a base entity with the columns and the two relations of the
 * real one, and the core entities the plugin references, each with its table and id.
 *
 * A spec uses it as `jest.mock('@gauzy/core', () => jest.requireActual('./testing/performance-core-stand-in').entityCore())`.
 */

type AnyClass = new (...args: never[]) => object;

const CORE = '@gauzy/core/src/lib';

/** A core entity with nothing but its id, on its real table. */
function idEntity(name: string, table: string): AnyClass {
	const { MultiORMEntity } = jest.requireActual(`${CORE}/core/decorators/entity/entity.decorator`);
	const { PrimaryGeneratedColumn } = jest.requireActual('typeorm');
	const { PrimaryKey } = jest.requireActual('@mikro-orm/core');
	// A computed key names the class, which both ORMs register the entity under.
	const entity = { [name]: class {} }[name];
	PrimaryGeneratedColumn('uuid')(entity.prototype, 'id');
	PrimaryKey({ type: 'uuid' })(entity.prototype, 'id');
	MultiORMEntity(table)(entity);
	return entity as unknown as AnyClass;
}

/** The base entity's columns, mapped by the platform's own decorators and the ORMs' key and dates. */
function baseEntity(tenant: AnyClass, organization: AnyClass): AnyClass {
	const { MultiORMColumn, MultiORMManyToOne } = jest.requireActual(`${CORE}/core/decorators/entity`);
	const { CreateDateColumn, DeleteDateColumn, JoinColumn, PrimaryGeneratedColumn, RelationId, UpdateDateColumn } =
		jest.requireActual('typeorm');
	const { PrimaryKey, Property } = jest.requireActual('@mikro-orm/core');
	const { SoftDeletable } = jest.requireActual('mikro-orm-soft-delete');
	const { randomUUID } = jest.requireActual('node:crypto');
	const now = () => new Date();

	@SoftDeletable(() => TenantOrganizationBaseEntity, 'deletedAt', now)
	abstract class TenantOrganizationBaseEntity {
		@DeleteDateColumn()
		@Property({ type: 'datetime', nullable: true })
		deletedAt?: Date;

		@CreateDateColumn()
		@Property({ type: 'datetime', onCreate: now })
		createdAt?: Date;

		@UpdateDateColumn()
		@Property({ type: 'datetime', onCreate: now, onUpdate: now })
		updatedAt?: Date;

		@MultiORMColumn({ type: 'uuid', nullable: true })
		createdByUserId?: string;

		@MultiORMColumn({ type: 'uuid', nullable: true })
		updatedByUserId?: string;

		@MultiORMColumn({ type: 'uuid', nullable: true })
		deletedByUserId?: string;

		@PrimaryGeneratedColumn('uuid')
		@PrimaryKey({ type: 'uuid', onCreate: randomUUID })
		id?: string;

		@MultiORMColumn({ type: 'boolean', nullable: true, default: true })
		isActive?: boolean;

		@MultiORMColumn({ type: 'boolean', nullable: true, default: false })
		isArchived?: boolean;

		@MultiORMColumn({ type: 'datetime', nullable: true })
		archivedAt?: Date;

		@MultiORMManyToOne(() => tenant, { nullable: true, onDelete: 'CASCADE' })
		@JoinColumn()
		tenant?: object;

		@RelationId((it: TenantOrganizationBaseEntity) => it.tenant)
		@MultiORMColumn({ nullable: true, relationId: true })
		tenantId?: string;

		@MultiORMManyToOne(() => organization, { nullable: true, onDelete: 'CASCADE' })
		@JoinColumn()
		organization?: object;

		@RelationId((it: TenantOrganizationBaseEntity) => it.organization)
		@MultiORMColumn({ nullable: true, relationId: true })
		organizationId?: string;
	}
	return TenantOrganizationBaseEntity as unknown as AnyClass;
}

/** The skill, which belongs to an organization like the plugin's own records. */
function skillEntity(base: AnyClass): AnyClass {
	const { MultiORMEntity } = jest.requireActual(`${CORE}/core/decorators/entity/entity.decorator`);
	const skill = { Skill: class extends (base as unknown as new () => object) {} }.Skill;
	MultiORMEntity('skill')(skill);
	return skill as unknown as AnyClass;
}

/** What the entities, the repositories and the migrations use. */
export function entityCore(): Record<string, unknown> {
	const tenant = idEntity('Tenant', 'tenant');
	const organization = idEntity('Organization', 'organization');
	const base = baseEntity(tenant, organization);
	return {
		...jest.requireActual(`${CORE}/database/migration-helpers`),
		...jest.requireActual(`${CORE}/core/decorators/entity`),
		...jest.requireActual(`${CORE}/core/repository/mikro-orm-base-entity.repository`),
		...jest.requireActual(`${CORE}/concurrency/versioned-column.decorator`),
		...jest.requireActual(`${CORE}/shared/pipes/column-decimal-string-transformer.pipe`),
		TenantOrganizationBaseEntity: base,
		Tenant: tenant,
		Organization: organization,
		Skill: skillEntity(base),
		OrganizationPosition: idEntity('OrganizationPosition', 'organization_position'),
		EmployeeLevel: idEntity('EmployeeLevel', 'employee_level'),
		Goal: idEntity('Goal', 'goal'),
		KeyResult: idEntity('KeyResult', 'key_result'),
		GoalKPI: idEntity('GoalKPI', 'goal_kpi')
	};
}

/**
 * What the services, the controller and the module use as well: the platform's own CRUD base, request context, guards
 * and validation. The two modules are empty, and the check of an organization a request names, which reads the
 * memberships of the caller, lets everyone pass unless a spec says otherwise.
 */
export function serviceCore(): Record<string, unknown> {
	// The kernel's entity graph loads first, as the core specs do: entering it through a guard leaves the guard
	// undefined where the graph reaches the resolvers that apply it.
	jest.requireActual(`${CORE}/core/entities/internal`);
	class FeatureModule {}
	class RolePermissionModule {}

	return {
		...entityCore(),
		MultiORMEnum: jest.requireActual(`${CORE}/core/utils`).MultiORMEnum,
		RequestContext: jest.requireActual(`${CORE}/core/context`).RequestContext,
		CrudService: jest.requireActual(`${CORE}/core/crud/crud.service`).CrudService,
		TenantAwareCrudService: jest.requireActual(`${CORE}/core/crud/tenant-aware-crud.service`)
			.TenantAwareCrudService,
		TenantPermissionGuard: jest.requireActual(`${CORE}/shared/guards/tenant-permission.guard`)
			.TenantPermissionGuard,
		PermissionGuard: jest.requireActual(`${CORE}/shared/guards/permission.guard`).PermissionGuard,
		FeatureFlagGuard: jest.requireActual(`${CORE}/shared/guards/feature-flag.guard`).FeatureFlagGuard,
		Permissions: jest.requireActual(`${CORE}/shared/decorators/permissions.decorator`).Permissions,
		UseValidationPipe: jest.requireActual(`${CORE}/shared/pipes/use-validation.pipe`).UseValidationPipe,
		UUIDValidationPipe: jest.requireActual(`${CORE}/shared/pipes/uuid-validation.pipe`).UUIDValidationPipe,
		assertCurrentUserBelongsToOrganization: jest.fn(async () => undefined),
		FeatureService: jest.requireActual(`${CORE}/feature/feature.service`).FeatureService,
		RolePermissionService: jest.requireActual(`${CORE}/role-permission/role-permission.service`)
			.RolePermissionService,
		FeatureModule,
		RolePermissionModule
	};
}
