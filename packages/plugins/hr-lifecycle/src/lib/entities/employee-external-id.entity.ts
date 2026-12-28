import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { EmployeeExternalIdSystemEnum, ID, IEmployee, IEmployeeExternalId } from '@gauzy/contracts';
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
	VisibleWith
} from '@gauzy/core';
import { HrLifecyclePermissions } from '../hr-lifecycle.permissions';
import { MikroOrmEmployeeExternalIdRepository } from '../repositories/mikro-orm-employee-external-id.repository';

/**
 * The identifier of an employee in a system no integration maps (`employee_external_id`): an attendance device, a
 * badge, a payroll provider, a government register. One identifier of a system belongs to one employee of the tenant.
 */
@MultiORMEntity('employee_external_id', { mikroOrmRepository: () => MikroOrmEmployeeExternalIdRepository })
@MultiORMPartialUniqueIndex(
	'UQ_employee_external_id_tenant_system_value',
	['tenantId', 'system', 'value'],
	'"deletedAt" IS NULL AND "value" IS NOT NULL',
	['tenantId', 'system', 'value', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_employee_external_id_employee', ['employeeId'])
export class EmployeeExternalId extends TenantOrganizationBaseEntity implements IEmployeeExternalId {
	@ApiProperty({ enum: EmployeeExternalIdSystemEnum })
	@IsEnum(EmployeeExternalIdSystemEnum)
	@MultiORMColumn({ type: 'varchar', length: 32 })
	system!: EmployeeExternalIdSystemEnum;

	/**
	 * The identifier; a badge number is kept as its hash. The column holds government numbers and badge hashes beside
	 * device numbers, and a column mark cannot read the row's system, so every value is treated as identity data: read
	 * and written with the personal-data permission only, and left out of an export archive.
	 */
	@VisibleWith(HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW)
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	value?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the identifier goes with the employee. */
	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeeExternalId) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;
}
