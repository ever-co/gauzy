import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { IndexOptions, JoinColumn, RelationId } from 'typeorm';
import { isMySQL } from '@gauzy/config';
import {
	EmployeePayMethodEnum,
	HR_LIFECYCLE_LIMITS,
	HrMailPreferenceEnum,
	ID,
	IEmployee,
	IEmployeeHrProfile,
	IOrganizationBranch
} from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	Employee,
	ExportRedacted,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity,
	VersionedColumn,
	VisibleWith
} from '@gauzy/core';
import { HrLifecyclePermissions } from '../hr-lifecycle.permissions';
import { MikroOrmEmployeeHrProfileRepository } from '../repositories/mikro-orm-employee-hr-profile.repository';
import { OrganizationBranch } from './organization-branch.entity';

/**
 * MySQL indexes a prefix of the path, because the whole of it does not fit an index key, and an entity cannot declare
 * a prefix: there the index is its migration's, and schema synchronization leaves it as it is.
 */
const PATH_INDEX: IndexOptions & { synchronize: boolean } = { synchronize: !isMySQL() };

/**
 * The HR facts of an employee the core record lacks (`employee_hr_profile`), one row per employee: branch, probation,
 * contract and retirement dates, notice period, how the person is paid and which mail HR writes to.
 */
@MultiORMEntity('employee_hr_profile', { mikroOrmRepository: () => MikroOrmEmployeeHrProfileRepository })
@MultiORMPartialUniqueIndex('UQ_employee_hr_profile_employee', ['employeeId'], '"deletedAt" IS NULL', [
	'employeeId',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_employee_hr_profile_org_branch', ['organizationId', 'branchId'])
@ColumnIndex('IDX_employee_hr_profile_path', ['hrPath'], PATH_INDEX)
@ColumnIndex('IDX_employee_hr_profile_probation_end', ['probationEndDate'])
@ColumnIndex('IDX_employee_hr_profile_contract_end', ['contractEndDate'])
export class EmployeeHrProfile extends TenantOrganizationBaseEntity implements IEmployeeHrProfile {
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	probationEndDate?: string | null;

	/** The day the employee was confirmed after probation. */
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	confirmationDate?: string | null;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	contractEndDate?: string | null;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	retirementDate?: string | null;

	@ApiPropertyOptional({ type: () => Number, minimum: 0 })
	@IsOptional()
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', nullable: true })
	noticePeriodDays?: number | null;

	/** How the employee is paid; the accounts themselves are in the platform's bank-details store. */
	@VisibleWith(HrLifecyclePermissions.HR_BANK_DETAILS_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ enum: EmployeePayMethodEnum })
	@IsOptional()
	@IsEnum(EmployeePayMethodEnum)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	payMethod?: EmployeePayMethodEnum | null;

	@ApiPropertyOptional({ enum: HrMailPreferenceEnum })
	@IsOptional()
	@IsEnum(HrMailPreferenceEnum)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	hrMailPreference?: HrMailPreferenceEnum | null;

	/** Whether colleagues see the day and month of the birthday; the organization's setting decides while it is null. */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', nullable: true })
	birthdayShared?: boolean | null;

	/** Whether the manager gets a daily summary of the team. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	dailySummary!: boolean;

	/** The ids of the managers from the top down to this employee, joined by `/`; the reporting line keeps it. */
	@ApiPropertyOptional({ type: () => String, readOnly: true, maxLength: HR_LIFECYCLE_LIMITS.hrPathMaxLength })
	@IsOptional()
	@IsString()
	@MaxLength(HR_LIFECYCLE_LIMITS.hrPathMaxLength)
	@MultiORMColumn({ type: 'varchar', length: HR_LIFECYCLE_LIMITS.hrPathMaxLength, nullable: true })
	hrPath?: string | null;

	/** Starts at 1 and goes up with each write that succeeds. */
	@ApiProperty({ type: () => Number, readOnly: true, default: 1 })
	@VersionedColumn()
	version!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the profile goes with its employee. */
	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeeHrProfile) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;

	/** Deleting a branch leaves its employees without one. */
	@MultiORMManyToOne(() => OrganizationBranch, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	branch?: IOrganizationBranch | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: EmployeeHrProfile) => it.branch)
	@MultiORMColumn({ nullable: true, relationId: true })
	branchId?: ID | null;
}
