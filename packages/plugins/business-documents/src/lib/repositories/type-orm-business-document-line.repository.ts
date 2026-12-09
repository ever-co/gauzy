import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentLine } from '../entities/business-document-line.entity';

@Injectable()
export class TypeOrmBusinessDocumentLineRepository extends Repository<BusinessDocumentLine> {
	constructor(@InjectRepository(BusinessDocumentLine) readonly repository: Repository<BusinessDocumentLine>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
