import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { EmployeeGroupKindEnum, IEmployeeGroup } from '@gauzy/contracts';
import { MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmEmployeeGroupRepository } from '../repositories/mikro-orm-employee-group.repository';

/**
 * An audience of employees (`employee_group`) for reminders, approver lists and policies. It never joins a board or
 * takes a task, which teams do. The conditions of a rule-based group are rows of the platform's rules.
 */
@MultiORMEntity('employee_group', { mikroOrmRepository: () => MikroOrmEmployeeGroupRepository })
export class EmployeeGroup extends TenantOrganizationBaseEntity implements IEmployeeGroup {
	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name!: string;

	@ApiProperty({ enum: EmployeeGroupKindEnum })
	@IsEnum(EmployeeGroupKindEnum)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind!: EmployeeGroupKindEnum;
}
