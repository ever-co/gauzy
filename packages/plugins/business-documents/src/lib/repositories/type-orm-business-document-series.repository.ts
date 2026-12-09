import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentSeries } from '../entities/business-document-series.entity';

@Injectable()
export class TypeOrmBusinessDocumentSeriesRepository extends Repository<BusinessDocumentSeries> {
	constructor(@InjectRepository(BusinessDocumentSeries) readonly repository: Repository<BusinessDocumentSeries>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
