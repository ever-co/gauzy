/**
 * `@gauzy/core` for the specs that load this plugin's entities, without its barrel, which boots the whole
 * application graph: the platform's own decorators, repository base and migration helpers, a base entity with the
 * twelve columns of the real one, and the core entities the HR record references, each with its table and id.
 *
 * A spec uses it as `jest.mock('@gauzy/core', () => jest.requireActual('./testing/hr-core-stand-in').hrCoreStandIn())`.
 */

type AnyClass = new (...args: never[]) => object;

/** The base entity's twelve columns, mapped by the platform's own column decorator and the ORMs' key and dates. */
function standInBaseEntity(): AnyClass {
	const { MultiORMColumn } = jest.requireActual('@gauzy/core/src/lib/core/decorators/entity/column.decorator');
	const { CreateDateColumn, DeleteDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } =
		jest.requireActual('typeorm');
	const { PrimaryKey, Property } = jest.requireActual('@mikro-orm/core');
	const { randomUUID } = jest.requireActual('node:crypto');
	const now = () => new Date();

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

		@MultiORMColumn({ type: 'uuid', nullable: true })
		tenantId?: string;

		@MultiORMColumn({ type: 'uuid', nullable: true })
		organizationId?: string;
	}
	return TenantOrganizationBaseEntity as unknown as AnyClass;
}

/** A core entity with nothing but its id, on its real table. */
function standInCoreEntity(name: string, table: string): AnyClass {
	const { MultiORMEntity } = jest.requireActual('@gauzy/core/src/lib/core/decorators/entity/entity.decorator');
	const { PrimaryGeneratedColumn } = jest.requireActual('typeorm');
	const { PrimaryKey } = jest.requireActual('@mikro-orm/core');
	// A computed key names the class, which both ORMs register the entity under.
	const entity = { [name]: class {} }[name];
	PrimaryGeneratedColumn('uuid')(entity.prototype, 'id');
	PrimaryKey({ type: 'uuid' })(entity.prototype, 'id');
	MultiORMEntity(table)(entity);
	return entity as unknown as AnyClass;
}

export function hrCoreStandIn(): Record<string, unknown> {
	return {
		...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
		...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
		...jest.requireActual('@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'),
		...jest.requireActual('@gauzy/core/src/lib/concurrency/versioned-column.decorator'),
		...jest.requireActual('@gauzy/core/src/lib/api/visible-with.decorator'),
		...jest.requireActual('@gauzy/core/src/lib/export-import/export-redact.decorator'),
		TenantOrganizationBaseEntity: standInBaseEntity(),
		Employee: standInCoreEntity('Employee', 'employee'),
		OrganizationDepartment: standInCoreEntity('OrganizationDepartment', 'organization_department'),
		OrganizationPosition: standInCoreEntity('OrganizationPosition', 'organization_position'),
		Skill: standInCoreEntity('Skill', 'skill')
	};
}
