import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { StockIntegrityFinding } from '../stock-integrity-finding.entity';

export class MikroOrmStockIntegrityFindingRepository extends MikroOrmBaseEntityRepository<StockIntegrityFinding> {}
