import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import { EmployeeGroupMemberSourceEnum, ID, IEmployee, IEmployeeGroup, IEmployeeGroupMember } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	Employee,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmEmployeeGroupMemberRepository } from '../repositories/mikro-orm-employee-group-member.repository';
import { EmployeeGroup } from './employee-group.entity';

/** An employee in a group (`employee_group_member`), picked by hand or matched by the group's rules. */
@MultiORMEntity('employee_group_member', { mikroOrmRepository: () => MikroOrmEmployeeGroupMemberRepository })
@MultiORMPartialUniqueIndex(
	'UQ_employee_group_member_group_employee',
	['groupId', 'employeeId'],
	'"deletedAt" IS NULL',
	['groupId', 'employeeId', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_employee_group_member_employee', ['employeeId'])
export class EmployeeGroupMember extends TenantOrganizationBaseEntity implements IEmployeeGroupMember {
	@ApiProperty({ enum: EmployeeGroupMemberSourceEnum })
	@IsEnum(EmployeeGroupMemberSourceEnum)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	source!: EmployeeGroupMemberSourceEnum;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => EmployeeGroup, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	group?: IEmployeeGroup;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeeGroupMember) => it.group)
	@MultiORMColumn({ relationId: true })
	groupId!: ID;

	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeeGroupMember) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;
}
