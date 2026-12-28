import { CreateDateColumn, DeleteDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { PrimaryKey, Property } from '@mikro-orm/core';

/**
 * What the plugin takes from `@gauzy/core`, for a spec to mock the package with. The package itself boots the whole
 * application, so its modules are read one by one through `jest.requireActual`: the platform's own decorators,
 * repository and migration helpers. Only the base entity is a stand-in, as its relations reach the whole platform.
 */
type Core = typeof import('@gauzy/core');

const decorators = jest.requireActual<Core>('@gauzy/core/src/lib/core/decorators/entity');
const { VersionedColumn } = jest.requireActual<Core>('@gauzy/core/src/lib/concurrency/versioned-column.decorator');
const { MikroOrmBaseEntityRepository } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'
);

const { MultiORMColumn } = decorators;

/** The columns of the platform's tenant and organization base entity, without its relations and their indexes. */
abstract class TenantOrganizationBaseEntity {
	@DeleteDateColumn()
	@Property({ type: Date, nullable: true })
	deletedAt?: Date;

	@CreateDateColumn()
	@Property({ type: Date })
	createdAt?: Date;

	@UpdateDateColumn()
	@Property({ type: Date })
	updatedAt?: Date;

	@MultiORMColumn({ type: 'uuid', nullable: true })
	createdByUserId?: string;

	@MultiORMColumn({ type: 'uuid', nullable: true })
	updatedByUserId?: string;

	@MultiORMColumn({ type: 'uuid', nullable: true })
	deletedByUserId?: string;

	@PrimaryGeneratedColumn('uuid')
	@PrimaryKey({ type: 'uuid' })
	id?: string;

	@MultiORMColumn({ type: 'boolean', nullable: true, default: true })
	isActive?: boolean;

	@MultiORMColumn({ type: 'boolean', nullable: true, default: false })
	isArchived?: boolean;

	@MultiORMColumn({ type: Date, nullable: true })
	archivedAt?: Date;

	@MultiORMColumn({ type: 'uuid', nullable: true })
	tenantId?: string;

	@MultiORMColumn({ type: 'uuid', nullable: true })
	organizationId?: string;
}

/** The names of the base entity's columns, which every table of the plugin starts with, in the order it has them. */
export const BASE_COLUMNS = [
	'deletedAt',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId',
	'id',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId'
];

/** What the migrations of the plugin take from the package. */
export const CORE_MIGRATION_HELPERS: Record<string, unknown> = {
	...jest.requireActual('@gauzy/core/src/lib/database/core-table'),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	DELETED_KEY: decorators.DELETED_KEY,
	LIVE_PRIMARY_KEY: decorators.LIVE_PRIMARY_KEY
};

/** What the whole plugin takes from the package. */
export const CORE_STAND_IN: Record<string, unknown> = {
	...CORE_MIGRATION_HELPERS,
	...decorators,
	MikroOrmBaseEntityRepository,
	TenantOrganizationBaseEntity,
	VersionedColumn
};
