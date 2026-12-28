import {
	MikroOrmGoalPerformanceRepository,
	MikroOrmKeyResultMetricRepository,
	MikroOrmKeyResultRollupRepository,
	TypeOrmGoalPerformanceRepository,
	TypeOrmKeyResultMetricRepository,
	TypeOrmKeyResultRollupRepository
} from './goals/repository';
import {
	MikroOrmFocusAreaRepository,
	MikroOrmRatingCriterionRepository,
	MikroOrmRatingScaleRepository,
	TypeOrmFocusAreaRepository,
	TypeOrmRatingCriterionRepository,
	TypeOrmRatingScaleRepository
} from './setup/repository';
import {
	MikroOrmReviewTemplatePositionRepository,
	MikroOrmReviewTemplateRepository,
	TypeOrmReviewTemplatePositionRepository,
	TypeOrmReviewTemplateRepository
} from './templates/repository';

/** The repositories of the plugin, one per entity and ORM. */
export const PERFORMANCE_REVIEWS_REPOSITORIES = [
	TypeOrmFocusAreaRepository,
	MikroOrmFocusAreaRepository,
	TypeOrmRatingCriterionRepository,
	MikroOrmRatingCriterionRepository,
	TypeOrmRatingScaleRepository,
	MikroOrmRatingScaleRepository,
	TypeOrmReviewTemplateRepository,
	MikroOrmReviewTemplateRepository,
	TypeOrmReviewTemplatePositionRepository,
	MikroOrmReviewTemplatePositionRepository,
	TypeOrmGoalPerformanceRepository,
	MikroOrmGoalPerformanceRepository,
	TypeOrmKeyResultRollupRepository,
	MikroOrmKeyResultRollupRepository,
	TypeOrmKeyResultMetricRepository,
	MikroOrmKeyResultMetricRepository
] as const;
