import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinColumn, RelationId } from 'typeorm';
import {
	ID,
	IRatingCriterion,
	IRatingCriterionExample,
	ISkill,
	PERFORMANCE_LIMITS,
	RatingCriterionKindEnum
} from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	JsonColumn,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	Skill,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmRatingCriterionRepository } from './repository/mikro-orm-rating-criterion.repository';

/** What self, manager and peer responses rate (`rating_criterion`). */
@MultiORMEntity('rating_criterion', { mikroOrmRepository: () => MikroOrmRatingCriterionRepository })
@MultiORMPartialUniqueIndex('UQ_rating_criterion_org_name', ['organizationId', 'name'], '"deletedAt" IS NULL', [
	'organizationId',
	'name',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_rating_criterion_skill', ['skillId'])
export class RatingCriterion extends TenantOrganizationBaseEntity implements IRatingCriterion {
	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxNameLength })
	@MultiORMColumn({ type: 'varchar', length: PERFORMANCE_LIMITS.maxNameLength })
	name!: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@ApiProperty({ enum: RatingCriterionKindEnum })
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind!: RatingCriterionKindEnum;

	/** The behavior each point stands for. */
	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@JsonColumn<IRatingCriterionExample[]>({ nullable: true })
	examples?: IRatingCriterionExample[] | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The skill a competency rates. The criterion stays without one when the skill is deleted. */
	@MultiORMManyToOne(() => Skill, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	skill?: ISkill | null;

	@ApiPropertyOptional({ type: () => String })
	@RelationId((it: RatingCriterion) => it.skill)
	@MultiORMColumn({ nullable: true, relationId: true })
	skillId?: ID | null;
}
