import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsLine } from '../bill-of-materials-line.entity';

@Injectable()
export class TypeOrmBillOfMaterialsLineRepository extends Repository<BillOfMaterialsLine> {
	constructor(@InjectRepository(BillOfMaterialsLine) readonly repository: Repository<BillOfMaterialsLine>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
