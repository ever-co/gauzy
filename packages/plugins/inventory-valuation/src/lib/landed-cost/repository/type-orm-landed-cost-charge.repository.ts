import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LandedCostCharge } from '../landed-cost-charge.entity';

@Injectable()
export class TypeOrmLandedCostChargeRepository extends Repository<LandedCostCharge> {
	constructor(@InjectRepository(LandedCostCharge) readonly repository: Repository<LandedCostCharge>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
