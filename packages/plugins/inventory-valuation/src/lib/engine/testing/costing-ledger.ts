import { DecimalString, ID, StockCostOrigin, StockValuationLayerKind } from '@gauzy/contracts';
import { addDecimalStrings, normalizeDecimalString } from '@gauzy/core';
import {
	ICostingKey,
	ICostingMethod,
	ICostingResult,
	ILayerConsumptionDraft,
	ILayerDraft,
	IOpenLayer,
	IStockInflow
} from '../costing.types';

const { MOVEMENT, CORRECTION } = StockValuationLayerKind;

export const sumOf = (values: DecimalString[]): DecimalString =>
	normalizeDecimalString(values.reduce((sum, value) => addDecimalStrings(sum, value), '0'));

export const negated = (value: DecimalString): DecimalString =>
	value.startsWith('-') ? value.slice(1) : sumOf([value]) === '0' ? '0' : `-${value}`;

function deepFreeze<T>(value: T): T {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		Object.values(value).forEach(deepFreeze);
	}
	return value;
}

/**
 * Stores what a costing method answers the way the tables do: layers and consumptions are only ever added, and the
 * remaining rows are overwritten. Everything handed out or stored is frozen, so a method that changes a stored layer
 * or its own input throws.
 */
export class CostingLedger {
	readonly layers: ILayerDraft[] = [];
	readonly consumptions: ILayerConsumptionDraft[] = [];
	readonly remaining = new Map<ID, IOpenLayer>();
	key: ICostingKey;

	private readonly options: { decimals: number; newLayerId: () => ID };

	constructor(
		private readonly method: ICostingMethod,
		readonly decimals = 2,
		key: Partial<ICostingKey> = {}
	) {
		let next = 0;
		this.options = { decimals, newLayerId: () => `L${++next}` };
		this.key = deepFreeze({ quantity: '0', value: '0', unitCost: '0', openLayers: [], uncovered: [], ...key });
	}

	receive(quantity: DecimalString, unitCost: DecimalString, rest: Partial<IStockInflow> = {}): ICostingResult {
		const movement = { quantity, unitCost, costOrigin: StockCostOrigin.SOURCE_DOCUMENT, ...rest };
		return this.store(this.method.inflow(this.key, deepFreeze(movement), this.options));
	}

	issue(quantity: DecimalString, standardUnitCost?: DecimalString): ICostingResult {
		return this.store(this.method.outflow(this.key, deepFreeze({ quantity, standardUnitCost }), this.options));
	}

	/** Each layer as `[kind, quantity, unit cost, value]`, in the order they were appended. */
	get rows(): [StockValuationLayerKind, DecimalString, DecimalString, DecimalString][] {
		return this.layers.map(({ kind, quantity, unitCost, value }) => [kind, quantity, unitCost, value]);
	}

	get inflows(): ILayerDraft[] {
		return this.layers.filter(({ kind, quantity }) => kind === MOVEMENT && !quantity.startsWith('-'));
	}

	get outflows(): ILayerDraft[] {
		return this.layers.filter(({ kind, quantity }) => kind === MOVEMENT && quantity.startsWith('-'));
	}

	consumedBy(outLayerId: ID): ILayerConsumptionDraft[] {
		return this.consumptions.filter((consumption) => consumption.outLayerId === outLayerId);
	}

	/** What a costing method must keep true after every movement, whatever its cost rule is. */
	expectToAddUp(): void {
		const { key, layers, consumptions } = this;

		// The key's value is the sum of its layers, and each layer states it as of itself.
		let running = '0';
		for (const layer of layers) {
			running = sumOf([running, layer.value]);
			expect(layer.keyValueAfter).toBe(running);
		}
		expect(key.value).toBe(running);
		expect(layers.at(-1)?.keyUnitCostAfter).toBe(key.unitCost);

		// Each remaining row is its layer less its consumptions, in quantity and in value.
		for (const layer of this.inflows) {
			const taken = consumptions.filter(({ inLayerId }) => inLayerId === layer.id);
			const row = this.remaining.get(layer.id);
			expect(row?.remainingQuantity).toBe(sumOf([layer.quantity, ...taken.map((c) => negated(c.quantity))]));
			expect(row?.remainingValue).toBe(sumOf([layer.value, ...taken.map((c) => negated(c.value))]));
		}

		// Each outflow consumed exactly what left, less the part that still waits for a receipt.
		for (const layer of this.outflows) {
			const corrections = layers.filter(
				({ kind, correctsLayerId }) => kind === CORRECTION && correctsLayerId === layer.id
			);
			const waiting = key.uncovered.filter(({ outLayerId }) => outLayerId === layer.id);
			const parts = [...this.consumedBy(layer.id), ...waiting];
			expect(sumOf(parts.map(({ quantity }) => quantity))).toBe(negated(layer.quantity));
			expect(sumOf(parts.map(({ value }) => value))).toBe(
				negated(sumOf([layer, ...corrections].map(({ value }) => value)))
			);
		}

		// Open layers less uncovered outflows are the key, in quantity and in value.
		const rows = [...this.remaining.values()];
		expect(sumOf(layers.map(({ quantity }) => quantity))).toBe(key.quantity);
		expect(sumOf([...rows.map((r) => r.remainingQuantity), ...key.uncovered.map((u) => negated(u.quantity))])).toBe(
			key.quantity
		);
		expect(sumOf([...rows.map((r) => r.remainingValue), ...key.uncovered.map((u) => negated(u.value))])).toBe(
			key.value
		);
		expect(key.openLayers).toEqual(rows.filter(({ remainingQuantity }) => remainingQuantity !== '0'));

		for (const { value, unitCost } of [...layers, ...consumptions]) {
			expect(value.split('.')[1]?.length ?? 0).toBeLessThanOrEqual(this.decimals);
			expect(unitCost.split('.')[1]?.length ?? 0).toBeLessThanOrEqual(6);
		}
	}

	private store(result: ICostingResult): ICostingResult {
		deepFreeze(result);
		this.layers.push(...result.layers);
		this.consumptions.push(...result.consumptions);
		result.remaining.forEach((row) => this.remaining.set(row.inLayerId, row));
		this.key = result.key;
		return result;
	}
}

export interface IGeneratedMovement {
	direction: 'IN' | 'OUT';
	quantity: DecimalString;
	/** The cost of an inflow, up to six decimals and sometimes far below a minor unit. */
	unitCost: DecimalString;
}

/** A repeatable pseudo-random sequence (mulberry32), so a failing sequence can be run again from its seed. */
export function randomFrom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

/** Receipts and issues of whole and fractional quantities, in which the stock goes below zero and back many times. */
export function movementsFrom(seed: number, count = 40): IGeneratedMovement[] {
	const random = randomFrom(seed);
	const upTo = (max: number) => 1 + Math.floor(random() * max);
	// Below a cent, below 9 and below 900, in millionths.
	const highestCosts = [9_000, 9_000_000, 900_000_000];

	return Array.from({ length: count }, () => ({
		direction: random() < 0.45 ? 'IN' : 'OUT',
		quantity: String(random() < 0.7 ? upTo(20) : upTo(20_000) / 1000),
		unitCost: (upTo(highestCosts[upTo(3) - 1]) / 1_000_000).toFixed(6)
	}));
}

/** Every seed the property specs run; each fails under its own name. */
export const SEEDS = Array.from({ length: 40 }, (_, index) => index + 1);
/** Currencies with no, two and three decimal places take turns over the seeds. */
export const decimalsOf = (seed: number): number => [0, 2, 3][seed % 3];
