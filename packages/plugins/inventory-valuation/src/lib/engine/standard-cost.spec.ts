// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { standardCost } from './standard-cost';
import { CostingLedger, SEEDS, decimalsOf, movementsFrom } from './testing/costing-ledger';

const { MOVEMENT, CORRECTION, PRICE_VARIANCE, ROUNDING } = StockValuationLayerKind;

describe('standard cost', () => {
	it('raises stock by the standard and moves the rest of the actual cost to a price variance layer', () => {
		const ledger = new CostingLedger(standardCost);

		const { layers, remaining, key } = ledger.receive('10', '10.40', { standardUnitCost: '10.00' });

		expect(ledger.rows).toEqual([
			[MOVEMENT, '10', '10.4', '104'],
			[PRICE_VARIANCE, '0', '0', '-4']
		]);
		expect(layers[1]).toMatchObject({ standardUnitCost: '10', costOrigin: StockCostOrigin.STANDARD });
		expect(remaining).toEqual([
			{ inLayerId: 'L1', remainingQuantity: '10', remainingValue: '100', unitCost: '10' }
		]);
		expect(key).toMatchObject({ quantity: '10', value: '100', unitCost: '10' });
		ledger.expectToAddUp();
	});

	it('writes a favorable variance the other way round, and none when the actual cost is the standard', () => {
		const ledger = new CostingLedger(standardCost);

		expect(ledger.receive('10', '9.50', { standardUnitCost: '10' }).layers[1].value).toBe('5');
		expect(ledger.receive('10', '10', { standardUnitCost: '10' }).layers).toHaveLength(1);
	});

	it('values outflows at the standard, below zero too', () => {
		const ledger = new CostingLedger(standardCost);
		ledger.receive('10', '10.40', { standardUnitCost: '10' });

		const { layers, key } = ledger.issue('12', '10');

		expect(layers).toEqual([
			expect.objectContaining({ unitCost: '10', value: '-120', costOrigin: StockCostOrigin.STANDARD })
		]);
		expect(key).toMatchObject({ quantity: '-2', value: '-20', unitCost: '10' });
	});

	it('settles an outflow below zero at the standard of the covering receipt', () => {
		const ledger = new CostingLedger(standardCost);
		ledger.issue('5', '10');
		ledger.receive('8', '12.50', { standardUnitCost: '12' });

		expect(ledger.rows.slice(1)).toEqual([
			[MOVEMENT, '8', '12.5', '100'],
			[PRICE_VARIANCE, '0', '0', '-4'],
			[CORRECTION, '0', '0', '-10']
		]);
		expect(ledger.key).toMatchObject({ quantity: '3', value: '36', unitCost: '12' });
		ledger.expectToAddUp();
	});

	it('keeps small receipts together worth their whole quantity at the standard', () => {
		const ledger = new CostingLedger(standardCost);
		ledger.receive('1', '3.333333', { standardUnitCost: '3.333333' });
		ledger.receive('1', '3.333333', { standardUnitCost: '3.333333' });

		expect(ledger.rows[2]).toEqual([ROUNDING, '0', '0', '0.01']);
		expect(ledger.key.value).toBe('6.67');
		ledger.expectToAddUp();
	});

	it('leaves the effect of a changed standard to its revaluation', () => {
		const ledger = new CostingLedger(standardCost);
		ledger.receive('10', '10', { standardUnitCost: '10' });

		const { layers, key } = ledger.issue('1', '12');

		expect(layers.map(({ kind, value }) => [kind, value])).toEqual([[MOVEMENT, '-12']]);
		expect(key).toMatchObject({ quantity: '9', value: '88', unitCost: '12' });
	});

	it('does not take a small effect of a changed standard for rounding', () => {
		const ledger = new CostingLedger(standardCost);
		ledger.receive('1', '1.01', { standardUnitCost: '1.01' });

		// The first unit still carries 0.01 more than the new standard, until the revaluation takes it.
		expect(ledger.receive('1', '1', { standardUnitCost: '1' }).key.value).toBe('2.01');
		expect(ledger.issue('1', '1').key.value).toBe('1.01');
		expect(ledger.receive('1', '1', { standardUnitCost: '1' }).key.value).toBe('2.01');
		expect(ledger.issue('2', '1').key).toMatchObject({ quantity: '0', value: '0.01' });
		expect(ledger.receive('1', '1', { standardUnitCost: '1' }).key.value).toBe('1.01');
		expect(ledger.layers.every(({ kind }) => kind === MOVEMENT)).toBe(true);
		ledger.expectToAddUp();
	});

	it('still books the rounding of a movement after a changed standard', () => {
		const ledger = new CostingLedger(standardCost);
		ledger.receive('1', '1.01', { standardUnitCost: '1.01' });
		ledger.receive('1', '3.333333', { standardUnitCost: '3.333333' });

		// Two units are worth 6.67 and one is worth 3.33, so the second adds 3.34.
		expect(ledger.rows.slice(1)).toEqual([
			[MOVEMENT, '1', '3.333333', '3.33'],
			[ROUNDING, '0', '0', '0.01']
		]);
		ledger.expectToAddUp();
	});

	it('refuses a negative standard cost', () => {
		const ledger = new CostingLedger(standardCost);

		expect(() => ledger.receive('1', '5', { standardUnitCost: '-1' })).toThrow('STOCK_COSTING_NEGATIVE_COST');
		expect(() => ledger.issue('1', '-1')).toThrow('STOCK_COSTING_NEGATIVE_COST');
	});

	it('refuses a movement of an item without a standard cost, and accepts a standard of zero', () => {
		const ledger = new CostingLedger(standardCost);

		expect(() => ledger.receive('1', '5')).toThrow('STOCK_COSTING_STANDARD_COST_MISSING');
		expect(() => ledger.issue('1')).toThrow('STOCK_COSTING_STANDARD_COST_MISSING');
		expect(ledger.receive('1', '5', { standardUnitCost: '0' }).key.value).toBe('0');
	});

	it.each(SEEDS)('adds up and holds stock at the standard over generated movements (seed %i)', (seed) => {
		const ledger = new CostingLedger(standardCost, decimalsOf(seed));
		const movements = movementsFrom(seed);
		const standardUnitCost = movements[0].unitCost;
		const halfMinorUnit = 0.5 * 10 ** -ledger.decimals;

		for (const { direction, quantity, unitCost } of movements) {
			if (direction === 'IN') {
				ledger.receive(quantity, unitCost, { standardUnitCost });
			} else {
				const [issue] = ledger.issue(quantity, standardUnitCost).layers;
				const worth = Number(quantity) * Number(standardUnitCost);
				expect(Math.abs(Number(issue.value) + worth)).toBeLessThanOrEqual(halfMinorUnit + 1e-9);
			}

			ledger.expectToAddUp();

			const { quantity: onHand, value } = ledger.key;
			if (Number(onHand) >= 0) {
				const worth = Number(onHand) * Number(standardUnitCost);
				expect(Math.abs(Number(value) - worth)).toBeLessThanOrEqual(halfMinorUnit + 1e-9);
			}
		}
	});
});
