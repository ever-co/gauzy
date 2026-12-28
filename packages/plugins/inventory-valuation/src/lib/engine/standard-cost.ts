import { DecimalString, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { ICostingMethod, IStockInflow, IStockOutflow } from './costing.types';
import { minus, plus, roundUnitCost, roundingDifference, valueOf } from './rounding';
import { pooledOutflow } from './pooled-outflow';
import { ValuationDraft } from './valuation-draft';

function standardCostOf(movement: IStockInflow | IStockOutflow): DecimalString {
	if (movement.standardUnitCost === undefined || movement.standardUnitCost === null) {
		throw new Error(
			'STOCK_COSTING_STANDARD_COST_MISSING: the item has no standard cost at the time of the movement.'
		);
	}

	return roundUnitCost(movement.standardUnitCost);
}

/**
 * Standard cost: stock is held, and leaves, at the standard effective at the movement's business time.
 *
 * An inflow is written at its actual cost, followed by a price variance layer that takes the difference to the standard
 * out of the stock again: received at 10.40 against a standard of 10.00, stock rises by 10.00 a unit and 0.40 a unit is
 * the variance. A change of the standard revalues the stock on hand separately; until it does, the difference stays in
 * the key's value.
 */
export const standardCost: ICostingMethod = {
	inflow(key, movement, options) {
		const { decimals } = options;
		const standardUnitCost = standardCostOf(movement);
		const quantity = plus(key.quantity, movement.quantity);
		const draft = new ValuationDraft(key, options);

		const { inLayerId, remainingQuantity, remainingValue } = draft.receive(movement, standardUnitCost);
		const variance = minus(remainingValue, valueOf(remainingQuantity, standardUnitCost, decimals));
		draft.takeValue(
			{ kind: StockValuationLayerKind.PRICE_VARIANCE, costOrigin: StockCostOrigin.STANDARD, standardUnitCost },
			[{ inLayerId, value: variance }]
		);
		draft.settle(inLayerId, StockCostOrigin.STANDARD);

		// Receipts are rounded one by one, so together they can differ from what the whole quantity is worth.
		if (draft.openLayers.length > 0) {
			const held = { value: draft.value, quantity, quantityBefore: quantity, unitCost: standardUnitCost };
			draft.takeValue({ kind: StockValuationLayerKind.ROUNDING, costOrigin: StockCostOrigin.STANDARD }, [
				{ inLayerId, value: roundingDifference(held, decimals) }
			]);
		}

		return draft.finish(quantity, standardUnitCost);
	},

	outflow: (key, movement, options) =>
		pooledOutflow(key, movement, options, {
			unitCost: standardCostOf(movement),
			origin: StockCostOrigin.STANDARD,
			originBelowZero: StockCostOrigin.STANDARD
		})
};
