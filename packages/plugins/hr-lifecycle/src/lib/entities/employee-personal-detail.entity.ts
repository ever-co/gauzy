import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsArray,
	IsDateString,
	IsEmail,
	IsISO31661Alpha2,
	IsOptional,
	IsString,
	IsUUID,
	MaxLength
} from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IEmployee, IEmployeePersonalDetail } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	Employee,
	ExportRedacted,
	JsonColumn,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity,
	VisibleWith
} from '@gauzy/core';
import { HrLifecyclePermissions } from '../hr-lifecycle.permissions';
import { MikroOrmEmployeePersonalDetailRepository } from '../repositories/mikro-orm-employee-personal-detail.repository';

/**
 * The sensitive personal details of an employee (`employee_personal_detail`), one row per employee: only what has no
 * home elsewhere. The account keeps the display name, the employee's phone numbers their phones and the address book
 * their addresses.
 *
 * Every detail is read and written with the personal-data permission only, and is left out of an export archive.
 */
@MultiORMEntity('employee_personal_detail', { mikroOrmRepository: () => MikroOrmEmployeePersonalDetailRepository })
@MultiORMPartialUniqueIndex('UQ_employee_personal_detail_employee', ['employeeId'], '"deletedAt" IS NULL', [
	'employeeId',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_employee_personal_detail_org_birth_date', ['organizationId', 'birthDate'])
export class EmployeePersonalDetail extends TenantOrganizationBaseEntity implements IEmployeePersonalDetail {
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 120 })
	@IsOptional()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120, nullable: true })
	salutation?: string | null;

	/** The legal name, as HR documents print it. */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 120 })
	@IsOptional()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120, nullable: true })
	legalFirstName?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 120 })
	@IsOptional()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120, nullable: true })
	legalMiddleName?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 120 })
	@IsOptional()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120, nullable: true })
	legalLastName?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 120 })
	@IsOptional()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120, nullable: true })
	preferredName?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	birthDate?: string | null;

	/** A key of the organization's list, which includes "not disclosed". */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	gender?: string | null;

	/** A key of the organization's list. */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 24 })
	@IsOptional()
	@IsString()
	@MaxLength(24)
	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	maritalStatus?: string | null;

	/** ISO 3166-1 alpha-2 country codes. */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@IsArray()
	@IsISO31661Alpha2({ each: true })
	@JsonColumn<string[]>({ nullable: true })
	nationalities?: string[] | null;

	/** Health data. */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 8 })
	@IsOptional()
	@IsString()
	@MaxLength(8)
	@MultiORMColumn({ type: 'varchar', length: 8, nullable: true })
	bloodGroup?: string | null;

	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, format: 'email', maxLength: 255 })
	@IsOptional()
	@IsEmail()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	personalEmail?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the details go with their employee. */
	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeePersonalDetail) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;
}
