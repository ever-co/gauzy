// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { StockValuationLayerKind, StockValuationMethod } from '@gauzy/contracts';
import { COSTING_METHODS, StockInflowKind, incomingCostOf } from './index';
import { CostingLedger, SEEDS, decimalsOf, movementsFrom, negated, sumOf } from './testing/costing-ledger';

const { MOVEMENT, CORRECTION, ROUNDING } = StockValuationLayerKind;
const CARRYING_METHODS = [StockValuationMethod.FIFO, StockValuationMethod.LIFO, StockValuationMethod.MOVING_AVERAGE];

/** Moves the stock of a source's outflow into another key, the way a transfer does, in one or several receipts. */
function transfer(quantity: string, source: CostingLedger, target: CostingLedger, parts = [quantity]): void {
	const [out] = source.issue(quantity).layers;
	const value = negated(out.value);

	const values = parts.map((part, index) => {
		const cost = incomingCostOf({
			kind: StockInflowKind.TRANSFER_IN,
			quantity: part,
			outflow: { quantity, unitCost: out.unitCost, value, receivedBefore: sumOf(parts.slice(0, index)) },
			keyUnitCost: target.key.unitCost,
			decimals: target.decimals
		});

		return target.receive(part, cost.unitCost, cost).layers[0].value;
	});

	expect(sumOf(values)).toBe(value);
}

/** A quantity in two parts, in thousandths, or in one where it cannot be divided. */
function inTwo(quantity: string): string[] {
	const thousandths = Math.round(Number(quantity) * 1000);
	const first = Math.ceil(thousandths / 3);

	return first === thousandths ? [quantity] : [first, thousandths - first].map((part) => String(part / 1000));
}

describe('stock that carries the exact value of its source', () => {
	it.each(CARRYING_METHODS)('leaves no value behind after a transfer of many small receipts (%s)', (method) => {
		const source = new CostingLedger(COSTING_METHODS[StockValuationMethod.FIFO]);
		const target = new CostingLedger(COSTING_METHODS[method]);
		// Each receipt is worth 1.00, so 100 units leave at 100.00 and not at 100.40.
		for (let received = 0; received < 100; received++) {
			source.receive('1', '1.004');
		}

		transfer('100', source, target);
		expect(target.key).toMatchObject({ quantity: '100', value: '100', unitCost: '1' });

		target.issue('40');
		expect(target.key).toMatchObject({ quantity: '60', value: '60' });
		target.issue('60');
		expect(target.key).toMatchObject({ quantity: '0', value: '0' });
		target.expectToAddUp();
	});

	it.each(CARRYING_METHODS)('brings in the whole value of a transfer that arrives in parts (%s)', (method) => {
		const source = new CostingLedger(COSTING_METHODS[method]);
		const target = new CostingLedger(COSTING_METHODS[method]);
		source.receive('3', '0.333333', { value: '1' });

		transfer('3', source, target, ['1', '1', '1']);
		expect(target.key).toMatchObject({ quantity: '3', value: '1' });

		target.issue('3');
		expect(target.key).toMatchObject({ quantity: '0', value: '0' });
		target.expectToAddUp();
	});

	it.each(CARRYING_METHODS)('settles an outflow at the unit cost and books the rest as rounding (%s)', (method) => {
		const ledger = new CostingLedger(COSTING_METHODS[method], 2, { unitCost: '0.67' });
		ledger.issue('1');
		// Three million units carry 2,000,000, and would be worth 2,000,001 at the unit cost.
		ledger.receive('3000000', '0.666667', { value: '2000000' });

		expect(ledger.consumptions[0]).toMatchObject({ quantity: '1', unitCost: '0.666667', value: '0.67' });
		expect(ledger.rows).toEqual([
			[MOVEMENT, '-1', '0.67', '-0.67'],
			[MOVEMENT, '3000000', '0.666667', '2000000'],
			[ROUNDING, '0', '0', '1']
		]);
		ledger.expectToAddUp();
	});

	it.each(CARRYING_METHODS)('leaves nothing in a receipt that outflows below zero used up (%s)', (method) => {
		const ledger = new CostingLedger(COSTING_METHODS[method], 2, { unitCost: '1' });
		ledger.issue('29999');
		ledger.issue('1');
		ledger.receive('30000', '1.066667', { value: '32000' });

		expect(ledger.consumedBy('L2')).toEqual([expect.objectContaining({ quantity: '1', value: '1.07' })]);
		expect(ledger.rows.slice(3)).toEqual([
			[CORRECTION, '0', '0', '-1999.94'],
			[CORRECTION, '0', '0', '-0.07'],
			[ROUNDING, '0', '0', '0.01']
		]);
		expect(ledger.key).toMatchObject({ quantity: '0', value: '0', uncovered: [] });
		ledger.expectToAddUp();
	});

	describe.each(CARRYING_METHODS)('%s', (method) => {
		it.each(SEEDS)('adds up over generated transfers and issues (seed %i)', (seed) => {
			const source = new CostingLedger(COSTING_METHODS[StockValuationMethod.FIFO], decimalsOf(seed));
			const target = new CostingLedger(COSTING_METHODS[method], decimalsOf(seed));
			const minorUnit = 10 ** -target.decimals;
			const issues = movementsFrom(seed + 1000);

			movementsFrom(seed).forEach(({ direction, quantity, unitCost }, index) => {
				if (direction === 'IN') {
					source.receive(quantity, unitCost);
				} else {
					transfer(quantity, source, target, index % 2 ? [quantity] : inTwo(quantity));
				}
				if (issues[index].direction === 'OUT') {
					target.issue(issues[index].quantity);
				}

				if (target.layers.length === 0) {
					return;
				}

				target.expectToAddUp();

				const { quantity: onHand, value, unitCost: cost } = target.key;
				if (onHand === '0') {
					expect(value).toBe('0');
				}
				if (method === StockValuationMethod.MOVING_AVERAGE && Number(onHand) > 0) {
					const limit = minorUnit * 0.5 + Number(onHand) * 0.5e-6;
					expect(Math.abs(Number(value) - Number(onHand) * Number(cost))).toBeLessThanOrEqual(limit + 1e-9);
				}
			});

			for (const { quantity, unitCost, value } of target.consumptions.filter((c) => c.quantity !== '0')) {
				const worth = Number(quantity) * Number(unitCost);
				expect(Math.abs(Number(value) - worth)).toBeLessThanOrEqual(minorUnit + 1e-9);
			}
		});
	});
});
