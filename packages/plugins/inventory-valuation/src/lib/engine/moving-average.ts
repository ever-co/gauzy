import { StockCostOrigin } from '@gauzy/contracts';
import { ICostingMethod } from './costing.types';
import { isPositive, plus, unitCostOf } from './rounding';
import { pooledOutflow } from './pooled-outflow';
import { ValuationDraft } from './valuation-draft';

/**
 * Moving average: each inflow recomputes the key's unit cost as its value divided by its quantity, and outflows use it.
 *
 * An inflow into a key that held nothing sets the cost to its own, since every unit on hand came with it.
 */
export const movingAverage: ICostingMethod = {
	inflow(key, movement, options) {
		const draft = new ValuationDraft(key, options);
		const { inLayerId, unitCost } = draft.receive(movement);
		draft.settle(inLayerId, movement.costOrigin);

		const quantity = plus(key.quantity, movement.quantity);

		return draft.finish(quantity, isPositive(key.quantity) ? unitCostOf(draft.value, quantity) : unitCost);
	},

	outflow: (key, movement, options) =>
		pooledOutflow(key, movement, options, {
			unitCost: key.unitCost,
			heldValue: key.value,
			origin: StockCostOrigin.KEY_COST,
			originBelowZero: StockCostOrigin.LAST_KNOWN_COST
		})
};
