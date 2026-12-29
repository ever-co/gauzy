import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockLayerRemaining } from '../stock-layer-remaining.entity';

@Injectable()
export class TypeOrmStockLayerRemainingRepository extends Repository<StockLayerRemaining> {
	constructor(@InjectRepository(StockLayerRemaining) readonly repository: Repository<StockLayerRemaining>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
