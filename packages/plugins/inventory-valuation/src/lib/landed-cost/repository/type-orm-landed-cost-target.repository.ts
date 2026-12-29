import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LandedCostTarget } from '../landed-cost-target.entity';

@Injectable()
export class TypeOrmLandedCostTargetRepository extends Repository<LandedCostTarget> {
	constructor(@InjectRepository(LandedCostTarget) readonly repository: Repository<LandedCostTarget>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
