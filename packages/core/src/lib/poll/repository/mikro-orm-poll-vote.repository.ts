import { MikroOrmBaseEntityRepository } from '../../core/repository/mikro-orm-base-entity.repository';
import { PollVote } from '../poll-vote.entity';

export class MikroOrmPollVoteRepository extends MikroOrmBaseEntityRepository<PollVote> {}
