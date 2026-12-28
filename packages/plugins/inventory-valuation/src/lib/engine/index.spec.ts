// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { StockValuationMethod } from '@gauzy/contracts';
import { COSTING_METHODS } from './index';
import { CostingLedger } from './testing/costing-ledger';

describe('the costing methods', () => {
	it.each([
		[StockValuationMethod.FIFO, '-50'],
		[StockValuationMethod.MOVING_AVERAGE, '-60'],
		[StockValuationMethod.LIFO, '-70'],
		[StockValuationMethod.STANDARD, '-80']
	])('%s values 10 units of receipts at 5.00 and 7.00, standard 8.00, at %s', (method, value) => {
		const ledger = new CostingLedger(COSTING_METHODS[method]);
		ledger.receive('10', '5.00', { standardUnitCost: '8.00' });
		ledger.receive('10', '7.00', { standardUnitCost: '8.00' });

		expect(ledger.issue('10', '8.00').layers[0].value).toBe(value);
	});
});
