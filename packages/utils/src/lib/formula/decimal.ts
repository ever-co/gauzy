/**
 * Exact decimals on `BigInt`.
 *
 * A formula computes money, so no value ever passes through a binary floating point number: `0.1 + 0.2` is `0.3`
 * here. A decimal is an integer of units and the number of digits after the point; `12.50` is 125 units at scale 1,
 * because trailing zeroes carry nothing and are dropped, so two equal amounts always have one form.
 */

/** An exact decimal: `units / 10 ** scale`. */
export interface IDecimal {
	readonly units: bigint;
	readonly scale: number;
}

/** How a decimal is rounded where it must lose digits. */
export enum DecimalRounding {
	/** To the nearest, a half going away from zero: 2.5 is 3 and -2.5 is -3. */
	HALF_AWAY_FROM_ZERO = 'HALF_AWAY_FROM_ZERO',
	/** Toward positive infinity: 2.1 is 3 and -2.9 is -2. */
	CEILING = 'CEILING',
	/** Toward negative infinity: 2.9 is 2 and -2.1 is -3. */
	FLOOR = 'FLOOR'
}

/**
 * The text form of a decimal: an optional sign, digits, and an optional fraction of at least one digit. Exponents
 * are refused: a value that needs one is not a value a formula should receive as a `number`.
 */
const DECIMAL_SYNTAX = /^[+-]?\d+(\.\d+)?$/;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const TEN = BigInt(10);

/** The decimal zero. */
export const ZERO_DECIMAL: IDecimal = { units: ZERO, scale: 0 };

/**
 * @param exponent A whole number, zero or above.
 * @returns Ten to that power.
 */
function pow10(exponent: number): bigint {
	return TEN ** BigInt(exponent);
}

/**
 * @param value A bigint.
 * @returns Its absolute value.
 */
function absolute(value: bigint): bigint {
	if (value < ZERO) {
		return -value;
	}

	return value;
}

/**
 * @param units Units at a scale.
 * @param scale The scale.
 * @returns The same value in its one form, without trailing fractional zeroes.
 */
export function decimalOf(units: bigint, scale: number): IDecimal {
	let normalizedUnits = units;
	let normalizedScale = scale;

	while (normalizedScale > 0 && normalizedUnits % TEN === ZERO) {
		normalizedUnits /= TEN;
		normalizedScale -= 1;
	}

	return { units: normalizedUnits, scale: normalizedScale };
}

/**
 * @param value A whole number held as a `number`.
 * @returns The decimal.
 */
export function decimalFromInteger(value: number): IDecimal {
	return { units: BigInt(value), scale: 0 };
}

/**
 * @param value A `number`, a `bigint` or the text of a decimal.
 * @returns The text it is read from, or null when it cannot be one.
 */
function decimalText(value: unknown): string | null {
	if (typeof value === 'bigint') {
		return value.toString();
	}

	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			return null;
		}

		// The shortest form that reads back as the same double, which is what a person typed; an exponent form such as
		// `1e-7` is refused by the syntax below rather than expanded.
		return String(value);
	}

	if (typeof value === 'string') {
		return value.trim();
	}

	return null;
}

/** The digits of a decimal's text that carry its value. */
interface IDecimalParts {
	negative: boolean;

	/** The digits before the point, without leading zeroes: empty for a value below one. */
	integer: string;

	/** The digits after the point, without trailing zeroes. */
	fraction: string;
}

/** The most digits a decimal may carry on each side of its point. */
export interface IDecimalDigitLimits {
	integerDigits: number;
	fractionDigits: number;
}

/** A decimal read within digit limits, or why it was not. */
export type BoundedDecimal =
	{ ok: true; decimal: IDecimal } | { ok: false; reason: 'NOT_A_DECIMAL' | 'TOO_MANY_DIGITS' };

/**
 * @param digits Decimal digits.
 * @returns The digits without their leading zeroes, counted in one pass rather than by a pattern that backtracks.
 */
function withoutLeadingZeroes(digits: string): string {
	let start = 0;

	while (start < digits.length && digits[start] === '0') {
		start += 1;
	}

	return digits.slice(start);
}

/**
 * @param digits Decimal digits.
 * @returns The digits without their trailing zeroes.
 */
function withoutTrailingZeroes(digits: string): string {
	let end = digits.length;

	while (end > 0 && digits[end - 1] === '0') {
		end -= 1;
	}

	return digits.slice(0, end);
}

/**
 * @param value A `bigint`, a finite `number`, or a text such as `"-12.50"`.
 * @returns The digits that carry its value, read on its text, or null when it is not a decimal.
 */
