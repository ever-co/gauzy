import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IEmployeeLevel, IOrganizationPosition, IReviewTemplate, IReviewTemplatePosition } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	EmployeeLevel,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationPosition,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmReviewTemplatePositionRepository } from './repository/mikro-orm-review-template-position.repository';
import { ReviewTemplate } from './review-template.entity';

/** The template a position, or one level within it, is reviewed on by default (`review_template_position`). */
@MultiORMEntity('review_template_position', { mikroOrmRepository: () => MikroOrmReviewTemplatePositionRepository })
@MultiORMPartialUniqueIndex(
	'UQ_review_template_position_org_match',
	['organizationId', 'matchKey'],
	'"deletedAt" IS NULL',
	['organizationId', 'matchKey', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_review_template_position_template', ['templateId'])
@ColumnIndex('IDX_review_template_position_position', ['organizationPositionId'])
@ColumnIndex('IDX_review_template_position_level', ['employeeLevelId'])
export class ReviewTemplatePosition extends TenantOrganizationBaseEntity implements IReviewTemplatePosition {
	/** `<position>:<level>`, or `<position>:*` for every level. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: 'varchar', length: 80 })
	matchKey!: string;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => ReviewTemplate, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	template?: IReviewTemplate;

	@ApiProperty({ type: () => String })
	@RelationId((it: ReviewTemplatePosition) => it.template)
	@MultiORMColumn({ relationId: true })
	templateId!: ID;

	@MultiORMManyToOne(() => OrganizationPosition, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationPosition?: IOrganizationPosition;

	@ApiProperty({ type: () => String })
	@RelationId((it: ReviewTemplatePosition) => it.organizationPosition)
	@MultiORMColumn({ relationId: true })
	organizationPositionId!: ID;

	/** None for every level of the position. */
	@MultiORMManyToOne(() => EmployeeLevel, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	employeeLevel?: IEmployeeLevel | null;

	@ApiPropertyOptional({ type: () => String })
	@RelationId((it: ReviewTemplatePosition) => it.employeeLevel)
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeLevelId?: ID | null;
}
