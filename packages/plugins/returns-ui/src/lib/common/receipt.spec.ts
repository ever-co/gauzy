import { returnLine } from '../testing/returns-fixtures';
import { sumQuantities, typedAmount, typedQuantity } from './decimal';
import { firstEntry, IReceiptEntry, outstandingOf, receiptOf, receiptProblem } from './receipt';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('A receipt', () => {
	it('opens with everything still expected, damaged goods counted as back', () => {
		const line = returnLine({ quantity: '5.000000', receivedQuantity: '1.500000', damagedQuantity: '1.000000' });
		expect(outstandingOf(line)).toBe(2.5);
		expect(firstEntry(line)).toEqual({ quantity: '2.5', outcome: 'STOCK' });
		expect(firstEntry({ ...line, restock: false }).outcome).toBe('WRITE_OFF');
	});

	it('is exact where floating point is not', () => {
		expect(outstandingOf(returnLine({ quantity: '0.300000', receivedQuantity: '0.100000' }))).toBe(0.2);
		expect(sumQuantities(['0.1', '0.2'])).toBe(0.3);
	});

	it('says what becomes of the goods, line by line', () => {
		const lines = ['stock', 'written-off', 'damaged', 'not-arrived'].map((id) => returnLine({ id }));
		const entries = new Map<string, IReceiptEntry>([
			['stock', { quantity: '3', outcome: 'STOCK' }],
			['written-off', { quantity: '2', outcome: 'WRITE_OFF' }],
			['damaged', { quantity: '1,5', outcome: 'DAMAGED' }],
			['not-arrived', { quantity: '', outcome: 'STOCK' }]
		]);
		expect(receiptOf(lines, entries, { warehouseId: 'warehouse-1', note: ' left at the door ' })).toEqual({
			lines: [
				{ lineId: 'stock', receivedQuantity: 3, damagedQuantity: 0, restock: true },
				{ lineId: 'written-off', receivedQuantity: 2, damagedQuantity: 0, restock: false },
				{ lineId: 'damaged', receivedQuantity: 0, damagedQuantity: 1.5 }
			],
			warehouseId: 'warehouse-1',
			note: 'left at the door'
		});
	});

	it('names a quantity that is none, or is more than expected', () => {
		const line = returnLine();
		const problemOf = (quantity: string) => receiptProblem(line, { quantity, outcome: 'STOCK' });
		expect(['3', '0', '', '2.5'].map(problemOf)).toEqual([null, null, null, null]);
		expect(['two', '-1', '1e3'].map(problemOf)).toEqual(['not-a-quantity', 'not-a-quantity', 'not-a-quantity']);
		expect(problemOf('4')).toBe('too-many');
	});

	it('does not receive a thousand as one', () => {
		const problemOf = (quantity: string, expected: string) =>
			receiptProblem(returnLine({ quantity: expected }), { quantity, outcome: 'STOCK' });
		expect(problemOf('1,000', '1500.000000')).toBe('thousands');
		expect(problemOf('1.000', '1000.000000')).toBe('thousands');
		expect(problemOf('1000', '1500.000000')).toBeNull();
		// Where no thousand is expected, three decimals are decimals, also the ones the dialog opens with.
		expect(problemOf('1.125', '2.500000')).toBeNull();
		const weighed = returnLine({ quantity: '1000.125000' });
		expect(receiptProblem(weighed, firstEntry(weighed))).toBeNull();
	});
});

describe('A typed number', () => {
	it('is taken with a point or a comma, and never guessed at', () => {
		expect(typedQuantity('1,5')).toBe(1.5);
		expect(typedAmount('12,50', 'USD')).toBe('12.50');
		expect(typedAmount(' 12.5 ', 'USD')).toBe('12.5');
		// A thousand or one: the amount is refused, not read as the smaller one.
		expect(typedAmount('1,000', 'USD')).toBeNull();
		expect(typedAmount('0', 'USD')).toBeNull();
		expect(typedAmount('-5', 'USD')).toBeNull();
	});

	it('has the decimals of its currency', () => {
		expect(typedAmount('500.5', 'JPY')).toBeNull();
		expect(typedAmount('500', 'JPY')).toBe('500');
		expect(typedAmount('1.234', 'KWD')).toBe('1.234');
	});
});
