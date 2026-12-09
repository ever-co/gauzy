import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OfflineOperation } from '../offline-operation.entity';

@Injectable()
export class TypeOrmOfflineOperationRepository extends Repository<OfflineOperation> {
	constructor(@InjectRepository(OfflineOperation) readonly repository: Repository<OfflineOperation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
