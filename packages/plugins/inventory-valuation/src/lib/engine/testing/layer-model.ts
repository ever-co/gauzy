import { CostingLedger, IGeneratedMovement } from './costing-ledger';

/** `outflow <- inflow: quantity`, with movements named by their position among the outflows or the inflows. */
type Consumptions = Record<string, number>;

const inThousandths = (quantity: string): number => Math.round(Number(quantity) * 1000);

/**
 * Which receipt each outflow must end up consuming, worked out from quantities alone and in whole thousandths: a
 * second, much simpler way to the answer the layer methods give.
 */
export function consumptionsExpectedOf(
	movements: readonly IGeneratedMovement[],
	consume: 'oldest' | 'newest'
): Consumptions {
	const stock: { inflow: number; left: number }[] = [];
	const owed: { outflow: number; left: number }[] = [];
	const consumptions: Consumptions = {};
	let inflows = 0;
	let outflows = 0;

	const move = (outflow: number, inflow: number, quantity: number) =>
		(consumptions[`${outflow} <- ${inflow}`] = (consumptions[`${outflow} <- ${inflow}`] ?? 0) + quantity);

	for (const { direction, quantity } of movements) {
		let left = inThousandths(quantity);

		if (direction === 'IN') {
			const inflow = inflows++;
			while (left > 0 && owed.length > 0) {
				const taken = Math.min(left, owed[0].left);
				move(owed[0].outflow, inflow, taken);
				left -= taken;
				if ((owed[0].left -= taken) === 0) owed.shift();
			}
			if (left > 0) stock.push({ inflow, left });
		} else {
			const outflow = outflows++;
			while (left > 0 && stock.length > 0) {
				const at = consume === 'oldest' ? 0 : stock.length - 1;
				const taken = Math.min(left, stock[at].left);
				move(outflow, stock[at].inflow, taken);
				left -= taken;
				if ((stock[at].left -= taken) === 0) stock.splice(at, 1);
			}
			if (left > 0) owed.push({ outflow, left });
		}
	}

	return consumptions;
}

/** The quantities a ledger's outflows consumed, in the model's terms. */
export function consumptionsOf(ledger: CostingLedger): Consumptions {
	const inflows = ledger.inflows.map(({ id }) => id);

	return Object.fromEntries(
		ledger.outflows.flatMap(({ id }, outflow) =>
			ledger
				.consumedBy(id)
				.map(({ inLayerId, quantity }) => [
					`${outflow} <- ${inflows.indexOf(inLayerId)}`,
					inThousandths(quantity)
				])
		)
	);
}

/** Runs a layer method over a sequence and holds it against the model and against each receipt's own cost. */
export function expectLayerCosting(
	ledger: CostingLedger,
	movements: readonly IGeneratedMovement[],
	consume: 'oldest' | 'newest'
): void {
	const minorUnit = 10 ** -ledger.decimals;

	for (const { direction, quantity, unitCost } of movements) {
		if (direction === 'IN') {
			ledger.receive(quantity, unitCost);
		} else {
			ledger.issue(quantity);
		}

		ledger.expectToAddUp();

		// What is open is worth its quantity at its own cost, and an emptied layer is worth nothing.
		for (const row of ledger.remaining.values()) {
			const worth = Number(row.remainingQuantity) * Number(row.unitCost);
			expect(Math.abs(Number(row.remainingValue) - worth)).toBeLessThanOrEqual(minorUnit * 0.5 + 1e-9);
		}
	}

	expect(consumptionsOf(ledger)).toEqual(consumptionsExpectedOf(movements, consume));

	const costOf = new Map(ledger.inflows.map(({ id, unitCost }) => [id, unitCost]));
	for (const { quantity, unitCost, value, inLayerId } of ledger.consumptions.filter((c) => c.quantity !== '0')) {
		expect(unitCost).toBe(costOf.get(inLayerId));
		expect(Math.abs(Number(value) - Number(quantity) * Number(unitCost))).toBeLessThanOrEqual(minorUnit + 1e-9);
	}
}
