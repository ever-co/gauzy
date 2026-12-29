import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StockIntegrityFinding } from '../stock-integrity-finding.entity';

@Injectable()
export class TypeOrmStockIntegrityFindingRepository extends Repository<StockIntegrityFinding> {
	constructor(@InjectRepository(StockIntegrityFinding) readonly repository: Repository<StockIntegrityFinding>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
