import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocument } from '../entities/business-document.entity';

@Injectable()
export class TypeOrmBusinessDocumentRepository extends Repository<BusinessDocument> {
	constructor(@InjectRepository(BusinessDocument) readonly repository: Repository<BusinessDocument>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
