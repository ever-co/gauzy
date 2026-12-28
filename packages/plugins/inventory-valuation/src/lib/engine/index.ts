import { StockValuationMethod } from '@gauzy/contracts';
import { ICostingMethod } from './costing.types';
import { fifo } from './fifo';
import { lifo } from './lifo';
import { movingAverage } from './moving-average';
import { standardCost } from './standard-cost';

/** The costing method behind each valuation method. */
export const COSTING_METHODS: Readonly<Record<StockValuationMethod, ICostingMethod>> = {
	[StockValuationMethod.FIFO]: fifo,
	[StockValuationMethod.MOVING_AVERAGE]: movingAverage,
	[StockValuationMethod.STANDARD]: standardCost,
	[StockValuationMethod.LIFO]: lifo
};

export * from './cost-source';
export * from './costing.types';