function decimalParts(value: unknown): IDecimalParts | null {
	const text = decimalText(value);

	if (text === null || !DECIMAL_SYNTAX.test(text)) {
		return null;
	}

	const negative = text.startsWith('-');
	let unsigned = text;

	if (negative || text.startsWith('+')) {
		unsigned = text.slice(1);
	}

	const [integerPart, fractionPart = ''] = unsigned.split('.');

	return { negative, integer: withoutLeadingZeroes(integerPart), fraction: withoutTrailingZeroes(fractionPart) };
}

/**
 * @param parts The digits that carry a decimal's value.
 * @returns The decimal, already in its one form: its fraction has no trailing zero.
 */
function decimalFromParts(parts: IDecimalParts): IDecimal {
	const digits = `${parts.integer}${parts.fraction}`;
	let units = ZERO;

	if (digits !== '') {
		units = BigInt(digits);
	}

	if (parts.negative) {
		units = -units;
	}

	return { units, scale: parts.fraction.length };
}

/**
 * Reads a decimal.
 *
 * @param value A `bigint`, a finite `number`, or a text such as `"-12.50"` (surrounding white space ignored).
 * @returns The decimal, or null when the value is not one.
 */
export function parseDecimal(value: unknown): IDecimal | null {
	const parts = decimalParts(value);

	if (parts === null) {
		return null;
	}

	return decimalFromParts(parts);
}

/**
 * Reads a decimal that must fit digit limits, as a value a formula receives must.
 *
 * The digits are counted on the text, leading zeroes and trailing fractional zeroes left out, before any integer is
 * built: a value of ten thousand digits costs one reading of its text, and the integers built never exceed the
 * limits.
 *
 * @param value A `bigint`, a finite `number`, or a text such as `"-12.50"`.
 * @param limits The most digits allowed before and after the point.
 * @returns The decimal, or why it was not read: not a decimal, or more digits than the limits allow.
 */
export function parseBoundedDecimal(value: unknown, limits: IDecimalDigitLimits): BoundedDecimal {
	const parts = decimalParts(value);

	if (parts === null) {
		return { ok: false, reason: 'NOT_A_DECIMAL' };
	}

	const integerFits = parts.integer.length <= limits.integerDigits;
	const fractionFits = parts.fraction.length <= limits.fractionDigits;

	if (!integerFits || !fractionFits) {
		return { ok: false, reason: 'TOO_MANY_DIGITS' };
	}

	return { ok: true, decimal: decimalFromParts(parts) };
}

/**
 * @param decimal A decimal.
 * @returns Its text: no leading zeroes, no trailing fractional zeroes, `-` for a negative value.
 */
