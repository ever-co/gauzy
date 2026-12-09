import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { Poll } from '../poll.entity';

export class MikroOrmPollRepository extends MikroOrmBaseEntityRepository<Poll> {}
