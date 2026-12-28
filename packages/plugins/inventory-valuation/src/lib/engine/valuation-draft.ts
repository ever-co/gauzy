import { DecimalString, ID, StockCorrectionCause, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { normalizeDecimalString } from '@gauzy/core';
import {
	ICostingKey,
	ICostingOptions,
	ICostingResult,
	ILayerConsumptionDraft,
	ILayerDraft,
	IOpenLayer,
	IStockInflow,
	IStockOutflow,
	IUncoveredOutflow
} from './costing.types';
import {
	heldUnitCostOf,
	isNegative,
	isPositive,
	isZero,
	minus,
	negate,
	plus,
	roundingDifference,
	roundUnitCost,
	roundValue,
	shareOf,
	smallerOf,
	sum,
	times,
	valueOf
} from './rounding';

/** The quantity an outflow takes from one open layer. */
export interface ILayerPick {
	layer: IOpenLayer;
	quantity: DecimalString;
}

/** A value to take out of an incoming layer without taking quantity. */
export interface IValueTake {
	inLayerId: ID;
	value: DecimalString;
}

/** Picks a quantity from open layers in the order given, and says how much of it they could not cover. */
export function pickFrom(
	layers: readonly IOpenLayer[],
	quantity: DecimalString
): { picks: ILayerPick[]; uncovered: DecimalString } {
	const picks: ILayerPick[] = [];
	let uncovered = quantity;

	for (const layer of layers) {
		if (isZero(uncovered)) {
			break;
		}

		const taken = smallerOf(uncovered, layer.remainingQuantity);
		picks.push({ layer, quantity: taken });
		uncovered = minus(uncovered, taken);
	}

	return { picks, uncovered };
}

/** The quantity of a movement, refused when it is not above zero. */
export function quantityOf(movement: IStockInflow | IStockOutflow): DecimalString {
	if (!isPositive(movement.quantity)) {
		throw new Error(`STOCK_COSTING_INVALID_QUANTITY: ${movement.quantity} is not a quantity above zero.`);
	}

	return normalizeDecimalString(movement.quantity);
}

/** The rows one movement adds to a key, collected while the key's value is kept up to date. */
export class ValuationDraft {
	private readonly layers: Omit<ILayerDraft, 'keyUnitCostAfter'>[] = [];
	private readonly consumptions: ILayerConsumptionDraft[] = [];
	private readonly open: Map<ID, IOpenLayer>;
	private readonly changed = new Set<ID>();
	private uncovered: IUncoveredOutflow[];
	private keyValue: DecimalString;

	constructor(
		key: ICostingKey,
		private readonly options: ICostingOptions
	) {
		this.open = new Map(key.openLayers.map((layer) => [layer.inLayerId, layer]));
		this.uncovered = [...key.uncovered];
		this.keyValue = normalizeDecimalString(key.value);
	}

	/** The key's value after the layers appended so far. */
	get value(): DecimalString {
		return this.keyValue;
	}

	/** The layers that hold stock at this point, oldest first. Only a changed one can have been emptied. */
	get openLayers(): IOpenLayer[] {
		return [...this.open.values()].filter(
			(layer) => !this.changed.has(layer.inLayerId) || isPositive(layer.remainingQuantity)
		);
	}

	append(layer: Omit<ILayerDraft, 'id' | 'keyValueAfter' | 'keyUnitCostAfter'>): ID {
		const id = this.options.newLayerId();

		this.keyValue = plus(this.keyValue, layer.value);
		this.layers.push({ id, ...layer, unitCost: roundUnitCost(layer.unitCost), keyValueAfter: this.keyValue });

		return id;
	}

	/**
	 * Appends the layer of an inflow at its actual cost and opens its remaining row.
	 *
	 * @param heldUnitCost What its units cost once they are in stock, where the method holds them at another cost.
	 */
	receive(movement: IStockInflow, heldUnitCost?: DecimalString): IOpenLayer {
		const { decimals } = this.options;
		const quantity = quantityOf(movement);
		const statedUnitCost = roundUnitCost(movement.unitCost);
		const value = roundValue(movement.value ?? times(quantity, statedUnitCost), decimals);
		const unitCost = heldUnitCostOf(value, quantity, statedUnitCost, decimals);

		if (isNegative(statedUnitCost) || isNegative(value)) {
			throw new Error(
				`STOCK_COSTING_NEGATIVE_COST: stock cannot come in at ${statedUnitCost} a unit, ${value} in all.`
			);
		}

		const inLayerId = this.append({
			kind: StockValuationLayerKind.MOVEMENT,
			quantity,
			unitCost,
			value,
			costOrigin: movement.costOrigin
		});
		const row = {
			inLayerId,
			remainingQuantity: quantity,
			remainingValue: value,
			unitCost: heldUnitCost ?? unitCost
		};

		this.open.set(inLayerId, row);
		this.changed.add(inLayerId);

		return row;
	}

	/** Records what a layer takes out of an incoming layer, and reduces the remaining row by exactly that. */
	take(
		outLayerId: ID,
		inLayerId: ID,
		taken: { quantity: DecimalString; unitCost: DecimalString; value: DecimalString }
	): void {
		const row = this.openLayer(inLayerId);
		const quantity = normalizeDecimalString(taken.quantity);
		const unitCost = roundUnitCost(taken.unitCost);

		this.consumptions.push({ outLayerId, inLayerId, quantity, unitCost, value: taken.value });
		this.open.set(inLayerId, {
			...row,
			remainingQuantity: minus(row.remainingQuantity, taken.quantity),
			remainingValue: minus(row.remainingValue, taken.value)
		});
		this.changed.add(inLayerId);
	}

	/** Appends one layer that takes values, and no quantity, out of incoming layers. Nothing is written for zero. */
	takeValue(
		layer: Pick<ILayerDraft, 'kind' | 'costOrigin' | 'standardUnitCost'>,
		takes: readonly IValueTake[]
	): void {
		const due = takes.filter(({ value }) => !isZero(value));

		if (due.length === 0) {
			return;
		}

		const value = negate(sum(due.map((take) => take.value)));
		const id = this.append({ ...layer, quantity: '0', unitCost: '0', value });

		for (const take of due) {
			this.take(id, take.inLayerId, { quantity: '0', unitCost: '0', value: take.value });
		}
	}

	/** Remembers the part of an outflow no open layer covered, with the value it provisionally left at. */
	leaveUncovered(outflow: IUncoveredOutflow): void {
		if (isPositive(outflow.quantity)) {
			this.uncovered.push(outflow);
		}
	}

	/**
	 * Covers earlier negative outflows from an inflow, oldest first. Each one consumes the units that came in at their
	 * own cost, and a correction layer moves the difference to its provisional value out of the key. What the exact
	 * value of the inflow is off from that cost goes to a rounding layer, never to an outflow.
	 */
	settle(inLayerId: ID, costOrigin: StockCostOrigin): void {
		const { decimals } = this.options;
		const received = this.openLayer(inLayerId);
		const { unitCost } = received;
		const waiting: IUncoveredOutflow[] = [];

		for (const outflow of this.uncovered) {
			const row = this.openLayer(inLayerId);
			const quantity = smallerOf(row.remainingQuantity, outflow.quantity);

			if (isZero(quantity)) {
				waiting.push(outflow);
				continue;
			}

			const worthLeft = valueOf(minus(row.remainingQuantity, quantity), unitCost, decimals);
			const cost = minus(valueOf(row.remainingQuantity, unitCost, decimals), worthLeft);
			const provisional = shareOf(outflow.value, quantity, outflow.quantity, decimals);
			const difference = minus(provisional, cost);

			this.take(outflow.outLayerId, inLayerId, { quantity, unitCost, value: cost });

			if (!isZero(difference)) {
				this.append({
					kind: StockValuationLayerKind.CORRECTION,
					quantity: '0',
					unitCost: '0',
					value: difference,
					costOrigin,
					correctsLayerId: outflow.outLayerId,
					cause: StockCorrectionCause.NEGATIVE_SETTLED
				});
			}

			if (!isZero(minus(outflow.quantity, quantity))) {
				waiting.push({
					outLayerId: outflow.outLayerId,
					quantity: minus(outflow.quantity, quantity),
					value: minus(outflow.value, provisional)
				});
			}
		}

		this.uncovered = waiting;

		const { remainingQuantity: quantity, remainingValue: value } = this.openLayer(inLayerId);
		const quantityBefore = received.remainingQuantity;

		if (quantity !== quantityBefore) {
			this.takeValue({ kind: StockValuationLayerKind.ROUNDING, costOrigin }, [
				{ inLayerId, value: roundingDifference({ value, quantity, quantityBefore, unitCost }, decimals) }
			]);
		}
	}

	/** The rows and the key, given the quantity and the unit cost the key has after the whole movement. */
	finish(quantityAfter: DecimalString, unitCostAfter: DecimalString): ICostingResult {
		const quantity = normalizeDecimalString(quantityAfter);
		const unitCost = roundUnitCost(unitCostAfter);

		return {
			layers: this.layers.map((layer) => ({ ...layer, keyUnitCostAfter: unitCost })),
			consumptions: this.consumptions,
			remaining: [...this.changed].map((id) => this.openLayer(id)),
			key: { quantity, value: this.keyValue, unitCost, openLayers: this.openLayers, uncovered: this.uncovered }
		};
	}

	private openLayer(inLayerId: ID): IOpenLayer {
		const layer = this.open.get(inLayerId);

		if (!layer) {
			throw new Error(`STOCK_COSTING_UNKNOWN_LAYER: ${inLayerId} is not an open layer of this key.`);
		}

		return layer;
	}
}
