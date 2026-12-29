import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LandedCostDocument } from '../landed-cost-document.entity';

@Injectable()
export class TypeOrmLandedCostDocumentRepository extends Repository<LandedCostDocument> {
	constructor(@InjectRepository(LandedCostDocument) readonly repository: Repository<LandedCostDocument>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
