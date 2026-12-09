import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentTotals } from '../entities/business-document-totals.entity';

@Injectable()
export class TypeOrmBusinessDocumentTotalsRepository extends Repository<BusinessDocumentTotals> {
	constructor(@InjectRepository(BusinessDocumentTotals) readonly repository: Repository<BusinessDocumentTotals>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
