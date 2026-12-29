import { Injectable } from '@nestjs/common';
import { ID, IPerformanceScope } from '@gauzy/contracts';
import { PerformanceCrudService } from '../performance-crud.service';
import { MikroOrmReviewTemplateRepository } from './repository/mikro-orm-review-template.repository';
import { TypeOrmReviewTemplateRepository } from './repository/type-orm-review-template.repository';
import { ReviewTemplate } from './review-template.entity';

/** Keeps the review templates of an organization, and tells which of them use a record of the setup. */
@Injectable()
export class ReviewTemplateService extends PerformanceCrudService<ReviewTemplate> {
	constructor(
		readonly typeOrmReviewTemplateRepository: TypeOrmReviewTemplateRepository,
		readonly mikroOrmReviewTemplateRepository: MikroOrmReviewTemplateRepository
	) {
		super(typeOrmReviewTemplateRepository, mikroOrmReviewTemplateRepository);
	}

	countWithFocusArea(focusAreaId: ID, scope: IPerformanceScope): Promise<number> {
		return this.countWhere(scope, (template) =>
			template.focusAreas.some((entry) => entry.focusAreaId === focusAreaId)
		);
	}

	countWithCriterion(criterionId: ID, scope: IPerformanceScope): Promise<number> {
		return this.countWhere(scope, (template) =>
			[...template.selfCriteria, ...template.reviewerCriteria].some((entry) => entry.criterionId === criterionId)
		);
	}

	countWithScale(scaleId: ID, scope: IPerformanceScope): Promise<number> {
		return this.countWhere(scope, (template) => template.scaleId === scaleId);
	}

	/** An organization has a handful of templates, and three databases search a JSON list in three ways. */
	private async countWhere(
		{ organizationId }: IPerformanceScope,
		uses: (template: ReviewTemplate) => boolean
	): Promise<number> {
		const templates = await this.find({ where: { organizationId } });
		return templates.filter(uses).length;
	}
}
