import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { WorkActivityType } from '../work-activity-type.entity';

@Injectable()
export class TypeOrmWorkActivityTypeRepository extends Repository<WorkActivityType> {
	constructor(@InjectRepository(WorkActivityType) readonly repository: Repository<WorkActivityType>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
