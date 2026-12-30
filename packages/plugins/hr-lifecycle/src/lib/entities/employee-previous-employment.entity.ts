import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IEmployee, IEmployeePreviousEmployment } from '@gauzy/contracts';
import {
	ColumnIndex,
	Employee,
	ExportRedacted,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity,
	VisibleWith
} from '@gauzy/core';
import { HrLifecyclePermissions } from '../hr-lifecycle.permissions';
import { MikroOrmEmployeePreviousEmploymentRepository } from '../repositories/mikro-orm-employee-previous-employment.repository';

/**
 * A job an employee held before this one (`employee_previous_employment`). Read and written with the personal-data
 * permission only, and left out of an export archive.
 */
@MultiORMEntity('employee_previous_employment', {
	mikroOrmRepository: () => MikroOrmEmployeePreviousEmploymentRepository
})
@ColumnIndex('IDX_employee_previous_employment_employee', ['employeeId'])
export class EmployeePreviousEmployment extends TenantOrganizationBaseEntity implements IEmployeePreviousEmployment {
	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	position!: number;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	employer?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	role?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	startedOn?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	endedOn?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	leavingReason?: string | null;

	/** The candidate's entry this one was copied from on hire. No reference: the copy outlives the candidate. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	candidateExperienceId?: ID | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the entry goes with the employee. */
	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeePreviousEmployment) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;
}
