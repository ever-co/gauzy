import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { StockValuationPolicy } from '../stock-valuation-policy.entity';

export class MikroOrmStockValuationPolicyRepository extends MikroOrmBaseEntityRepository<StockValuationPolicy> {}
