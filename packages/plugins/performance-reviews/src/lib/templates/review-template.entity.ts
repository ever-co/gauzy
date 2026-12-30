import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinColumn, RelationId } from 'typeorm';
import {
	ID,
	IRatingScale,
	IReviewTemplate,
	IReviewTemplateQuestions,
	IWeightedCriterion,
	IWeightedFocusArea,
	PERFORMANCE_LIMITS,
	ResponseKindEnum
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
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { RatingScale } from '../setup/rating-scale.entity';
import { MikroOrmReviewTemplateRepository } from './repository/mikro-orm-review-template.repository';

/** What a review is made of (`review_template`). */
@MultiORMEntity('review_template', { mikroOrmRepository: () => MikroOrmReviewTemplateRepository })
@MultiORMPartialUniqueIndex('UQ_review_template_org_name', ['organizationId', 'name'], '"deletedAt" IS NULL', [
	'organizationId',
	'name',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_review_template_scale', ['scaleId'])
export class ReviewTemplate extends TenantOrganizationBaseEntity implements IReviewTemplate {
	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxNameLength })
	@MultiORMColumn({ type: 'varchar', length: PERFORMANCE_LIMITS.maxNameLength })
	name!: string;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@ApiProperty({ type: () => Object, isArray: true })
	@JsonColumn<IWeightedFocusArea[]>()
	focusAreas!: IWeightedFocusArea[];

	@ApiProperty({ type: () => Object, isArray: true })
	@JsonColumn<IWeightedCriterion[]>()
	selfCriteria!: IWeightedCriterion[];

	/** What managers, peers and reports rate. */
	@ApiProperty({ type: () => Object, isArray: true })
	@JsonColumn<IWeightedCriterion[]>()
	reviewerCriteria!: IWeightedCriterion[];

	/** The open questions, by the kind of response that asks them. */
	@ApiPropertyOptional({ type: () => Object })
	@JsonColumn<IReviewTemplateQuestions>({ nullable: true })
	questions?: IReviewTemplateQuestions | null;

	@ApiProperty({ enum: ResponseKindEnum, isArray: true })
	@JsonColumn<ResponseKindEnum[]>()
	responseKinds!: ResponseKindEnum[];

	/** Also rate the skills the employee's position requires. */
	@ApiProperty({ type: () => Boolean, default: false })
	@MultiORMColumn({ type: 'boolean', default: false })
	includeCompetencies!: boolean;

	@VersionedColumn()
	version!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => RatingScale, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	scale?: IRatingScale;

	@ApiProperty({ type: () => String })
	@RelationId((it: ReviewTemplate) => it.scale)
	@MultiORMColumn({ relationId: true })
	scaleId!: ID;
}
