import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsDefault } from '../bill-of-materials-default.entity';

@Injectable()
export class TypeOrmBillOfMaterialsDefaultRepository extends Repository<BillOfMaterialsDefault> {
	constructor(@InjectRepository(BillOfMaterialsDefault) readonly repository: Repository<BillOfMaterialsDefault>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
