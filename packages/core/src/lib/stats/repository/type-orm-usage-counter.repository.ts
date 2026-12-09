import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UsageCounter } from '../usage-counter.entity';

@Injectable()
export class TypeOrmUsageCounterRepository extends Repository<UsageCounter> {
	constructor(@InjectRepository(UsageCounter) readonly repository: Repository<UsageCounter>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
