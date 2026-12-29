import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CycleCountClassAssignment } from '../cycle-count-class.entity';

@Injectable()
export class TypeOrmCycleCountClassAssignmentRepository extends Repository<CycleCountClassAssignment> {
	constructor(
		@InjectRepository(CycleCountClassAssignment) readonly repository: Repository<CycleCountClassAssignment>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
