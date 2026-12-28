import { DecimalString, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { ICostingMethod, IOpenLayer } from './costing.types';
import {
	costOf,
	isZero,
	minus,
	negate,
	plus,
	roundingDifference,
	sum,
	unitCostOf,
	valueOf,
	valueOnTopOf
} from './rounding';
import { ValuationDraft, pickFrom, quantityOf } from './valuation-draft';

/** The average cost of the open layers, or the last known cost when nothing is open. */
function costOfOpen(layers: readonly IOpenLayer[], lastKnownCost: DecimalString): DecimalString {
	if (layers.length === 0) {
		return lastKnownCost;
	}

	const parts = layers.map(({ remainingQuantity, unitCost }) => ({ quantity: remainingQuantity, unitCost }));

	return unitCostOf(costOf(parts), sum(parts.map((part) => part.quantity)));
}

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
			const { inLayerId, unitCost } = draft.receive(movement);
			draft.settle(inLayerId, movement.costOrigin);

			return draft.finish(plus(key.quantity, movement.quantity), costOfOpen(draft.openLayers, unitCost));
		},

		outflow(key, movement, options) {
			const { decimals } = options;
			const quantity = quantityOf(movement);
			// The cost of the newest open layer, or the cost the key kept when its last one emptied.
			const newest = key.openLayers.at(-1);
			const lastKnownCost = newest?.unitCost ?? key.unitCost;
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
			// Units are left uncovered only once every layer is used up, so they go on from what the newest one gave.
			const provisional = {
				quantity: uncovered,
				unitCost: lastKnownCost,
				value: valueOnTopOf(newest?.remainingQuantity ?? '0', uncovered, lastKnownCost, decimals)
			};
			const all = [...parts, provisional];
			const costOrigin = isZero(uncovered) ? StockCostOrigin.CONSUMED_LAYERS : StockCostOrigin.LAST_KNOWN_COST;

			const outLayerId = draft.append({
				kind: StockValuationLayerKind.MOVEMENT,
				quantity: negate(quantity),
				unitCost: unitCostOf(costOf(all), quantity),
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
