import { CreateDateColumn, DeleteDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { PrimaryKey, Property } from '@mikro-orm/core';

/**
 * The platform's modules are read one by one through `jest.requireActual`, the seam of the specs: a plugin source must
 * not import a path inside `@gauzy/core`, and the package itself boots the whole application. Their types are the ones
 * the package exports.
 */
type Core = typeof import('@gauzy/core');

const { ColumnIndex } = jest.requireActual<Core>('@gauzy/core/src/lib/core/decorators/entity/column-index.decorator');
const { MultiORMColumn } = jest.requireActual<Core>('@gauzy/core/src/lib/core/decorators/entity/column.decorator');
const { MultiORMEntity } = jest.requireActual<Core>('@gauzy/core/src/lib/core/decorators/entity/entity.decorator');
const { JsonColumn } = jest.requireActual<Core>('@gauzy/core/src/lib/core/decorators/entity/json-column.decorator');
const { MultiORMManyToOne } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/core/decorators/entity/relations/many-to-one.decorator'
);
const { MikroOrmBaseEntityRepository } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'
);
const { SkipExport } = jest.requireActual<Core>('@gauzy/core/src/lib/export-import/skip-export.decorator');
const { ColumnNumericTransformerPipe } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'
);

/** The base entity's twelve columns, without its relations, which reach the whole platform. */
abstract class TenantOrganizationBaseEntity {
	@DeleteDateColumn()
	@Property({ nullable: true })
	deletedAt?: Date;

	@CreateDateColumn()
	@Property()
	createdAt?: Date;

	@UpdateDateColumn()
	@Property()
	updatedAt?: Date;

	@MultiORMColumn({ nullable: true })
	createdByUserId?: string;

	@MultiORMColumn({ nullable: true })
	updatedByUserId?: string;

	@MultiORMColumn({ nullable: true })
	deletedByUserId?: string;

	@PrimaryGeneratedColumn('uuid')
	@PrimaryKey({ type: 'uuid' })
	id?: string;

	@MultiORMColumn({ type: 'boolean', nullable: true, default: true })
	isActive?: boolean;

	@MultiORMColumn({ type: 'boolean', nullable: true, default: false })
	isArchived?: boolean;

	@MultiORMColumn({ nullable: true })
	archivedAt?: Date;

	@MultiORMColumn({ nullable: true })
	tenantId?: string;

	@MultiORMColumn({ nullable: true })
	organizationId?: string;
}

@MultiORMEntity('employee')
class Employee extends TenantOrganizationBaseEntity {}

@MultiORMEntity('time_off_balance')
class TimeOffBalance extends TenantOrganizationBaseEntity {}

@MultiORMEntity('time_off_policy')
class TimeOffPolicy extends TenantOrganizationBaseEntity {}

/** The core entities the plugin's entities name, each as the table and the base columns. */
export const CORE_ENTITIES = [Employee, TimeOffBalance, TimeOffPolicy];

/**
 * What the plugin takes from `@gauzy/core`, for a spec to mock the package with: the platform's own decorators,
 * transformers, migration helpers and calendar arithmetic, and stand-ins for its entities.
 */
export const CORE_STAND_IN: Record<string, unknown> = {
	...jest.requireActual('@gauzy/core/src/lib/database/core-table'),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	...jest.requireActual('@gauzy/core/src/lib/time-off-balance/working-days'),
	ColumnIndex,
	ColumnNumericTransformerPipe,
	Employee,
	JsonColumn,
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	SkipExport,
	TenantOrganizationBaseEntity,
	TimeOffBalance,
	TimeOffPolicy
};
