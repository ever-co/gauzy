import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockValuationPolicy } from '../stock-valuation-policy.entity';

@Injectable()
export class TypeOrmStockValuationPolicyRepository extends Repository<StockValuationPolicy> {
	constructor(@InjectRepository(StockValuationPolicy) readonly repository: Repository<StockValuationPolicy>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
