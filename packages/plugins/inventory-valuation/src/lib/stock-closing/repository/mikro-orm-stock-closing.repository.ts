import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { StockClosing } from '../stock-closing.entity';

export class MikroOrmStockClosingRepository extends MikroOrmBaseEntityRepository<StockClosing> {}
