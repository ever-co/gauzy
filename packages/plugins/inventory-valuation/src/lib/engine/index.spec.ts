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

	it.each(Object.values(StockValuationMethod))('%s rounds an issue that goes below zero once', (method) => {
		const ledger = new CostingLedger(COSTING_METHODS[method]);
		const standardUnitCost = '0.01';
		ledger.receive('0.5', '0.01', { standardUnitCost });

		// Half a unit is worth 0.005: each half by itself would round to 0.01, and the unit would leave at 0.02.
		const { layers, key } = ledger.issue('1', standardUnitCost);
		expect(layers).toEqual([expect.objectContaining({ quantity: '-1', unitCost: '0.01', value: '-0.01' })]);
		expect(key.uncovered).toEqual([{ outLayerId: 'L2', quantity: '0.5', value: '0' }]);
		ledger.expectToAddUp();

		ledger.receive('0.5', '0.01', { standardUnitCost });
		expect(ledger.key).toMatchObject({ quantity: '0', value: '0', uncovered: [] });
		ledger.expectToAddUp();
	});

	it.each(Object.values(StockValuationMethod))('%s reads figures as the columns hold them', (method) => {
		const { outflow } = COSTING_METHODS[method];
		const options = { decimals: 2, newLayerId: () => 'L1' };
		const row = {
			inLayerId: 'R1',
			remainingQuantity: '4.000000',
			remainingValue: '20.000000',
			unitCost: '5.000000'
		};
		const key = {
			quantity: '4.000000',
			value: '20.000000',
			unitCost: '5.000000',
			openLayers: [row],
			uncovered: []
		};

		const result = outflow(key, { quantity: '6.000000', standardUnitCost: '5.000000' }, options);

		expect(result.layers).toEqual([
			expect.objectContaining({ quantity: '-6', unitCost: '5', value: '-30', keyValueAfter: '-10' })
		]);
		expect(result.consumptions).toEqual([
			{ outLayerId: 'L1', inLayerId: 'R1', quantity: '4', unitCost: '5', value: '20' }
		]);
		expect(result.key).toEqual({
			quantity: '-2',
			value: '-10',
			unitCost: '5',
			openLayers: [],
			uncovered: [{ outLayerId: 'L1', quantity: '2', value: '10' }]
		});
	});
});
