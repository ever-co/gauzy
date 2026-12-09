import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentChangeSet } from '../entities/business-document-change-set.entity';

@Injectable()
export class TypeOrmBusinessDocumentChangeSetRepository extends Repository<BusinessDocumentChangeSet> {
	constructor(
		@InjectRepository(BusinessDocumentChangeSet) readonly repository: Repository<BusinessDocumentChangeSet>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
