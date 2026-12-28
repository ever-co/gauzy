import { DecimalString, StockCostOrigin } from '@gauzy/contracts';
import { IStockInflow } from './costing.types';
import { minus, plus, roundUnitCost, shareOf, times } from './rounding';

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

/** The outflow stock left with, corrections included, in positive figures: the transfer out or the original sale. */
export interface ISourceOutflow {
	quantity: DecimalString;
	unitCost: DecimalString;
	value: DecimalString;
	/** How much of the quantity came in with earlier movements: a transfer or a return can arrive in parts. */
	receivedBefore: DecimalString;
}

export interface IIncomingCostInput {
	kind: StockInflowKind;
	quantity: DecimalString;
	/** The unit cost the document, production or a person gave, and the rate to the organization currency if it needs one. */
	given?: { unitCost: DecimalString; rate?: DecimalString | null } | null;
	outflow?: ISourceOutflow | null;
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
 * The value a part of an outflow brings in: what the outflow is worth up to and including this part, less what it is
 * worth up to it. So the parts add up to the outflow however many there are, and none of them needs to know what an
 * earlier one was booked at.
 */
function valueOfPart(outflow: ISourceOutflow, quantity: DecimalString, decimals: number): DecimalString {
	const upTo = (received: DecimalString) => shareOf(outflow.value, received, outflow.quantity, decimals);

	return minus(upTo(plus(outflow.receivedBefore, quantity)), upTo(outflow.receivedBefore));
}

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
			value: valueOfPart(outflow, quantity, decimals),
			costOrigin: originOfOutflow
		};
	}

	return { unitCost: roundUnitCost(input.keyUnitCost), costOrigin: StockCostOrigin.KEY_COST };
}
