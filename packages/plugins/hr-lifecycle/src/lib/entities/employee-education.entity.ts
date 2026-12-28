import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IEmployee, IEmployeeEducation } from '@gauzy/contracts';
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
import { MikroOrmEmployeeEducationRepository } from '../repositories/mikro-orm-employee-education.repository';

/**
 * One entry of an employee's education (`employee_education`). Read and written with the personal-data permission
 * only, and left out of an export archive.
 */
@MultiORMEntity('employee_education', { mikroOrmRepository: () => MikroOrmEmployeeEducationRepository })
@ColumnIndex('IDX_employee_education_employee', ['employeeId'])
export class EmployeeEducation extends TenantOrganizationBaseEntity implements IEmployeeEducation {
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
	institution?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	qualification?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	fieldOfStudy?: string | null;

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

	/** The candidate's entry this one was copied from on hire. No reference: the copy outlives the candidate. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	candidateEducationId?: ID | null;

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
	@RelationId((it: EmployeeEducation) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;
}
