import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RoutingOperation } from '../routing-operation.entity';

@Injectable()
export class TypeOrmRoutingOperationRepository extends Repository<RoutingOperation> {
	constructor(@InjectRepository(RoutingOperation) readonly repository: Repository<RoutingOperation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
