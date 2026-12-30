// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { StockCorrectionCause, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { fifo } from './fifo';
import { CostingLedger, SEEDS, decimalsOf, movementsFrom } from './testing/costing-ledger';
import { expectLayerCosting } from './testing/layer-model';

const { MOVEMENT, CORRECTION, ROUNDING } = StockValuationLayerKind;

describe('first in, first out', () => {
	it('costs 15 units at 80.00 after receipts of 10 at 5.00 and 10 at 6.00', () => {
		const ledger = new CostingLedger(fifo);
		ledger.receive('10', '5.00');
		ledger.receive('10', '6.00');

		const { layers, consumptions, key } = ledger.issue('15');

		expect(layers).toEqual([
			{
				id: 'L3',
				kind: MOVEMENT,
				quantity: '-15',
				unitCost: '5.333333',
				value: '-80',
				keyValueAfter: '30',
				keyUnitCostAfter: '6',
				costOrigin: StockCostOrigin.CONSUMED_LAYERS
			}
		]);
		expect(consumptions).toEqual([
			{ outLayerId: 'L3', inLayerId: 'L1', quantity: '10', unitCost: '5', value: '50' },
			{ outLayerId: 'L3', inLayerId: 'L2', quantity: '5', unitCost: '6', value: '30' }
		]);
		expect(key).toMatchObject({ quantity: '5', value: '30', unitCost: '6' });
	});

	it('leaves 5 of a receipt of 10 open after an issue of 5, and the receipt layer as it was written', () => {
		const ledger = new CostingLedger(fifo);
		const [receipt] = ledger.receive('10', '5.00').layers;
		const asWritten = { ...receipt };

		const { remaining } = ledger.issue('5');

		expect(remaining).toEqual([{ inLayerId: 'L1', remainingQuantity: '5', remainingValue: '25', unitCost: '5' }]);
		expect(ledger.layers[0]).toEqual(asWritten);
	});

	it('answers an emptied row, so it can be written, but keeps it out of the open layers', () => {
		const ledger = new CostingLedger(fifo);
		ledger.receive('10', '5.00');

		const { remaining, key } = ledger.issue('10');

		expect(remaining).toEqual([{ inLayerId: 'L1', remainingQuantity: '0', remainingValue: '0', unitCost: '5' }]);
		expect(key).toEqual({ quantity: '0', value: '0', unitCost: '5', openLayers: [], uncovered: [] });
	});

	describe('rounding', () => {
		it('books the cent that three issues of 3.333333 leave behind on a rounding layer', () => {
			const ledger = new CostingLedger(fifo);
			ledger.receive('3', '3.333333');
			ledger.issue('1');
			ledger.issue('1');
			ledger.issue('1');

			expect(ledger.rows).toEqual([
				[MOVEMENT, '3', '3.333333', '10'],
				[MOVEMENT, '-1', '3.333333', '-3.33'],
				[MOVEMENT, '-1', '3.333333', '-3.33'],
				[ROUNDING, '0', '0', '-0.01'],
				[MOVEMENT, '-1', '3.333333', '-3.33']
			]);
			expect(ledger.key.value).toBe('0');
			ledger.expectToAddUp();
		});

		it('keeps stock that costs less than a minor unit at its real value while it is sold one by one', () => {
			const ledger = new CostingLedger(fifo);
			ledger.receive('1000', '0.004');

			for (let sold = 0; sold < 750; sold++) {
				ledger.issue('1');
			}

			expect(ledger.key).toMatchObject({ quantity: '250', value: '1' });
			ledger.expectToAddUp();
		});

		it('rounds to whole units in a currency without decimals', () => {
			const ledger = new CostingLedger(fifo, 0);
			ledger.receive('3', '33.5');
			ledger.issue('1');

			expect(ledger.rows).toEqual([
				[MOVEMENT, '3', '33.5', '101'],
				[MOVEMENT, '-1', '33.5', '-34']
			]);
		});

		it('keeps the exact value a transfer carried over, and books what six decimals cannot express when it leaves', () => {
			const ledger = new CostingLedger(fifo);
			ledger.receive('30000', '1.066667', { value: '32000' });
			ledger.issue('30000');

			expect(ledger.rows).toEqual([
				[MOVEMENT, '30000', '1.066667', '32000'],
				[MOVEMENT, '-30000', '1.066667', '-32000.01'],
				[ROUNDING, '0', '0', '0.01']
			]);
			ledger.expectToAddUp();
		});
	});

	describe('below zero', () => {
		it('values the uncovered part at the last known cost, and the covering receipt settles the difference', () => {
			const ledger = new CostingLedger(fifo);
			ledger.receive('10', '5.00');

			const issue = ledger.issue('15');
			expect(issue.layers).toEqual([
				expect.objectContaining({ value: '-75', costOrigin: StockCostOrigin.LAST_KNOWN_COST })
			]);
			expect(issue.key).toEqual({
				quantity: '-5',
				value: '-25',
				unitCost: '5',
				openLayers: [],
				uncovered: [{ outLayerId: 'L2', quantity: '5', value: '25' }]
			});

			const receipt = ledger.receive('10', '6.00');
			expect(receipt.layers[1]).toMatchObject({
				kind: CORRECTION,
				quantity: '0',
				value: '-5',
				keyValueAfter: '30',
				correctsLayerId: 'L2',
				cause: StockCorrectionCause.NEGATIVE_SETTLED
			});
			expect(receipt.consumptions).toEqual([
				{ outLayerId: 'L2', inLayerId: 'L3', quantity: '5', unitCost: '6', value: '30' }
			]);
			expect(receipt.key).toMatchObject({ quantity: '5', value: '30', unitCost: '6', uncovered: [] });
			ledger.expectToAddUp();
		});

		it('settles the oldest outflow first and keeps the rest waiting', () => {
			const ledger = new CostingLedger(fifo, 2, { unitCost: '5' });
			ledger.issue('4');
			ledger.issue('4');

			const { key, layers } = ledger.receive('6', '5.50');

			expect(layers.map(({ value, correctsLayerId }) => [value, correctsLayerId])).toEqual([
				['33', undefined],
				['-2', 'L1'],
				['-1', 'L2']
			]);
			expect(key).toEqual({
				quantity: '-2',
				value: '-10',
				unitCost: '5.5',
				openLayers: [],
				uncovered: [{ outLayerId: 'L2', quantity: '2', value: '10' }]
			});
			ledger.expectToAddUp();
		});

		it('appends no correction when the receipt costs what the outflow was valued at', () => {
			const ledger = new CostingLedger(fifo, 2, { unitCost: '5' });
			ledger.issue('4');

			const { layers, consumptions } = ledger.receive('4', '5');

			expect(layers).toHaveLength(1);
			expect(consumptions).toHaveLength(1);
		});
	});

	it('refuses a quantity that is not above zero and a negative cost', () => {
		const ledger = new CostingLedger(fifo);

		expect(() => ledger.issue('0')).toThrow('STOCK_COSTING_INVALID_QUANTITY');
		expect(() => ledger.receive('-1', '5')).toThrow('STOCK_COSTING_INVALID_QUANTITY');
		expect(() => ledger.receive('1', '-5')).toThrow('STOCK_COSTING_NEGATIVE_COST');
	});

	it.each(SEEDS)('adds up and consumes the oldest receipts over generated movements (seed %i)', (seed) => {
		expectLayerCosting(new CostingLedger(fifo, decimalsOf(seed)), movementsFrom(seed), 'oldest');
	});
});
