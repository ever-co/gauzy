import { DecimalValue } from './tax-ui.models';

const DECIMAL = /^(-?)(\d+)(?:\.(\d*))?$/;

/** A number with all its digits: a very small or very large one is written with an exponent (`1e-13`). */
function plainNumber(value: number): string {
	const [digits, exponent] = String(value).split('e');
	return exponent ? (shifted(digits, Number(exponent)) ?? '') : digits;
}

function written(sign: string, integer: string, fraction: string): string {
	const whole = integer.replace(/^0+(?=\d)/, '');
	const decimals = fraction.replace(/0+$/, '');
	const text = decimals ? `${whole}.${decimals}` : whole;
	return text === '0' ? text : `${sign}${text}`;
}

/** A decimal without an exponent and without padding zeros (`0.200000` is `0.2`), or null when it is no decimal. */
export function decimalText(value: DecimalValue | null | undefined): string | null {
	if (value === null || value === undefined || value === '') return null;
	const match = DECIMAL.exec(typeof value === 'number' ? plainNumber(value) : value.trim());
	return match ? written(match[1], match[2], match[3] ?? '') : null;
}

/** How many decimals a value has; an unreadable one has none. */
export function decimalsOf(value: DecimalValue | null | undefined): number {
	return decimalText(value)?.split('.')[1]?.length ?? 0;
}

/**
 * Moves the decimal point on the digits, never through a multiplication: `0.07 * 100` is `7.000000000000001`, and a
 * tax rate may not pick up a digit on its way to the screen or back.
 */
function shifted(value: DecimalValue | null | undefined, places: number): string | null {
	const match = DECIMAL.exec(decimalText(value) ?? '');
	if (!match) return null;
	const [, sign, integer, fraction = ''] = match;
	const point = integer.length + places;
	const digits = (integer + fraction).padStart(integer.length + fraction.length + Math.max(0, 1 - point), '0');
	const position = Math.max(point, 1);
	const padded = digits.padEnd(position, '0');
	return written(sign, padded.slice(0, position), padded.slice(position));
}

/** A fraction as the percentage a person reads: `0.081` is `8.1`. */
export function percentOf(fraction: DecimalValue | null | undefined): string | null {
	return shifted(fraction, 2);
}

/** A percentage as the fraction the API stores: `8.1` is `0.081`. */
export function fractionOf(percent: DecimalValue | null | undefined): number | null {
	const text = shifted(percent, -2);
	return text === null ? null : Number(text);
}

/** The value of a number input, or null for an empty or unreadable one. */
export function numberOf(value: DecimalValue | null | undefined): number | null {
	const text = decimalText(value);
	return text === null ? null : Number(text);
}

/** Adds shares of at most six decimals exactly, as whole millionths. */
export function sumOf(values: readonly number[]): number {
	return values.reduce((sum, value) => sum + Math.round(value * 1e6), 0) / 1e6;
}
