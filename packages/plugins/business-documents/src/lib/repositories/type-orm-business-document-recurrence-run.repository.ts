import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentRecurrenceRun } from '../entities/business-document-recurrence-run.entity';

@Injectable()
export class TypeOrmBusinessDocumentRecurrenceRunRepository extends Repository<BusinessDocumentRecurrenceRun> {
	constructor(
		@InjectRepository(BusinessDocumentRecurrenceRun) readonly repository: Repository<BusinessDocumentRecurrenceRun>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
