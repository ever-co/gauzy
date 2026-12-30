import { DecimalString } from '@gauzy/contracts';
import { normalizeDecimalString, parseDecimalString, pow10 } from '@gauzy/core';

/**
 * An exact quotient, with a denominator above zero.
 *
 * The tax inside a price is a quotient that no decimal holds: 19 % of 119 is exact, 19 % inside 0.01 is not. A sum of
 * such taxes decides which cent a document's tax is rounded to, so the quotient is carried as it is and rounded once.
 */
export interface IExactFraction {
	readonly numerator: bigint;
	readonly denominator: bigint;
}

export const FRACTION_ZERO: IExactFraction = { numerator: 0n, denominator: 1n };
export const FRACTION_ONE: IExactFraction = { numerator: 1n, denominator: 1n };

/**
 * @param value An exact decimal, or a whole number.
 * @returns The same value as a fraction.
 */
export function toFraction(value: DecimalString | bigint): IExactFraction {
	if (typeof value === 'bigint') {
		return { numerator: value, denominator: 1n };
	}

	const { units, scale } = parseDecimalString(normalizeDecimalString(value));

	return { numerator: units, denominator: pow10(scale) };
}

export function addFractions(left: IExactFraction, right: IExactFraction): IExactFraction {
	// The taxes of one rate mostly share a denominator, or one that divides the other; only the rest needs reducing.
	if (left.denominator % right.denominator === 0n) {
		return {
			numerator: left.numerator + right.numerator * (left.denominator / right.denominator),
			denominator: left.denominator
		};
	}

	return reduce(
		left.numerator * right.denominator + right.numerator * left.denominator,
		left.denominator * right.denominator
	);
}

export function sumFractions(values: readonly IExactFraction[]): IExactFraction {
	return values.reduce(addFractions, FRACTION_ZERO);
}

export function multiplyFractions(left: IExactFraction, right: IExactFraction): IExactFraction {
	return {
		numerator: left.numerator * right.numerator,
		denominator: left.denominator * right.denominator
	};
}

/**
 * @param dividend The value being divided.
 * @param divisor The value dividing it, above zero.
 * @returns The exact quotient, reduced so that a sum over many lines keeps short digits.
 */
export function divideFractions(dividend: IExactFraction, divisor: IExactFraction): IExactFraction {
	return reduce(dividend.numerator * divisor.denominator, dividend.denominator * divisor.numerator);
}

/**
 * @returns Below zero, zero or above zero as the left value is below, equal to or above the right one.
 */
export function compareFractions(left: IExactFraction, right: IExactFraction): number {
	return signOf(left.numerator * right.denominator - right.numerator * left.denominator);
}

/**
 * @returns The whole units of the value, without its fraction: toward zero.
 */
export function wholeUnits(value: IExactFraction): bigint {
	return value.numerator / value.denominator;
}

/**
 * @returns -1, 0 or 1.
 */
export function signOf(value: bigint): -1 | 0 | 1 {
	if (value === 0n) {
		return 0;
	}

	return value < 0n ? -1 : 1;
}

/**
 * @returns The value without its sign.
 */
export function magnitude(value: bigint): bigint {
	return value < 0n ? -value : value;
}

export function sumUnits(values: readonly bigint[]): bigint {
	return values.reduce((sum, value) => sum + value, 0n);
}

function reduce(numerator: bigint, denominator: bigint): IExactFraction {
	let divisor = denominator;
	let rest = magnitude(numerator);

	while (rest !== 0n) {
		[divisor, rest] = [rest, divisor % rest];
	}

	return { numerator: numerator / divisor, denominator: denominator / divisor };
}
