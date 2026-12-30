import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockLayerConsumption } from '../stock-layer-consumption.entity';

@Injectable()
export class TypeOrmStockLayerConsumptionRepository extends Repository<StockLayerConsumption> {
	constructor(@InjectRepository(StockLayerConsumption) readonly repository: Repository<StockLayerConsumption>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
