import { DecimalString, StockCostOrigin } from '@gauzy/contracts';
import { IStockInflow } from './costing.types';
import { roundUnitCost, shareOf, times } from './rounding';

/** Why stock comes in, which decides where its cost is read from. */
export enum StockInflowKind {
	/** A goods receipt or a receipt document. */
	RECEIPT = 'RECEIPT',
	TRANSFER_IN = 'TRANSFER_IN',
	CUSTOMER_RETURN = 'CUSTOMER_RETURN',
	PRODUCTION = 'PRODUCTION',
	/** Found by a count, or added by an adjustment. */
	INCREASE = 'INCREASE',
	OPENING = 'OPENING'
}

export interface IIncomingCostInput {
	kind: StockInflowKind;
	quantity: DecimalString;
	/** The unit cost the document, production or a person gave, and the rate to the organization currency if it needs one. */
	given?: { unitCost: DecimalString; rate?: DecimalString | null } | null;
	/** The outflow the stock left with, corrections included, in positive figures: the transfer out or the original sale. */
	outflow?: { quantity: DecimalString; unitCost: DecimalString; value: DecimalString } | null;
	/** The key's current unit cost. */
	keyUnitCost: DecimalString;
	/** The decimal places of the organization's currency. */
	decimals: number;
}

/** What the cost a document, production or a person gave is recorded as; the other kinds read their outflow's cost. */
const ORIGIN_OF_GIVEN_COST: Partial<Record<StockInflowKind, StockCostOrigin>> = {
	[StockInflowKind.RECEIPT]: StockCostOrigin.SOURCE_DOCUMENT,
	[StockInflowKind.PRODUCTION]: StockCostOrigin.PRODUCTION,
	[StockInflowKind.INCREASE]: StockCostOrigin.STATED,
	[StockInflowKind.OPENING]: StockCostOrigin.STATED
};

const ORIGIN_OF_OUTFLOW_COST: Partial<Record<StockInflowKind, StockCostOrigin>> = {
	[StockInflowKind.TRANSFER_IN]: StockCostOrigin.TRANSFER_OUTFLOW,
	[StockInflowKind.CUSTOMER_RETURN]: StockCostOrigin.ORIGINAL_OUTFLOW
};

/**
 * Picks the cost of incoming stock: the cost of its own source, else the key's current cost.
 *
 * A cost of zero is a cost (free goods), so only a missing one falls through. Stock that comes back from an outflow
 * also carries that outflow's value, or its share of it, so a transfer moves exactly the value that left even where six
 * decimals of unit cost cannot express it.
 */
export function incomingCostOf(input: IIncomingCostInput): Pick<IStockInflow, 'unitCost' | 'value' | 'costOrigin'> {
	const { kind, quantity, given, outflow, decimals } = input;
	const originOfGiven = ORIGIN_OF_GIVEN_COST[kind];
	const originOfOutflow = ORIGIN_OF_OUTFLOW_COST[kind];

	if (given && originOfGiven) {
		return { unitCost: roundUnitCost(times(given.unitCost, given.rate ?? '1')), costOrigin: originOfGiven };
	}

	if (outflow && originOfOutflow) {
		return {
			unitCost: roundUnitCost(outflow.unitCost),
			value: shareOf(outflow.value, quantity, outflow.quantity, decimals),
			costOrigin: originOfOutflow
		};
	}

	return { unitCost: roundUnitCost(input.keyUnitCost), costOrigin: StockCostOrigin.KEY_COST };
}
