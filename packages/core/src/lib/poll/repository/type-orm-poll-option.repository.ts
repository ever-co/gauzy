import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PollOption } from '../poll-option.entity';

@Injectable()
export class TypeOrmPollOptionRepository extends Repository<PollOption> {
	constructor(@InjectRepository(PollOption) readonly repository: Repository<PollOption>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
