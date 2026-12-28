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
const { DELETED_KEY, MigrationKeyColumns, MultiORMPartialUniqueIndex } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/core/decorators/entity/migration-unique-index.decorator'
);
const { MultiORMManyToOne } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/core/decorators/entity/relations/many-to-one.decorator'
);
const { MikroOrmBaseEntityRepository } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'
);
const { ColumnDecimalStringTransformerPipe } = jest.requireActual<Core>(
	'@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe'
);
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

@MultiORMEntity('employee_level')
class EmployeeLevel extends TenantOrganizationBaseEntity {}

@MultiORMEntity('expense_category')
class ExpenseCategory extends TenantOrganizationBaseEntity {}

@MultiORMEntity('organization_contact')
class OrganizationContact extends TenantOrganizationBaseEntity {}

@MultiORMEntity('organization_department')
class OrganizationDepartment extends TenantOrganizationBaseEntity {}

@MultiORMEntity('organization_project')
class OrganizationProject extends TenantOrganizationBaseEntity {}

@MultiORMEntity('organization_project_module')
class OrganizationProjectModule extends TenantOrganizationBaseEntity {}

@MultiORMEntity('task')
class Task extends TenantOrganizationBaseEntity {}

@MultiORMEntity('task_template')
class TaskTemplate extends TenantOrganizationBaseEntity {}

@MultiORMEntity('time_log')
class TimeLog extends TenantOrganizationBaseEntity {}

@MultiORMEntity('timesheet')
class Timesheet extends TenantOrganizationBaseEntity {}

/** The core entities the plugin's entities name, each as the table and the base columns. */
export const CORE_ENTITIES = [
	Employee,
	EmployeeLevel,
	ExpenseCategory,
	OrganizationContact,
	OrganizationDepartment,
	OrganizationProject,
	OrganizationProjectModule,
	Task,
	TaskTemplate,
	TimeLog,
	Timesheet
];

/**
 * What the plugin takes from `@gauzy/core`, for a spec to mock the package with: the platform's own decorators,
 * transformers and migration helpers, and stand-ins for its entities.
 */
export const CORE_STAND_IN: Record<string, unknown> = {
	...jest.requireActual('@gauzy/core/src/lib/database/core-table'),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	ColumnNumericTransformerPipe,
	DELETED_KEY,
	Employee,
	EmployeeLevel,
	ExpenseCategory,
	JsonColumn,
	MigrationKeyColumns,
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationContact,
	OrganizationDepartment,
	OrganizationProject,
	OrganizationProjectModuleEntity: OrganizationProjectModule,
	Task,
	TaskTemplate,
	TenantOrganizationBaseEntity,
	TimeLog,
	Timesheet
};
