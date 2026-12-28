// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { StockCostOrigin } from '@gauzy/contracts';
import { StockInflowKind, incomingCostOf } from './cost-source';
import { fifo } from './fifo';
import { CostingLedger } from './testing/costing-ledger';

const base = { quantity: '10', keyUnitCost: '4.000000', decimals: 2 };
const given = { unitCost: '5.25' };
const outflow = { quantity: '15', unitCost: '5.333333', value: '80', receivedBefore: '0' };

describe('the cost of incoming stock', () => {
	it.each([
		[StockInflowKind.RECEIPT, StockCostOrigin.SOURCE_DOCUMENT],
		[StockInflowKind.PRODUCTION, StockCostOrigin.PRODUCTION],
		[StockInflowKind.INCREASE, StockCostOrigin.STATED],
		[StockInflowKind.OPENING, StockCostOrigin.STATED]
	])('is the given cost for %s', (kind, costOrigin) => {
		expect(incomingCostOf({ ...base, kind, given, outflow })).toEqual({ unitCost: '5.25', costOrigin });
	});

	it.each([
		[StockInflowKind.TRANSFER_IN, StockCostOrigin.TRANSFER_OUTFLOW],
		[StockInflowKind.CUSTOMER_RETURN, StockCostOrigin.ORIGINAL_OUTFLOW]
	])('is the cost of the outflow it left with for %s, with its share of the value', (kind, costOrigin) => {
		expect(incomingCostOf({ ...base, kind, given, outflow })).toEqual({
			unitCost: '5.333333',
			value: '53.33',
			costOrigin
		});
	});

	it.each(Object.values(StockInflowKind))('is the current cost of the key for %s without a source', (kind) => {
		expect(incomingCostOf({ ...base, kind })).toEqual({ unitCost: '4', costOrigin: StockCostOrigin.KEY_COST });
	});

	it('takes a given cost of zero as a cost', () => {
		expect(incomingCostOf({ ...base, kind: StockInflowKind.RECEIPT, given: { unitCost: '0' } }).unitCost).toBe('0');
	});

	it('converts a cost in another currency at its rate and keeps six decimals', () => {
		const cost = incomingCostOf({
			...base,
			kind: StockInflowKind.RECEIPT,
			given: { unitCost: '12.34', rate: '1.0876543210' }
		});

		expect(cost.unitCost).toBe('13.421654');
	});

	describe.each([StockInflowKind.TRANSFER_IN, StockInflowKind.CUSTOMER_RETURN])('of a %s in parts', (kind) => {
		/** The value each part brings in, one after the other. */
		const valuesOf = (value: string, quantity: string, parts: string[]) => {
			let received = 0;

			return parts.map((part) => {
				const source = { quantity, unitCost: '1', value, receivedBefore: String(received) };
				received += Number(part);

				return incomingCostOf({ ...base, kind, quantity: part, outflow: source }).value;
			});
		};

		it.each([
			['0.01', '2', ['1', '1'], ['0.01', '0']],
			['1', '3', ['1', '1', '1'], ['0.33', '0.34', '0.33']],
			['80', '15', ['4', '10.5', '0.5'], ['21.33', '56', '2.67']]
		])('splits %s of %s units over %j as %j', (value, quantity, parts, values) => {
			expect(valuesOf(value, quantity, parts)).toEqual(values);
		});

		it('leaves the value of what has not come back yet out', () => {
			expect(valuesOf('10', '4', ['1', '2'])).toEqual(['2.5', '5']);
		});
	});

	it('moves exactly the value that left through a transfer', () => {
		const source = new CostingLedger(fifo);
		source.receive('10000', '1.00');
		source.receive('20000', '1.10');
		const [out] = source.issue('30000').layers;

		const cost = incomingCostOf({
			...base,
			kind: StockInflowKind.TRANSFER_IN,
			quantity: '30000',
			outflow: { quantity: '30000', unitCost: out.unitCost, value: out.value.slice(1), receivedBefore: '0' }
		});
		const target = new CostingLedger(fifo);

		// 30,000 at 1.066667 would be 32,000.01.
		expect(target.receive('30000', cost.unitCost, cost).key.value).toBe('32000');
	});
});
