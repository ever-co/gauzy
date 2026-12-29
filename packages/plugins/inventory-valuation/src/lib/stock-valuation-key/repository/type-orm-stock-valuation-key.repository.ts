import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockValuationKey } from '../stock-valuation-key.entity';

@Injectable()
export class TypeOrmStockValuationKeyRepository extends Repository<StockValuationKey> {
	constructor(@InjectRepository(StockValuationKey) readonly repository: Repository<StockValuationKey>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
