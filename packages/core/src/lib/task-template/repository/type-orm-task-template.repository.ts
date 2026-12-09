import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TaskTemplate } from '../task-template.entity';

@Injectable()
export class TypeOrmTaskTemplateRepository extends Repository<TaskTemplate> {
	constructor(@InjectRepository(TaskTemplate) readonly repository: Repository<TaskTemplate>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
