import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeOffAccrualLine } from '../time-off-accrual-line.entity';

@Injectable()
export class TypeOrmTimeOffAccrualLineRepository extends Repository<TimeOffAccrualLine> {
	constructor(@InjectRepository(TimeOffAccrualLine) readonly repository: Repository<TimeOffAccrualLine>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
