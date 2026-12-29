import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsOutput } from '../bill-of-materials-output.entity';

@Injectable()
export class TypeOrmBillOfMaterialsOutputRepository extends Repository<BillOfMaterialsOutput> {
	constructor(@InjectRepository(BillOfMaterialsOutput) readonly repository: Repository<BillOfMaterialsOutput>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
