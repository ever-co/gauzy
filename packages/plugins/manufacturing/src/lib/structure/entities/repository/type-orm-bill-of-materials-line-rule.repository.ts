import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillOfMaterialsLineRule } from '../bill-of-materials-line-rule.entity';

@Injectable()
export class TypeOrmBillOfMaterialsLineRuleRepository extends Repository<BillOfMaterialsLineRule> {
	constructor(@InjectRepository(BillOfMaterialsLineRule) readonly repository: Repository<BillOfMaterialsLineRule>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
