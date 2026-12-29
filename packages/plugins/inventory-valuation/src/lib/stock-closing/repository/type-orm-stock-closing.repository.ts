import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockClosing } from '../stock-closing.entity';

@Injectable()
export class TypeOrmStockClosingRepository extends Repository<StockClosing> {
	constructor(@InjectRepository(StockClosing) readonly repository: Repository<StockClosing>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
