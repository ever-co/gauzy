import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ManufacturingOperation } from '../manufacturing-operation.entity';

@Injectable()
export class TypeOrmManufacturingOperationRepository extends Repository<ManufacturingOperation> {
	constructor(@InjectRepository(ManufacturingOperation) readonly repository: Repository<ManufacturingOperation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
