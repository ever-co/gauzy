import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectProfile } from '../project-profile.entity';

@Injectable()
export class TypeOrmProjectProfileRepository extends Repository<ProjectProfile> {
	constructor(@InjectRepository(ProjectProfile) readonly repository: Repository<ProjectProfile>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
