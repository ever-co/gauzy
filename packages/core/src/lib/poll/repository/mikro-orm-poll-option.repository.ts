import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { PollOption } from '../poll-option.entity';

export class MikroOrmPollOptionRepository extends MikroOrmBaseEntityRepository<PollOption> {}
