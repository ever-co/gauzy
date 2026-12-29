import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HrPositionSkill } from '../entities/hr-position-skill.entity';

@Injectable()
export class TypeOrmHrPositionSkillRepository extends Repository<HrPositionSkill> {
	constructor(@InjectRepository(HrPositionSkill) readonly repository: Repository<HrPositionSkill>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
