import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { RatingScale } from '../rating-scale.entity';

export class MikroOrmRatingScaleRepository extends MikroOrmBaseEntityRepository<RatingScale> {}
