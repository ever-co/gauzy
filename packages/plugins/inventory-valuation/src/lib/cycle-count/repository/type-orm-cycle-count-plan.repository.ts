import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CycleCountPlan } from '../cycle-count-plan.entity';

@Injectable()
export class TypeOrmCycleCountPlanRepository extends Repository<CycleCountPlan> {
	constructor(@InjectRepository(CycleCountPlan) readonly repository: Repository<CycleCountPlan>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
