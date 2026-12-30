import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FiscalPeriod } from '../fiscal-period.entity';

@Injectable()
export class TypeOrmFiscalPeriodRepository extends Repository<FiscalPeriod> {
	constructor(@InjectRepository(FiscalPeriod) readonly repository: Repository<FiscalPeriod>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
