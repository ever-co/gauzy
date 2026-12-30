import { PrimaryKey, Property } from '@mikro-orm/core';
import { Column, CreateDateColumn, DeleteDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * The base entity's twelve columns, mapped for both ORMs. The platform's own base entity also relates each row to the
 * tenant, the organization and the users who wrote it, and those relations reach the whole application.
 */
abstract class TenantOrganizationBaseEntity {
	@PrimaryGeneratedColumn('uuid')
	@PrimaryKey({ type: 'uuid' })
	id!: string;

	@CreateDateColumn()
	@Property({ type: 'datetime', onCreate: () => new Date() })
	createdAt?: Date;

	@UpdateDateColumn()
	@Property({ type: 'datetime', onCreate: () => new Date(), onUpdate: () => new Date() })
	updatedAt?: Date;

	@DeleteDateColumn()
	@Property({ type: 'datetime', nullable: true })
	deletedAt?: Date;

	@Column({ type: 'varchar', nullable: true })
	@Property({ type: 'string', nullable: true })
	createdByUserId?: string;

	@Column({ type: 'varchar', nullable: true })
	@Property({ type: 'string', nullable: true })
	updatedByUserId?: string;

	@Column({ type: 'varchar', nullable: true })
	@Property({ type: 'string', nullable: true })
	deletedByUserId?: string;

	@Column({ type: 'boolean', nullable: true, default: true })
	@Property({ type: 'boolean', nullable: true, default: true })
	isActive?: boolean;

	@Column({ type: 'boolean', nullable: true, default: false })
	@Property({ type: 'boolean', nullable: true, default: false })
	isArchived?: boolean;

	@Column({ type: 'datetime', nullable: true })
	@Property({ type: 'datetime', nullable: true })
	archivedAt?: Date;

	@Column({ type: 'varchar', nullable: true })
	@Property({ type: 'string', nullable: true })
	tenantId?: string;

	@Column({ type: 'varchar', nullable: true })
	@Property({ type: 'string', nullable: true })
	organizationId?: string;
}

/**
 * What the plugin takes from `@gauzy/core`, for `jest.mock('@gauzy/core', …)`: the platform's real entity decorators,
 * decimal transformer, repository base and migration helpers, without the barrel that boots the whole application.
 */
export function coreStandIn(): Record<string, unknown> {
	return {
		...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
		...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
		...jest.requireActual('@gauzy/core/src/lib/concurrency/versioned-column.decorator'),
		...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe'),
		...jest.requireActual('@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'),
		TenantOrganizationBaseEntity
	};
}
