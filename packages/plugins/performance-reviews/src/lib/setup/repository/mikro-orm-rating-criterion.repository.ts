import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { RatingCriterion } from '../rating-criterion.entity';

export class MikroOrmRatingCriterionRepository extends MikroOrmBaseEntityRepository<RatingCriterion> {}
