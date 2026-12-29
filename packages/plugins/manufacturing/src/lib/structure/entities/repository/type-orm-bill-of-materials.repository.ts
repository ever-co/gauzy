import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterials } from '../bill-of-materials.entity';

@Injectable()
export class TypeOrmBillOfMaterialsRepository extends Repository<BillOfMaterials> {
	constructor(@InjectRepository(BillOfMaterials) readonly repository: Repository<BillOfMaterials>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
