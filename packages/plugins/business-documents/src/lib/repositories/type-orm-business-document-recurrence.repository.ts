import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentRecurrence } from '../entities/business-document-recurrence.entity';

@Injectable()
export class TypeOrmBusinessDocumentRecurrenceRepository extends Repository<BusinessDocumentRecurrence> {
	constructor(
		@InjectRepository(BusinessDocumentRecurrence) readonly repository: Repository<BusinessDocumentRecurrence>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
