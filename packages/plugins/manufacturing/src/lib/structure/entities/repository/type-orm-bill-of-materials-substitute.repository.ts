import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsSubstitute } from '../bill-of-materials-substitute.entity';

@Injectable()
export class TypeOrmBillOfMaterialsSubstituteRepository extends Repository<BillOfMaterialsSubstitute> {
	constructor(
		@InjectRepository(BillOfMaterialsSubstitute) readonly repository: Repository<BillOfMaterialsSubstitute>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
