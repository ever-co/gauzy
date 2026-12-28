// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import {
	heldUnitCostOf,
	roundingDifference,
	shareOf,
	splitValue,
	times,
	unitCostOf,
	valueOf,
	valueOnTopOf
} from './rounding';

describe('the rounding of the costing engine', () => {
	it.each([
		['3', '3.333333', 2, '10'],
		['1.5', '0.333333', 2, '0.5'],
		['1', '0.005', 2, '0.01'],
		['1', '0.004999', 2, '0'],
		['3', '33.5', 0, '101'],
		['1', '1.2345', 3, '1.235']
	])('values %s at %s with %i decimals as %s', (quantity, unitCost, decimals, value) => {
		expect(valueOf(quantity, unitCost, decimals)).toBe(value);
	});

	it.each([
		['0.5', '0.5', '0.01', '0'],
		['0', '0.5', '0.01', '0.01'],
		['1', '1', '3.333333', '3.34'],
		['10', '5', '5', '25']
	])('values what comes on top of %s units, %s more at %s, as %s', (before, quantity, unitCost, value) => {
		expect(valueOnTopOf(before, quantity, unitCost, 2)).toBe(value);
	});

	it('keeps six decimals of unit cost, rounding halves away from zero', () => {
		expect(unitCostOf('80', '15')).toBe('5.333333');
		expect(unitCostOf('2', '3')).toBe('0.666667');
		expect(unitCostOf('0.000001', '2')).toBe('0.000001');
		expect(unitCostOf('-2', '3')).toBe('-0.666667');
	});

	it('multiplies exactly', () => {
		expect(times('1234567890.123456', '0.000001')).toBe('1234.567890123456');
	});

	it('splits a value into minor units that add up to it', () => {
		expect(splitValue('10', ['1', '1', '1'], 2)).toEqual(['3.34', '3.33', '3.33']);
		expect(splitValue('0', [], 2)).toEqual([]);
	});

	it('gives a part of a quantity its share of the value, and the whole quantity all of it', () => {
		expect(shareOf('80', '5', '15', 2)).toBe('26.67');
		expect(shareOf('79.99', '15', '15', 2)).toBe('79.99');
	});

	it.each([
		['53.33', '10', '5.333333', '5.333333'],
		['32000', '30000', '1.066667', '1.066667'],
		['0', '1', '0.004', '0.004'],
		['100', '100', '1.004', '1'],
		['0.68', '2', '0.335', '0.34'],
		['10', '3', '0', '3.333333']
	])('holds a value of %s for %s units that came at %s at %s', (value, quantity, unitCost, held) => {
		expect(heldUnitCostOf(value, quantity, unitCost, 2)).toBe(held);
	});

	describe('roundingDifference', () => {
		const stock = { quantity: '1', quantityBefore: '2', unitCost: '3.333333' };

		it('is what the stock carries beyond its worth, in either direction', () => {
			expect(roundingDifference({ ...stock, value: '3.34' }, 2)).toBe('0.01');
			expect(roundingDifference({ ...stock, value: '3.32' }, 2)).toBe('-0.01');
			expect(roundingDifference({ ...stock, value: '3.33' }, 2)).toBe('0');
		});

		it('grows with the quantity by half of the last digit of the unit cost', () => {
			const large = { quantity: '2999999', unitCost: '0.333333', quantityBefore: '3000000' };

			expect(roundingDifference({ ...large, value: '999999.67' }, 2)).toBe('1');
			expect(roundingDifference({ ...large, value: '1000001.67' }, 2)).toBe('0');
		});

		it('is zero for a difference rounding cannot explain', () => {
			expect(roundingDifference({ ...stock, value: '3.36' }, 2)).toBe('0');
			expect(roundingDifference({ ...stock, value: '-30' }, 2)).toBe('0');
		});
	});
});
