import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockClosingBalance } from '../stock-closing-balance.entity';

@Injectable()
export class TypeOrmStockClosingBalanceRepository extends Repository<StockClosingBalance> {
	constructor(@InjectRepository(StockClosingBalance) readonly repository: Repository<StockClosingBalance>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
