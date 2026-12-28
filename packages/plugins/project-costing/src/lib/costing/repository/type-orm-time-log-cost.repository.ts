import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeLogCost } from '../time-log-cost.entity';

@Injectable()
export class TypeOrmTimeLogCostRepository extends Repository<TimeLogCost> {
	constructor(@InjectRepository(TimeLogCost) readonly repository: Repository<TimeLogCost>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
