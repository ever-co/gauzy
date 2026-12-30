import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsUUID, Max, Min } from 'class-validator';
import { JoinColumn, RelationId } from 'typeorm';
import {
	HR_LIFECYCLE_LIMITS,
	ID,
	IHrPositionSkill,
	IOrganizationPosition,
	ISkill,
	SkillProficiency
} from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationPosition,
	Skill,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmHrPositionSkillRepository } from '../repositories/mikro-orm-hr-position-skill.repository';

/** A skill a position asks for (`hr_position_skill`), with the least proficiency it accepts. */
@MultiORMEntity('hr_position_skill', { mikroOrmRepository: () => MikroOrmHrPositionSkillRepository })
@MultiORMPartialUniqueIndex(
	'UQ_hr_position_skill_position_skill',
	['organizationPositionId', 'skillId'],
	'"deletedAt" IS NULL',
	['organizationPositionId', 'skillId', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_hr_position_skill_skill', ['skillId'])
export class HrPositionSkill extends TenantOrganizationBaseEntity implements IHrPositionSkill {
	@ApiProperty({
		type: () => Number,
		minimum: HR_LIFECYCLE_LIMITS.minProficiency,
		maximum: HR_LIFECYCLE_LIMITS.maxProficiency
	})
	@IsInt()
	@Min(HR_LIFECYCLE_LIMITS.minProficiency)
	@Max(HR_LIFECYCLE_LIMITS.maxProficiency)
	@MultiORMColumn({ type: 'integer' })
	minProficiency!: SkillProficiency;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => OrganizationPosition, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationPosition?: IOrganizationPosition;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: HrPositionSkill) => it.organizationPosition)
	@MultiORMColumn({ relationId: true })
	organizationPositionId!: ID;

	@MultiORMManyToOne(() => Skill, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	skill?: ISkill;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: HrPositionSkill) => it.skill)
	@MultiORMColumn({ relationId: true })
	skillId!: ID;
}
