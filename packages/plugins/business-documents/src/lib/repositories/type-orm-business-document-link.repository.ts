import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentLink } from '../entities/business-document-link.entity';

@Injectable()
export class TypeOrmBusinessDocumentLinkRepository extends Repository<BusinessDocumentLink> {
	constructor(@InjectRepository(BusinessDocumentLink) readonly repository: Repository<BusinessDocumentLink>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
