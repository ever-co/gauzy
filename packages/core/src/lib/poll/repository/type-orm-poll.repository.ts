import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Poll } from '../poll.entity';

@Injectable()
export class TypeOrmPollRepository extends Repository<Poll> {
	constructor(@InjectRepository(Poll) readonly repository: Repository<Poll>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
