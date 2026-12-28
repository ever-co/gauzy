import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { GoalPerformance } from '../goal-performance.entity';

@Injectable()
export class TypeOrmGoalPerformanceRepository extends Repository<GoalPerformance> {
	constructor(@InjectRepository(GoalPerformance) readonly repository: Repository<GoalPerformance>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
