import { GoalPerformance } from './goals/goal-performance.entity';
import { KeyResultMetric } from './goals/key-result-metric.entity';
import { KeyResultRollup } from './goals/key-result-rollup.entity';
import { FocusArea } from './setup/focus-area.entity';
import { RatingCriterion } from './setup/rating-criterion.entity';
import { RatingScale } from './setup/rating-scale.entity';
import { ReviewTemplate } from './templates/review-template.entity';
import { ReviewTemplatePosition } from './templates/review-template-position.entity';

/** The entities of the plugin, registered with both ORMs. */
export const PERFORMANCE_REVIEWS_ENTITIES = [
	FocusArea,
	RatingCriterion,
	RatingScale,
	ReviewTemplate,
	ReviewTemplatePosition,
	GoalPerformance,
	KeyResultRollup,
	KeyResultMetric
];
