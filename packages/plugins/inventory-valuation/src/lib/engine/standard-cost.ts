import { DecimalString, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { ICostingMethod, IStockInflow, IStockOutflow } from './costing.types';
import { isNegative, isPositive, minus, plus, roundUnitCost, valueOf, valueOnTopOf } from './rounding';
import { pooledOutflow } from './pooled-outflow';
import { ValuationDraft } from './valuation-draft';

function standardCostOf(movement: IStockInflow | IStockOutflow): DecimalString {
	if (movement.standardUnitCost === undefined || movement.standardUnitCost === null) {
		throw new Error(
			'STOCK_COSTING_STANDARD_COST_MISSING: the item has no standard cost at the time of the movement.'
		);
	}

	const standardUnitCost = roundUnitCost(movement.standardUnitCost);

	if (isNegative(standardUnitCost)) {
		throw new Error(`STOCK_COSTING_NEGATIVE_COST: ${standardUnitCost} a unit cannot be a standard cost.`);
	}

	return standardUnitCost;
}

/** The quantity that is really there: none while outflows are uncovered. */
const onHand = (quantity: DecimalString): DecimalString => (isPositive(quantity) ? quantity : '0');

/**
 * Standard cost: stock is held, and leaves, at the standard effective at the movement's business time.
 *
 * An inflow is written at its actual cost, followed by a price variance layer that takes the difference to the standard
 * out of the stock again: received at 10.40 against a standard of 10.00, stock rises by 10.00 a unit and 0.40 a unit is
 * the variance. A change of the standard revalues the stock on hand separately; until it does, the difference stays in
 * the key's value. That is why a movement books only the rounding it causes itself, and never the distance between the
 * key's value and its quantity at the standard: the two cannot be told apart by their size.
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
		const heldBefore = onHand(key.quantity);
		const added = minus(onHand(quantity), heldBefore);
		const rounding = minus(
			valueOf(added, standardUnitCost, decimals),
			valueOnTopOf(heldBefore, added, standardUnitCost, decimals)
		);
		draft.takeValue({ kind: StockValuationLayerKind.ROUNDING, costOrigin: StockCostOrigin.STANDARD }, [
			{ inLayerId, value: rounding }
		]);

		return draft.finish(quantity, standardUnitCost);
	},

	outflow(key, movement, options) {
		const unitCost = standardCostOf(movement);

		return pooledOutflow(key, movement, options, {
			unitCost,
			heldValue: valueOf(key.quantity, unitCost, options.decimals),
			origin: StockCostOrigin.STANDARD,
			originBelowZero: StockCostOrigin.STANDARD
		});
	}
};
