import { CreateDateColumn, DeleteDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { PrimaryKey, Property } from '@mikro-orm/core';
import { ColumnIndex } from '@gauzy/core/src/lib/core/decorators/entity/column-index.decorator';
import { MultiORMColumn } from '@gauzy/core/src/lib/core/decorators/entity/column.decorator';
import { MultiORMEntity } from '@gauzy/core/src/lib/core/decorators/entity/entity.decorator';
import { JsonColumn } from '@gauzy/core/src/lib/core/decorators/entity/json-column.decorator';
import {
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMPartialUniqueIndex
} from '@gauzy/core/src/lib/core/decorators/entity/migration-unique-index.decorator';
import { MultiORMManyToOne } from '@gauzy/core/src/lib/core/decorators/entity/relations/many-to-one.decorator';
import { MikroOrmBaseEntityRepository } from '@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository';
import * as coreTable from '@gauzy/core/src/lib/database/core-table';
import * as migrationHelpers from '@gauzy/core/src/lib/database/migration-helpers';
import { ColumnDecimalStringTransformerPipe } from '@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe';
import { ColumnNumericTransformerPipe } from '@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe';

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
 * transformers and migration helpers, and stand-ins for its entities. The package itself boots the whole application.
 */
export const CORE_STAND_IN = {
	...coreTable,
	...migrationHelpers,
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
