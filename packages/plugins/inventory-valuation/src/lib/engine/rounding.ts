import { DecimalString, RoundingMode } from '@gauzy/contracts';
import {
	IParsedDecimal,
	STORAGE_SCALE,
	addDecimalStrings,
	compareDecimalStrings,
	divideDecimalUnits,
	formatDecimalUnits,
	multiplyDecimalUnits,
	normalizeDecimalString,
	parseDecimalString,
	pow10,
	roundingStrategies,
	subtractDecimalStrings
} from '@gauzy/core';

/**
 * Where the costing engine rounds: unit costs to six decimals, values to the currency's minor unit. Everything goes
 * through the platform's rounding strategy, and everything in between is exact.
 */

/** Digits a quotient carries before it is rounded, so a cut-off quotient cannot be mistaken for a tie. */
const QUOTIENT_SCALE = 18;

export const plus = (left: DecimalString, right: DecimalString): DecimalString =>
	normalizeDecimalString(addDecimalStrings(left, right));

export const minus = (left: DecimalString, right: DecimalString): DecimalString =>
	normalizeDecimalString(subtractDecimalStrings(left, right));

export const negate = (value: DecimalString): DecimalString => minus('0', value);

export const isZero = (value: DecimalString): boolean => compareDecimalStrings(value, '0') === 0;

export const isPositive = (value: DecimalString): boolean => compareDecimalStrings(value, '0') > 0;

export const isNegative = (value: DecimalString): boolean => compareDecimalStrings(value, '0') < 0;

export const smallerOf = (left: DecimalString, right: DecimalString): DecimalString =>
	compareDecimalStrings(left, right) <= 0 ? left : right;

const product = (left: DecimalString, right: DecimalString): IParsedDecimal =>
	multiplyDecimalUnits(parseDecimalString(left), parseDecimalString(right));

/** Adds up as integers and writes one decimal, because a key can have thousands of open layers. */
function total(parts: readonly IParsedDecimal[]): DecimalString {
	const scale = parts.reduce((widest, part) => Math.max(widest, part.scale), 0);
	const units = parts.reduce((all, part) => all + part.units * pow10(scale - part.scale), 0n);

	return normalizeDecimalString(formatDecimalUnits(units, scale));
}

export const sum = (values: readonly DecimalString[]): DecimalString =>
	total(values.map((value) => parseDecimalString(value)));

/** The exact product, never rounded. */
export const times = (left: DecimalString, right: DecimalString): DecimalString => total([product(left, right)]);

/** What quantities cost together at their own unit costs, never rounded. */
export const costOf = (parts: readonly { quantity: DecimalString; unitCost: DecimalString }[]): DecimalString =>
	total(parts.map(({ quantity, unitCost }) => product(quantity, unitCost)));

function dividedBy(dividend: DecimalString, divisor: DecimalString): DecimalString {
	const units = divideDecimalUnits(parseDecimalString(dividend), parseDecimalString(divisor), QUOTIENT_SCALE);

	return formatDecimalUnits(units, QUOTIENT_SCALE);
}

function round(amount: DecimalString, scale: number): DecimalString {
	return normalizeDecimalString(roundingStrategies.active.round(amount, scale, RoundingMode.HALF_UP));
}

export const roundUnitCost = (unitCost: DecimalString): DecimalString => round(unitCost, STORAGE_SCALE);

export const roundValue = (value: DecimalString, decimals: number): DecimalString => round(value, decimals);

/** What a quantity is worth at a unit cost, in whole minor units. */
export const valueOf = (quantity: DecimalString, unitCost: DecimalString, decimals: number): DecimalString =>
	roundValue(times(quantity, unitCost), decimals);

/**
 * What a quantity adds to the worth of a quantity valued before it at the same unit cost. The two then add up to the
 * worth of both together, where rounding each by itself can be a minor unit off.
 */
export const valueOnTopOf = (
	before: DecimalString,
	quantity: DecimalString,
	unitCost: DecimalString,
	decimals: number
): DecimalString => minus(valueOf(plus(before, quantity), unitCost, decimals), valueOf(before, unitCost, decimals));

export const unitCostOf = (value: DecimalString, quantity: DecimalString): DecimalString =>
	roundUnitCost(dividedBy(value, quantity));

const sizeOf = (value: DecimalString): DecimalString => (isNegative(value) ? negate(value) : value);

/** What rounding can be off by: half minor units for the rounded values, half of the unit cost's last digit for each unit. */
const roundingLimit = (quantity: DecimalString, roundedValues: number, decimals: number): DecimalString =>
	plus(
		formatDecimalUnits(BigInt(5 * roundedValues), decimals + 1),
		times(quantity, formatDecimalUnits(5n, STORAGE_SCALE + 1))
	);

/**
 * The unit cost at which stock that came in with an exact value is held.
 *
 * That is the one it came with, unless the value is further from it than one rounding explains. An outflow of many
 * small layers adds up a rounded value for each, so its value can be cents away from its quantity at its unit cost;
 * held at that cost, the cents would stay behind in the key's value after the last unit has left.
 */
export function heldUnitCostOf(
	value: DecimalString,
	quantity: DecimalString,
	unitCost: DecimalString,
	decimals: number
): DecimalString {
	const difference = sizeOf(minus(value, times(quantity, unitCost)));

	return compareDecimalStrings(difference, roundingLimit(quantity, 1, decimals)) <= 0
		? unitCost
		: unitCostOf(value, quantity);
}

/** The share of a value that belongs to a part of its quantity, in whole minor units. */
export const shareOf = (
	value: DecimalString,
	part: DecimalString,
	whole: DecimalString,
	decimals: number
): DecimalString => roundValue(dividedBy(times(value, part), whole), decimals);

/** Splits a value over quantities into whole minor units that add up to it exactly. */
export const splitValue = (value: DecimalString, quantities: DecimalString[], decimals: number): DecimalString[] =>
	roundingStrategies.active
		.allocate(value, quantities, decimals, RoundingMode.HALF_UP)
		.map((part) => normalizeDecimalString(part));

/** Stock after an outflow was taken from it. */
export interface IHeldStock {
	/** The value it still carries. */
	value: DecimalString;
	/** The quantity left. */
	quantity: DecimalString;
	/** The quantity before the outflow. */
	quantityBefore: DecimalString;
	unitCost: DecimalString;
}

/**
 * The value rounding left on stock beyond what its quantity is worth at its unit cost, for a rounding layer to take.
 *
 * Only what rounding can explain counts, with three rounded values involved: what the stock came in at, what left and
 * what the rest is worth. A larger difference is a disagreement between quantity and value. It is answered as zero, so
 * it stays in the key's value, where the integrity checks find it, and is not booked as rounding.
 */
export function roundingDifference(stock: IHeldStock, decimals: number): DecimalString {
	const difference = minus(stock.value, valueOf(stock.quantity, stock.unitCost, decimals));
	const limit = roundingLimit(stock.quantityBefore, 3, decimals);

	return compareDecimalStrings(sizeOf(difference), limit) <= 0 ? difference : '0';
}
