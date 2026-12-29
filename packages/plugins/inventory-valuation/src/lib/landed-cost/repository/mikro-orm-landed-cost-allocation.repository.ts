import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { LandedCostAllocation } from '../landed-cost-allocation.entity';

export class MikroOrmLandedCostAllocationRepository extends MikroOrmBaseEntityRepository<LandedCostAllocation> {}
