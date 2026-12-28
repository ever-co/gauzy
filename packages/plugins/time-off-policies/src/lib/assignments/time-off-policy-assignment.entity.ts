import { JoinColumn, RelationId } from 'typeorm';
import { ApiHideProperty, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsUUID, Min } from 'class-validator';
import {
	ID,
	IEmployee,
	ITimeOffAssignmentRule,
	ITimeOffPolicy,
	ITimeOffPolicyAssignment,
	TimeOffAssignmentSourceEnum
} from '@gauzy/contracts';
import {
	ColumnIndex,
	Employee,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	SkipExport,
	TenantOrganizationBaseEntity,
	TimeOffPolicy
} from '@gauzy/core';
import { QUANTITY_COLUMN } from '../quantity-column';
import { MikroOrmTimeOffPolicyAssignmentRepository } from './repository/mikro-orm-time-off-policy-assignment.repository';
import { TimeOffAssignmentRule } from './time-off-assignment-rule.entity';

/**
 * The live key of an open assignment. While it is stored no second open assignment of the policy to the employee can
 * be, on any database; ending or deleting the assignment clears it.
 *
 * @param employeeId The employee.
 * @param policyId The policy.
 * @returns The key, `<employee>:<policy>`.
 */
export function openAssignmentKey(employeeId: ID, policyId: ID): string {
	return `${employeeId}:${policyId}`;
}

/**
 * An employee under a time-off policy from a day on (`time_off_policy_assignment`). The policy's list of employees,
 * which the core module reads, holds the open ones.
 *
 * Left out of the tenant archive: an import gives the employee and the policy new ids and copies `liveKey` as it is, so
 * the key would no longer stop a second open assignment. The archive holds the policy's list of employees.
 */
@SkipExport()
@MultiORMEntity('time_off_policy_assignment', { mikroOrmRepository: () => MikroOrmTimeOffPolicyAssignmentRepository })
@ColumnIndex('UQ_time_off_policy_assignment_tenant_live', ['tenantId', 'liveKey'], { unique: true })
@ColumnIndex('IDX_time_off_policy_assignment_policy_start', ['policyId', 'startDate'])
@ColumnIndex('IDX_time_off_policy_assignment_employee', ['employeeId'])
@ColumnIndex('IDX_time_off_policy_assignment_rule', ['ruleId'])
export class TimeOffPolicyAssignment extends TenantOrganizationBaseEntity implements ITimeOffPolicyAssignment {
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	startDate!: string;

	/** The last day; none while the assignment is open. */
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	endDate?: string | null;

	/** The entitlement of this employee where it differs from the policy's. */
	@ApiPropertyOptional({ type: () => Number, minimum: 0 })
	@IsOptional()
	@IsNumber()
	@Min(0)
	@MultiORMColumn({ ...QUANTITY_COLUMN, nullable: true })
	entitlementOverride?: number | null;

	/** A manual assignment is never ended by a rule. */
	@ApiProperty({ enum: TimeOffAssignmentSourceEnum })
	@IsEnum(TimeOffAssignmentSourceEnum)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	source!: TimeOffAssignmentSourceEnum;

	/** {@link openAssignmentKey} while the assignment is open, else null. The server keeps it. */
	@ApiHideProperty()
	@MultiORMColumn({ type: 'varchar', length: 80, nullable: true })
	liveKey?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Employee, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: IEmployee;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TimeOffPolicyAssignment) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;

	@MultiORMManyToOne(() => TimeOffPolicy, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	policy?: ITimeOffPolicy;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TimeOffPolicyAssignment) => it.policy)
	@MultiORMColumn({ relationId: true })
	policyId!: ID;

	/** Deleting a rule leaves the assignments it created. */
	@MultiORMManyToOne(() => TimeOffAssignmentRule, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	rule?: ITimeOffAssignmentRule | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeOffPolicyAssignment) => it.rule)
	@MultiORMColumn({ nullable: true, relationId: true })
	ruleId?: ID | null;
}
