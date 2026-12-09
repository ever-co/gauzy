import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentBulkItem } from '../entities/business-document-bulk-item.entity';

@Injectable()
export class TypeOrmBusinessDocumentBulkItemRepository extends Repository<BusinessDocumentBulkItem> {
	constructor(@InjectRepository(BusinessDocumentBulkItem) readonly repository: Repository<BusinessDocumentBulkItem>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
