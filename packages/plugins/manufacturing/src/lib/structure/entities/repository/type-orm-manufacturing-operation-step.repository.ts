import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ManufacturingOperationStep } from '../manufacturing-operation-step.entity';

@Injectable()
export class TypeOrmManufacturingOperationStepRepository extends Repository<ManufacturingOperationStep> {
	constructor(
		@InjectRepository(ManufacturingOperationStep) readonly repository: Repository<ManufacturingOperationStep>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
