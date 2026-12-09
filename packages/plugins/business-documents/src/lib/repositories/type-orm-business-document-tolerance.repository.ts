import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentTolerance } from '../entities/business-document-tolerance.entity';

@Injectable()
export class TypeOrmBusinessDocumentToleranceRepository extends Repository<BusinessDocumentTolerance> {
	constructor(
		@InjectRepository(BusinessDocumentTolerance) readonly repository: Repository<BusinessDocumentTolerance>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
