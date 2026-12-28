import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { HrApproverKindEnum, ID, IEmployee, IHrApprover, IOrganizationDepartment } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	Employee,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationDepartment,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmHrApproverRepository } from '../repositories/mikro-orm-hr-approver.repository';

/**
 * Who approves a kind of request (`hr_approver`): one person per kind named on an employee, or an ordered list per
 * kind on a department, whose first active entry decides. A row names the employee or the department, not both.
 */
@MultiORMEntity('hr_approver', { mikroOrmRepository: () => MikroOrmHrApproverRepository })
@MultiORMPartialUniqueIndex(
	'UQ_hr_approver_kind_employee',
	['kind', 'employeeId'],
	'"deletedAt" IS NULL AND "employeeId" IS NOT NULL',
	['kind', 'employeeId', 'deletedKey']
)
@MultiORMPartialUniqueIndex(
	'UQ_hr_approver_kind_department_approver',
	['kind', 'organizationDepartmentId', 'approverEmployeeId'],
	'"deletedAt" IS NULL AND "organizationDepartmentId" IS NOT NULL',
	['kind', 'organizationDepartmentId', 'approverEmployeeId', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_hr_approver_approver', ['approverEmployeeId'])
export class HrApprover extends TenantOrganizationBaseEntity implements IHrApprover {
	@ApiProperty({ enum: HrApproverKindEnum })
	@IsEnum(HrApproverKindEnum)
	@MultiORMColumn({ type: 'varchar', length: 24 })
	kind!: HrApproverKindEnum;

	/** The place in the department's list, the first one asked first. */
	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	position!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The employee whose requests the approver decides. */
	@MultiORMManyToOne(() => Employee, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: HrApprover) => it.employee)
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeId?: ID | null;

	/** The department whose employees' requests the approver decides. */
	@MultiORMManyToOne(() => OrganizationDepartment, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationDepartment?: IOrganizationDepartment | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: HrApprover) => it.organizationDepartment)
	@MultiORMColumn({ nullable: true, relationId: true })
	organizationDepartmentId?: ID | null;

	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	approverEmployee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: HrApprover) => it.approverEmployee)
	@MultiORMColumn({ relationId: true })
	approverEmployeeId!: ID;
}
