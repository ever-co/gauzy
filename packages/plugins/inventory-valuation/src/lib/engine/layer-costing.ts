import { DecimalString, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { ICostingKey, ICostingMethod, IOpenLayer } from './costing.types';
import { isZero, minus, negate, plus, roundingDifference, sum, times, unitCostOf, valueOf } from './rounding';
import { ValuationDraft, pickFrom, quantityOf } from './valuation-draft';

/** The average cost of the open layers, or the last known cost when nothing is open. */
function costOfOpen(layers: readonly IOpenLayer[], lastKnownCost: DecimalString): DecimalString {
	if (layers.length === 0) {
		return lastKnownCost;
	}

	return unitCostOf(
		sum(layers.map((layer) => times(layer.remainingQuantity, layer.unitCost))),
		sum(layers.map((layer) => layer.remainingQuantity))
	);
}

/** The cost of the newest open layer, or the cost the key kept when its last one emptied. */
const lastKnownCostOf = (key: ICostingKey): DecimalString => key.openLayers.at(-1)?.unitCost ?? key.unitCost;

/**
 * Costing by layers: each unit leaves at the cost of the incoming layer it is taken from.
 *
 * What stays in a layer is always worth its quantity at the layer's unit cost, rounded. Where an outflow's own rounded
 * value leaves a minor unit more or less than that, a rounding layer takes the difference in the same movement, so
 * rounding never builds up in the stock.
 *
 * @param inConsumingOrder Puts open layers, given oldest first, in the order outflows consume them.
 */
export function layerCosting(
	inConsumingOrder: (layers: readonly IOpenLayer[]) => readonly IOpenLayer[]
): ICostingMethod {
	return {
		inflow(key, movement, options) {
			const draft = new ValuationDraft(key, options);
			const { inLayerId } = draft.receive(movement);
			draft.settle(inLayerId, movement.costOrigin);

			return draft.finish(plus(key.quantity, movement.quantity), costOfOpen(draft.openLayers, movement.unitCost));
		},

		outflow(key, movement, options) {
			const { decimals } = options;
			const quantity = quantityOf(movement);
			const lastKnownCost = lastKnownCostOf(key);
			const draft = new ValuationDraft(key, options);

			const { picks, uncovered } = pickFrom(inConsumingOrder(key.openLayers), quantity);
			const parts = picks.map((pick) => {
				const { inLayerId, unitCost, remainingQuantity, remainingValue } = pick.layer;
				const value = valueOf(pick.quantity, unitCost, decimals);
				const left = {
					value: minus(remainingValue, value),
					quantity: minus(remainingQuantity, pick.quantity),
					quantityBefore: remainingQuantity,
					unitCost
				};

				return {
					inLayerId,
					unitCost,
					quantity: pick.quantity,
					value,
					rounding: roundingDifference(left, decimals)
				};
			});
			const provisional = {
				quantity: uncovered,
				unitCost: lastKnownCost,
				value: valueOf(uncovered, lastKnownCost, decimals)
			};
			const all = [...parts, provisional];
			const costOrigin = isZero(uncovered) ? StockCostOrigin.CONSUMED_LAYERS : StockCostOrigin.LAST_KNOWN_COST;

			const outLayerId = draft.append({
				kind: StockValuationLayerKind.MOVEMENT,
				quantity: negate(quantity),
				unitCost: unitCostOf(sum(all.map((part) => times(part.quantity, part.unitCost))), quantity),
				value: negate(sum(all.map((part) => part.value))),
				costOrigin
			});

			for (const { inLayerId, quantity: taken, unitCost, value } of parts) {
				draft.take(outLayerId, inLayerId, { quantity: taken, unitCost, value });
			}

			draft.leaveUncovered({ outLayerId, quantity: uncovered, value: provisional.value });
			draft.takeValue(
				{ kind: StockValuationLayerKind.ROUNDING, costOrigin },
				parts.map(({ inLayerId, rounding }) => ({ inLayerId, value: rounding }))
			);

			return draft.finish(minus(key.quantity, quantity), costOfOpen(draft.openLayers, lastKnownCost));
		}
	};
}