export function formatDecimal(decimal: IDecimal): string {
	const normalized = decimalOf(decimal.units, decimal.scale);
	const negative = normalized.units < ZERO;
	const digits = absolute(normalized.units)
		.toString()
		.padStart(normalized.scale + 1, '0');
	let sign = '';

	if (negative) {
		sign = '-';
	}

	if (normalized.scale === 0) {
		return `${sign}${digits}`;
	}

	const point = digits.length - normalized.scale;

	return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * @param left A decimal.
 * @param right Another decimal.
 * @returns Both as units at the larger of their scales, and that scale.
 */
function aligned(left: IDecimal, right: IDecimal): { left: bigint; right: bigint; scale: number } {
	const scale = Math.max(left.scale, right.scale);

	return {
		left: left.units * pow10(scale - left.scale),
		right: right.units * pow10(scale - right.scale),
		scale
	};
}

/**
 * @param left A decimal.
 * @param right Another decimal.
 * @returns -1, 0 or 1 as the left one is below, equal to or above the right one.
 */
export function compareDecimals(left: IDecimal, right: IDecimal): -1 | 0 | 1 {
	const both = aligned(left, right);

	if (both.left === both.right) {
		return 0;
	}

	if (both.left < both.right) {
		return -1;
	}

	return 1;
}

/**
 * @param left A decimal.
 * @param right Another decimal.
 * @returns The exact sum.
 */
export function addDecimals(left: IDecimal, right: IDecimal): IDecimal {
	const both = aligned(left, right);

	return decimalOf(both.left + both.right, both.scale);
}

/**
 * @param left A decimal.
 * @param right The decimal to take away.
 * @returns The exact difference.
 */
export function subtractDecimals(left: IDecimal, right: IDecimal): IDecimal {
	const both = aligned(left, right);

	return decimalOf(both.left - both.right, both.scale);
}

/**
 * @param left A decimal.
 * @param right Another decimal.
 * @returns The exact product.
 */
export function multiplyDecimals(left: IDecimal, right: IDecimal): IDecimal {
	return decimalOf(left.units * right.units, left.scale + right.scale);
}

/**
 * @param decimal A decimal.
 * @returns Its opposite.
 */
export function negateDecimal(decimal: IDecimal): IDecimal {
	return decimalOf(-decimal.units, decimal.scale);
}

/**
 * @param decimal A decimal.
 * @returns Its absolute value.
 */
export function absoluteDecimal(decimal: IDecimal): IDecimal {
	return decimalOf(absolute(decimal.units), decimal.scale);
}

/**
 * @param decimal A decimal.
 * @returns True when it is zero.
 */
export function isZeroDecimal(decimal: IDecimal): boolean {
	return decimal.units === ZERO;
}

/**
 * Divides two integers and rounds the quotient to a whole number.
 *
 * @param numerator The integer divided.
 * @param denominator The integer dividing it, not zero.
 * @param rounding How the quotient is rounded.
 * @returns The rounded quotient.
 */
function roundedQuotient(numerator: bigint, denominator: bigint, rounding: DecimalRounding): bigint {
	let dividend = numerator;
	let divisor = denominator;

	if (divisor < ZERO) {
		dividend = -dividend;
		divisor = -divisor;
	}

	const truncated = dividend / divisor;
	const remainder = dividend % divisor;

	if (remainder === ZERO) {
		return truncated;
	}

	switch (rounding) {
		case DecimalRounding.CEILING:
			return roundTowardCeiling(truncated, dividend);
		case DecimalRounding.FLOOR:
			return roundTowardFloor(truncated, dividend);
		default:
			return roundHalfAwayFromZero(truncated, remainder, divisor, dividend);
	}
}

/**
 * @param truncated A quotient truncated toward zero, with a remainder.
 * @param dividend The dividend, whose sign is the quotient's.
 * @returns The quotient rounded toward positive infinity.
 */
function roundTowardCeiling(truncated: bigint, dividend: bigint): bigint {
	if (dividend > ZERO) {
		return truncated + ONE;
	}

	return truncated;
}

/**
 * @param truncated A quotient truncated toward zero, with a remainder.
 * @param dividend The dividend, whose sign is the quotient's.
 * @returns The quotient rounded toward negative infinity.
 */
function roundTowardFloor(truncated: bigint, dividend: bigint): bigint {
	if (dividend < ZERO) {
		return truncated - ONE;
	}

	return truncated;
}

/**
 * @param truncated A quotient truncated toward zero.
 * @param remainder Its remainder, not zero.
 * @param divisor The positive divisor.
 * @param dividend The dividend, whose sign is the quotient's.
 * @returns The quotient rounded to the nearest, a half going away from zero.
 */
function roundHalfAwayFromZero(truncated: bigint, remainder: bigint, divisor: bigint, dividend: bigint): bigint {
	if (absolute(remainder) * TWO < divisor) {
		return truncated;
	}

	if (dividend < ZERO) {
		return truncated - ONE;
	}

	return truncated + ONE;
}

/**
 * @param dividend The decimal divided.
 * @param divisor The decimal dividing it.
 * @param scale The digits the quotient keeps after its point.
 * @param rounding How the quotient loses the digits beyond them.
 * @returns The quotient, or null when the divisor is zero.
 */
export function divideDecimals(
	dividend: IDecimal,
	divisor: IDecimal,
	scale: number,
	rounding: DecimalRounding = DecimalRounding.HALF_AWAY_FROM_ZERO
): IDecimal | null {
	if (isZeroDecimal(divisor)) {
		return null;
	}

	// dividend / divisor = (du / 10^ds) / (vu / 10^vs); at `scale` its units are du * 10^(vs + scale) / (vu * 10^ds).
	const numerator = dividend.units * pow10(divisor.scale + scale);
	const denominator = divisor.units * pow10(dividend.scale);

	return decimalOf(roundedQuotient(numerator, denominator, rounding), scale);
}

/**
 * @param decimal A decimal.
 * @param scale The digits it keeps after its point.
 * @param rounding How it loses the digits beyond them.
 * @returns The rounded decimal; the same one when it has no digit to lose.
 */
export function roundDecimal(
	decimal: IDecimal,
	scale: number,
	rounding: DecimalRounding = DecimalRounding.HALF_AWAY_FROM_ZERO
): IDecimal {
	if (decimal.scale <= scale) {
		return decimal;
	}

	const units = roundedQuotient(decimal.units, pow10(decimal.scale - scale), rounding);

	return decimalOf(units, scale);
}

/**
 * @param decimal A decimal.
 * @returns How many digits it has before its point, zero for a value below one.
 */
export function integerDigitCount(decimal: IDecimal): number {
	const whole = absolute(decimal.units) / pow10(decimal.scale);

	if (whole === ZERO) {
		return 0;
	}

	return whole.toString().length;
}

/**
 * @param decimal A decimal.
 * @returns The decimal as a `number` when it is a whole number a `number` holds exactly, or null.
 */
export function decimalToSafeInteger(decimal: IDecimal): number | null {
	if (decimal.scale !== 0) {
		return null;
	}

	const value = Number(decimal.units);

	if (!Number.isSafeInteger(value)) {
		return null;
	}

	return value;
}
