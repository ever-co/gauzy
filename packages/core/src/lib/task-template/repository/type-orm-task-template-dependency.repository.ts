import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TaskTemplateDependency } from '../task-template-dependency.entity';

@Injectable()
export class TypeOrmTaskTemplateDependencyRepository extends Repository<TaskTemplateDependency> {
	constructor(@InjectRepository(TaskTemplateDependency) readonly repository: Repository<TaskTemplateDependency>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
