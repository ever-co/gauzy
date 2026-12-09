import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PollVote } from '../poll-vote.entity';

@Injectable()
export class TypeOrmPollVoteRepository extends Repository<PollVote> {
	constructor(@InjectRepository(PollVote) readonly repository: Repository<PollVote>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
