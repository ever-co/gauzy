import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { RateCard } from '../rate-card.entity';

export class MikroOrmRateCardRepository extends MikroOrmBaseEntityRepository<RateCard> {}
