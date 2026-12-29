import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockValuationLayer } from '../stock-valuation-layer.entity';

@Injectable()
export class TypeOrmStockValuationLayerRepository extends Repository<StockValuationLayer> {
	constructor(@InjectRepository(StockValuationLayer) readonly repository: Repository<StockValuationLayer>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
