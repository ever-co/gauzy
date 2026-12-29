import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { StockClosingBalance } from '../stock-closing-balance.entity';

export class MikroOrmStockClosingBalanceRepository extends MikroOrmBaseEntityRepository<StockClosingBalance> {}
