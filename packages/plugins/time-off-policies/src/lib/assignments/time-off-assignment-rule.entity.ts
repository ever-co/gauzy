import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsDateString, IsInt, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ITimeOffAssignmentRule, ITimeOffAssignmentRulePolicy } from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	SkipExport,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmTimeOffAssignmentRuleRepository } from './repository/mikro-orm-time-off-assignment-rule.repository';

/**
 * A named rule that gives policies to the employees it matches (`time_off_assignment_rule`). Its criteria are rows of
 * the platform's rules, and `isActive` switches it on and off.
 *
 * Left out of the tenant archive: an import gives the policies new ids, and does not change those inside `policies`.
 */
@SkipExport()
@MultiORMEntity('time_off_assignment_rule', { mikroOrmRepository: () => MikroOrmTimeOffAssignmentRuleRepository })
@ColumnIndex('IDX_time_off_assignment_rule_org_priority', ['organizationId', 'priority'])
export class TimeOffAssignmentRule extends TenantOrganizationBaseEntity implements ITimeOffAssignmentRule {
	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name!: string;

	/** The lower one is asked first. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@MultiORMColumn({ type: 'integer' })
	priority!: number;

	/** The policies it gives, each with the entitlement where it differs from the policy's. */
	@ApiProperty({ type: () => Object, isArray: true })
	@IsArray()
	@JsonColumn()
	policies!: ITimeOffAssignmentRulePolicy[];

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	effectiveFrom!: string;
}
