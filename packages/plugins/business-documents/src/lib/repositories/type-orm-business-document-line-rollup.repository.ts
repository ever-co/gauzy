import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BusinessDocumentLineRollup } from '../entities/business-document-line-rollup.entity';

@Injectable()
export class TypeOrmBusinessDocumentLineRollupRepository extends Repository<BusinessDocumentLineRollup> {
	constructor(
		@InjectRepository(BusinessDocumentLineRollup) readonly repository: Repository<BusinessDocumentLineRollup>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
