import { DecimalString, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { ICostingKey, ICostingOptions, ICostingResult, IStockOutflow } from './costing.types';
import { isZero, minus, negate, plus, roundingDifference, splitValue, valueOf } from './rounding';
import { ValuationDraft, pickFrom, quantityOf } from './valuation-draft';

/**
 * An outflow of a key whose units all cost the same: moving average and standard cost.
 *
 * It still consumes the open layers, oldest first, so the open quantity per receipt (stock age, open layers against on
 * hand) is known for these methods too. The consumptions carry the pooled cost, not the layer's own, so only the sum
 * of the remaining values means something here; one row by itself may even end below zero.
 */
export function pooledOutflow(
	key: ICostingKey,
	movement: IStockOutflow,
	options: ICostingOptions,
	cost: { unitCost: DecimalString; origin: StockCostOrigin; originBelowZero: StockCostOrigin }
): ICostingResult {
	const { decimals } = options;
	const { unitCost } = cost;
	const quantity = quantityOf(movement);
	const draft = new ValuationDraft(key, options);

	const { picks, uncovered } = pickFrom(key.openLayers, quantity);
	const covered = minus(quantity, uncovered);
	const coveredValue = valueOf(covered, unitCost, decimals);
	const provisionalValue = valueOf(uncovered, unitCost, decimals);
	const costOrigin = isZero(uncovered) ? cost.origin : cost.originBelowZero;

	const outLayerId = draft.append({
		kind: StockValuationLayerKind.MOVEMENT,
		quantity: negate(quantity),
		unitCost,
		value: negate(plus(coveredValue, provisionalValue)),
		costOrigin
	});

	const values = splitValue(
		coveredValue,
		picks.map((pick) => pick.quantity),
		decimals
	);
	picks.forEach((pick, index) =>
		draft.take(outLayerId, pick.layer.inLayerId, { quantity: pick.quantity, unitCost, value: values[index] })
	);
	draft.leaveUncovered({ outLayerId, quantity: uncovered, value: provisionalValue });

	const last = picks.at(-1);

	if (last) {
		const left = {
			value: minus(key.value, coveredValue),
			quantity: minus(key.quantity, covered),
			quantityBefore: key.quantity,
			unitCost
		};

		draft.takeValue({ kind: StockValuationLayerKind.ROUNDING, costOrigin }, [
			{ inLayerId: last.layer.inLayerId, value: roundingDifference(left, decimals) }
		]);
	}

	return draft.finish(minus(key.quantity, quantity), unitCost);
}
