import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TaskTemplateTask } from '../task-template-task.entity';

@Injectable()
export class TypeOrmTaskTemplateTaskRepository extends Repository<TaskTemplateTask> {
	constructor(@InjectRepository(TaskTemplateTask) readonly repository: Repository<TaskTemplateTask>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
