import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimesheetPortion } from '../timesheet-portion.entity';

@Injectable()
export class TypeOrmTimesheetPortionRepository extends Repository<TimesheetPortion> {
	constructor(@InjectRepository(TimesheetPortion) readonly repository: Repository<TimesheetPortion>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
