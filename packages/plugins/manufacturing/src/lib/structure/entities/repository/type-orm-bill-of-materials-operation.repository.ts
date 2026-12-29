import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsOperation } from '../bill-of-materials-operation.entity';

@Injectable()
export class TypeOrmBillOfMaterialsOperationRepository extends Repository<BillOfMaterialsOperation> {
	constructor(@InjectRepository(BillOfMaterialsOperation) readonly repository: Repository<BillOfMaterialsOperation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
