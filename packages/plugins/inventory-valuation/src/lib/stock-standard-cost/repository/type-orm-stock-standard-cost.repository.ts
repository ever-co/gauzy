import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockStandardCost } from '../stock-standard-cost.entity';

@Injectable()
export class TypeOrmStockStandardCostRepository extends Repository<StockStandardCost> {
	constructor(@InjectRepository(StockStandardCost) readonly repository: Repository<StockStandardCost>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
