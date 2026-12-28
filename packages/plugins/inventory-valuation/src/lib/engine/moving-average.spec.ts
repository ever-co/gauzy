// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { movingAverage } from './moving-average';
import { CostingLedger, SEEDS, decimalsOf, movementsFrom } from './testing/costing-ledger';

const { MOVEMENT, CORRECTION, ROUNDING } = StockValuationLayerKind;

describe('moving average', () => {
	it('costs 6.00 after 10 at 5.00 and 10 at 7.00, and values the next issue at it', () => {
		const ledger = new CostingLedger(movingAverage);
		ledger.receive('10', '5.00');
		expect(ledger.receive('10', '7.00').key.unitCost).toBe('6');

		const { layers, consumptions, key } = ledger.issue('15');

		expect(layers).toEqual([
			expect.objectContaining({ unitCost: '6', value: '-90', costOrigin: StockCostOrigin.KEY_COST })
		]);
		expect(consumptions.map(({ inLayerId, quantity, value }) => [inLayerId, quantity, value])).toEqual([
			['L1', '10', '60'],
			['L2', '5', '30']
		]);
		expect(key).toMatchObject({ quantity: '5', value: '30', unitCost: '6' });
		ledger.expectToAddUp();
	});

	it('takes the quantity from the key, so a part of the stock averages on its own', () => {
		const ledger = new CostingLedger(movingAverage);
		ledger.receive('5', '5.00');

		expect(ledger.receive('5', '9.00').key).toMatchObject({ quantity: '10', value: '70', unitCost: '7' });
	});

	it('keeps the full cost of the first receipt, which its rounded value could not give back', () => {
		const ledger = new CostingLedger(movingAverage);

		expect(ledger.receive('7', '1.234567').key).toMatchObject({ value: '8.64', unitCost: '1.234567' });
	});

	it('writes what a six-decimal cost cannot express of a large value to a rounding layer', () => {
		const ledger = new CostingLedger(movingAverage);
		ledger.receive('3000000', '0.333333', { value: '1000000' });
		ledger.issue('1');

		expect(ledger.rows).toEqual([
			[MOVEMENT, '3000000', '0.333333', '1000000'],
			[MOVEMENT, '-1', '0.333333', '-0.33'],
			[ROUNDING, '0', '0', '-1']
		]);
		expect(ledger.key.value).toBe('999998.67');
		ledger.expectToAddUp();
	});

	it('leaves a difference that rounding cannot explain in the value instead of booking it as rounding', () => {
		// The level was changed outside the ledger: 12 on hand where the layers know 10.
		const openLayers = [{ inLayerId: 'R1', remainingQuantity: '10', remainingValue: '60', unitCost: '6' }];
		const key = { quantity: '12', value: '60', unitCost: '6', openLayers, uncovered: [] };
		const options = { decimals: 2, newLayerId: () => 'L1' };

		const { layers, key: after } = movingAverage.outflow(key, { quantity: '1' }, options);

		expect(layers.map(({ kind }) => kind)).toEqual([MOVEMENT]);
		expect(after).toMatchObject({ quantity: '11', value: '54', unitCost: '6' });
	});

	it('values an outflow below zero at the last known cost and settles it from the next receipt', () => {
		const ledger = new CostingLedger(movingAverage);
		ledger.receive('10', '5.00');

		const [issue] = ledger.issue('15').layers;
		expect(issue).toMatchObject({ value: '-75', costOrigin: StockCostOrigin.LAST_KNOWN_COST });

		const { layers, key } = ledger.receive('10', '6.00');
		expect(layers[1]).toMatchObject({ kind: CORRECTION, value: '-5', correctsLayerId: issue.id });
		expect(key).toMatchObject({ quantity: '5', value: '30', unitCost: '6', uncovered: [] });
		ledger.expectToAddUp();
	});

	it.each(SEEDS)('adds up and keeps the value at quantity times cost over generated movements (seed %i)', (seed) => {
		const ledger = new CostingLedger(movingAverage, decimalsOf(seed));
		const minorUnit = 10 ** -ledger.decimals;

		for (const { direction, quantity, unitCost } of movementsFrom(seed)) {
			const before = ledger.key;

			if (direction === 'IN') {
				ledger.receive(quantity, unitCost);
			} else {
				const [issue] = ledger.issue(quantity).layers;
				expect(issue.unitCost).toBe(before.unitCost);
				const worth = Number(quantity) * Number(issue.unitCost);
				expect(Math.abs(Number(issue.value) + worth)).toBeLessThanOrEqual(minorUnit * 0.5 + 1e-9);
				expect(ledger.key.unitCost).toBe(before.unitCost);
			}

			ledger.expectToAddUp();

			const { quantity: onHand, value, unitCost: cost } = ledger.key;
			if (Number(onHand) >= 0) {
				const limit = minorUnit * 0.5 + Number(onHand) * 1e-6;
				expect(Math.abs(Number(value) - Number(onHand) * Number(cost))).toBeLessThanOrEqual(limit + 1e-9);
			}
		}
	});
});
