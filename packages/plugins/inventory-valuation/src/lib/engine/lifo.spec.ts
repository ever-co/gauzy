// The core barrel boots the whole application graph; the engine calls only the money arithmetic.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { lifo } from './lifo';
import { CostingLedger, SEEDS, decimalsOf, movementsFrom } from './testing/costing-ledger';
import { expectLayerCosting } from './testing/layer-model';

describe('last in, first out', () => {
	it('costs 15 units at 85.00 after receipts of 10 at 5.00 and 10 at 6.00', () => {
		const ledger = new CostingLedger(lifo);
		ledger.receive('10', '5.00');
		ledger.receive('10', '6.00');

		const { layers, consumptions, key } = ledger.issue('15');

		expect(layers[0].value).toBe('-85');
		expect(consumptions.map(({ inLayerId, quantity }) => [inLayerId, quantity])).toEqual([
			['L2', '10'],
			['L1', '5']
		]);
		expect(key).toMatchObject({ quantity: '5', value: '25', unitCost: '5' });
	});

	it('keeps the open layers oldest first, so the next receipt is the next one consumed', () => {
		const ledger = new CostingLedger(lifo);
		ledger.receive('10', '5.00');
		ledger.receive('10', '6.00');
		ledger.issue('5');
		ledger.receive('10', '7.00');

		expect(ledger.key.openLayers.map(({ inLayerId }) => inLayerId)).toEqual(['L1', 'L2', 'L4']);
		expect(ledger.issue('1').layers[0].value).toBe('-7');
	});

	it('values an outflow below zero at the newest cost it knew, not at the oldest layer it consumed', () => {
		const ledger = new CostingLedger(lifo);
		ledger.receive('10', '5.00');
		ledger.receive('10', '6.00');

		const { key } = ledger.issue('21');

		expect(key).toMatchObject({ quantity: '-1', value: '-6', unitCost: '6' });
	});

	it.each(SEEDS)('adds up and consumes the newest receipts over generated movements (seed %i)', (seed) => {
		expectLayerCosting(new CostingLedger(lifo, decimalsOf(seed)), movementsFrom(seed), 'newest');
	});
});
