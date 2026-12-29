import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LandedCostAllocation } from '../landed-cost-allocation.entity';

@Injectable()
export class TypeOrmLandedCostAllocationRepository extends Repository<LandedCostAllocation> {
	constructor(@InjectRepository(LandedCostAllocation) readonly repository: Repository<LandedCostAllocation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
