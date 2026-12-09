import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { UsageCounter } from '../usage-counter.entity';

export class MikroOrmUsageCounterRepository extends MikroOrmBaseEntityRepository<UsageCounter> {}
