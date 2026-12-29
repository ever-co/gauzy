import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FiscalYear } from '../fiscal-year.entity';

@Injectable()
export class TypeOrmFiscalYearRepository extends Repository<FiscalYear> {
	constructor(@InjectRepository(FiscalYear) readonly repository: Repository<FiscalYear>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
