import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockValueReset } from '../stock-value-reset.entity';

@Injectable()
export class TypeOrmStockValueResetRepository extends Repository<StockValueReset> {
	constructor(@InjectRepository(StockValueReset) readonly repository: Repository<StockValueReset>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
