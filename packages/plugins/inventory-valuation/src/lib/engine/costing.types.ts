import {
	DecimalString,
	ID,
	IStockLayerConsumption,
	IStockLayerRemaining,
	IStockValuationLayer,
	StockCorrectionCause,
	StockCostOrigin
} from '@gauzy/contracts';

/**
 * What the costing engine reads and answers.
 *
 * The engine is pure: it is given a valuation key as it stands and one movement, and it answers the rows that
 * movement adds. It loads nothing, writes nothing and never changes what it was given. Each movement is taken as the
 * latest of its key; a movement dated earlier is valued by replaying the key from that date.
 *
 * Every figure is an exact decimal. The engine reads any form of it, as a column holds it (`80.000000`), and answers the
 * shortest one (`80`).
 */

/** An incoming layer that still holds stock. */
export interface IOpenLayer extends Pick<IStockLayerRemaining, 'inLayerId' | 'remainingQuantity' | 'remainingValue'> {
	/** What one open unit costs, landed cost shares included; `remainingValue` is the open quantity at this cost. */
	unitCost: DecimalString;
}

/**
 * The part of an outflow that took the key below zero and that no receipt has covered yet.
 *
 * Both figures are positive and follow from the stored rows: the quantity is the outflow's less its consumptions, the
 * value is the outflow's, with its corrections, less its consumptions.
 */
export interface IUncoveredOutflow {
	outLayerId: ID;
	quantity: DecimalString;
	/** The provisional value the units left at. */
	value: DecimalString;
}

/** A valuation key between two movements. */
export interface ICostingKey {
	/** The key's quantity, read from the stock level; negative while outflows are uncovered. */
	quantity: DecimalString;
	/** The sum of the key's layers. */
	value: DecimalString;
	/** The key's current unit cost, or its last known one while it holds nothing. */
	unitCost: DecimalString;
	/** Every incoming layer that still holds stock, oldest first by business time. */
	openLayers: readonly IOpenLayer[];
	/** Oldest first by business time. */
	uncovered: readonly IUncoveredOutflow[];
}

interface IStockFlow {
	/** Always positive: the direction is the function that is called. */
	quantity: DecimalString;
	/** The standard cost effective at the movement's business time; the standard cost method refuses to run without it. */
	standardUnitCost?: DecimalString | null;
}

/** Stock coming in, with the cost `incomingCostOf` picked for it. */
export interface IStockInflow extends IStockFlow {
	unitCost: DecimalString;
	/**
	 * The exact value carried over from the source; the quantity at the unit cost when omitted. It wins over the unit
	 * cost: where rounding cannot explain the difference, the stock is held at the value divided by the quantity.
	 */
	value?: DecimalString | null;
	costOrigin: StockCostOrigin;
}

/** Stock going out; the costing method gives its cost. */
export type IStockOutflow = IStockFlow;

export interface ICostingOptions {
	/** The decimal places of the organization's currency. */
	decimals: number;
	/** Gives the id of each layer the movement appends, so consumptions can name layers that are not stored yet. */
	newLayerId: () => ID;
}

/** A layer to append. Its value is the change of the key's value, so the layers of a key always add up to it. */
export interface ILayerDraft extends Pick<
	IStockValuationLayer,
	'kind' | 'quantity' | 'unitCost' | 'value' | 'keyValueAfter' | 'keyUnitCostAfter'
> {
	id: ID;
	costOrigin: StockCostOrigin;
	/** On a correction layer: the outflow it corrects, and why. */
	correctsLayerId?: ID;
	cause?: StockCorrectionCause;
	/** On a price variance layer: the standard cost it was measured against. */
	standardUnitCost?: DecimalString;
}

/**
 * What a layer takes out of an incoming layer. A rounding or price variance layer takes value and no quantity, which
 * is what keeps an incoming layer's remaining value equal to its value less its consumptions.
 */
export type ILayerConsumptionDraft = Pick<
	IStockLayerConsumption,
	'outLayerId' | 'inLayerId' | 'quantity' | 'unitCost' | 'value'
>;

export interface ICostingResult {
	/** The layers to append, in this order; the movement's own layer is the first. */
	layers: ILayerDraft[];
	consumptions: ILayerConsumptionDraft[];
	/** Each remaining row the movement created or changed, emptied ones included. */
	remaining: IOpenLayer[];
	/** The key after the movement: what the next movement is given. */
	key: ICostingKey;
}

/** One way of costing the outflows of a key. */
export interface ICostingMethod {
	inflow(key: ICostingKey, movement: IStockInflow, options: ICostingOptions): ICostingResult;
	outflow(key: ICostingKey, movement: IStockOutflow, options: ICostingOptions): ICostingResult;
}
