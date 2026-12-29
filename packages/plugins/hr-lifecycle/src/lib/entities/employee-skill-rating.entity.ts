import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import {
	HR_LIFECYCLE_LIMITS,
	ID,
	IEmployee,
	IEmployeeSkillRating,
	ISkill,
	SkillProficiency,
	SkillRatingSourceEnum
} from '@gauzy/contracts';
import {
	ColumnIndex,
	Employee,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	Skill,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmEmployeeSkillRatingRepository } from '../repositories/mikro-orm-employee-skill-rating.repository';

/**
 * A dated rating of one skill of an employee (`employee_skill_rating`). Earlier ratings stay: the latest by date is
 * the current one.
 */
@MultiORMEntity('employee_skill_rating', { mikroOrmRepository: () => MikroOrmEmployeeSkillRatingRepository })
@ColumnIndex('IDX_employee_skill_rating_employee_skill_date', ['employeeId', 'skillId', 'evaluatedOn'])
@ColumnIndex('IDX_employee_skill_rating_skill', ['skillId'])
@ColumnIndex('IDX_employee_skill_rating_evaluator', ['evaluatorId'])
export class EmployeeSkillRating extends TenantOrganizationBaseEntity implements IEmployeeSkillRating {
	@ApiProperty({
		type: () => Number,
		minimum: HR_LIFECYCLE_LIMITS.minProficiency,
		maximum: HR_LIFECYCLE_LIMITS.maxProficiency
	})
	@IsInt()
	@Min(HR_LIFECYCLE_LIMITS.minProficiency)
	@Max(HR_LIFECYCLE_LIMITS.maxProficiency)
	@MultiORMColumn({ type: 'integer' })
	proficiency!: SkillProficiency;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	evaluatedOn!: string;

	@ApiProperty({ enum: SkillRatingSourceEnum })
	@IsEnum(SkillRatingSourceEnum)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	source!: SkillRatingSourceEnum;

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
	@RelationId((it: EmployeeSkillRating) => it.employee)
	@MultiORMColumn({ relationId: true })
	employeeId!: ID;

	@MultiORMManyToOne(() => Skill, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	skill?: ISkill;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: EmployeeSkillRating) => it.skill)
	@MultiORMColumn({ relationId: true })
	skillId!: ID;

	/** Who gave the rating; it stays when they leave. */
	@MultiORMManyToOne(() => Employee, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	evaluator?: IEmployee | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: EmployeeSkillRating) => it.evaluator)
	@MultiORMColumn({ nullable: true, relationId: true })
	evaluatorId?: ID | null;
}
