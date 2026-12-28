import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectType } from '../project-type.entity';

@Injectable()
export class TypeOrmProjectTypeRepository extends Repository<ProjectType> {
	constructor(@InjectRepository(ProjectType) readonly repository: Repository<ProjectType>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
