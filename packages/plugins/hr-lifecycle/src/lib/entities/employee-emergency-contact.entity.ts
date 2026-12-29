import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsEmail, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IEmployee, IEmployeeEmergencyContact } from '@gauzy/contracts';
import {
	ColumnIndex,
	Employee,
	ExportRedacted,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity,
	VisibleWith
} from '@gauzy/core';
import { HrLifecyclePermissions } from '../hr-lifecycle.permissions';
import { MikroOrmEmployeeEmergencyContactRepository } from '../repositories/mikro-orm-employee-emergency-contact.repository';

/**
 * A person to call in an emergency (`employee_emergency_contact`); the first by position is the primary contact.
 * Read and written with the personal-data permission only, and left out of an export archive.
 */
@MultiORMEntity('employee_emergency_contact', {
	mikroOrmRepository: () => MikroOrmEmployeeEmergencyContactRepository
})
@ColumnIndex('IDX_employee_emergency_contact_employee', ['employeeId'])
export class EmployeeEmergencyContact extends TenantOrganizationBaseEntity implements IEmployeeEmergencyContact {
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
	name?: string | null;

	/** What the person is to the employee, for example "Sister". */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	relation?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@IsArray()
	@IsString({ each: true })
	@MaxLength(32, { each: true })
	@JsonColumn<string[]>({ nullable: true })
	phones?: string[] | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, format: 'email', maxLength: 255 })
	@IsOptional()
	@IsEmail()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	email?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the contact goes with the employee. */
	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeeEmergencyContact) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;
}
