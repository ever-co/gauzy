import {
	DecimalRounding,
	IDecimal,
	absoluteDecimal,
	addDecimals,
	compareDecimals,
	decimalOf,
	decimalToSafeInteger,
	divideDecimals,
	formatDecimal,
	parseBoundedDecimal,
	integerDigitCount,
	isZeroDecimal,
	multiplyDecimals,
	negateDecimal,
	parseDecimal,
	roundDecimal,
	subtractDecimals
} from './decimal';

/**
 * @param text The text of a decimal.
 * @returns The decimal; the test fails when it does not read.
 */
function d(text: string): IDecimal {
	const decimal = parseDecimal(text);

	if (decimal === null) {
		throw new Error(`"${text}" is not a decimal`);
	}

	return decimal;
}

/**
 * @param decimal A decimal or nothing.
 * @returns Its text, or null.
 */
function text(decimal: IDecimal | null): string | null {
	if (decimal === null) {
		return null;
	}

	return formatDecimal(decimal);
}

describe('decimal', () => {
	it('reads a bigint, a finite number and the text of a decimal, in one form', () => {
		expect(parseDecimal(BigInt(42))).toEqual({ units: BigInt(42), scale: 0 });
		expect(text(parseDecimal(12.5))).toBe('12.5');
		expect(text(parseDecimal(' -007.500 '))).toBe('-7.5');
		expect(text(parseDecimal('+1.50'))).toBe('1.5');
		expect(text(parseDecimal('-0.000'))).toBe('0');
		expect(parseDecimal('100.000000')).toEqual(parseDecimal('100'));
	});

	it('refuses what is not written as a decimal', () => {
		for (const value of [
			'',
			'1.',
			'.5',
			'1e3',
			'1,5',
			'abc',
			'--1',
			Number.NaN,
			Number.POSITIVE_INFINITY,
			1e21,
			1e-7,
			true,
			null,
			{}
		]) {
			expect(parseDecimal(value)).toBeNull();
		}
	});

	it('reads a decimal within digit limits, counting only the digits that carry value', () => {
		const limits = { integerDigits: 3, fractionDigits: 2 };

		expect(parseBoundedDecimal('-000999.990000', limits)).toEqual({ ok: true, decimal: d('-999.99') });
		expect(parseBoundedDecimal('1000', limits)).toEqual({ ok: false, reason: 'TOO_MANY_DIGITS' });
		expect(parseBoundedDecimal('0.001', limits)).toEqual({ ok: false, reason: 'TOO_MANY_DIGITS' });
		expect(parseBoundedDecimal('twelve', limits)).toEqual({ ok: false, reason: 'NOT_A_DECIMAL' });
		expect(parseBoundedDecimal(BigInt(1234), limits)).toEqual({ ok: false, reason: 'TOO_MANY_DIGITS' });
	});

	it('reads ten thousand zeroes by their text, never building an integer of them', () => {
		const zeroes = '0'.repeat(10_000);
		const limits = { integerDigits: 30, fractionDigits: 18 };

		expect(parseBoundedDecimal(`1.${zeroes}`, limits)).toEqual({ ok: true, decimal: d('1') });
		expect(parseBoundedDecimal(`${zeroes}7`, limits)).toEqual({ ok: true, decimal: d('7') });
		expect(parseBoundedDecimal(`1.${zeroes}1`, limits)).toEqual({ ok: false, reason: 'TOO_MANY_DIGITS' });
		expect(parseBoundedDecimal(`1${zeroes}`, limits)).toEqual({ ok: false, reason: 'TOO_MANY_DIGITS' });
		expect(parseDecimal(`2.5${zeroes}`)).toEqual({ units: BigInt(25), scale: 1 });
	});

	it('writes a decimal without leading or trailing zeroes', () => {
		expect(formatDecimal(decimalOf(BigInt(5), 3))).toBe('0.005');
		expect(formatDecimal(decimalOf(BigInt(-1250), 2))).toBe('-12.5');
		expect(formatDecimal(decimalOf(BigInt(0), 4))).toBe('0');
	});

	it('adds, subtracts and multiplies exactly, where a double does not', () => {
		expect(0.1 + 0.2).not.toBe(0.3);
		expect(text(addDecimals(d('0.1'), d('0.2')))).toBe('0.3');
		expect(text(subtractDecimals(d('0.3'), d('0.1')))).toBe('0.2');
		expect(text(multiplyDecimals(d('1.1'), d('1.1')))).toBe('1.21');
		expect(text(addDecimals(d('99999999999999999999.999999'), d('0.000001')))).toBe('100000000000000000000');
	});

	it('compares by value, whatever the scale it is written at', () => {
		expect(compareDecimals(d('100'), d('100.000000'))).toBe(0);
		expect(compareDecimals(d('99999999999999.999998'), d('99999999999999.999999'))).toBe(-1);
		expect(compareDecimals(d('-1'), d('-2'))).toBe(1);
	});

	it('negates, takes the absolute value and tells zero', () => {
		expect(text(negateDecimal(d('2.5')))).toBe('-2.5');
		expect(text(absoluteDecimal(d('-2.5')))).toBe('2.5');
		expect(isZeroDecimal(d('0.00'))).toBe(true);
		expect(isZeroDecimal(d('0.01'))).toBe(false);
	});

	it('divides at a scale, half away from zero by default, and refuses a zero divisor', () => {
		expect(text(divideDecimals(d('1'), d('3'), 4))).toBe('0.3333');
		expect(text(divideDecimals(d('2'), d('3'), 4))).toBe('0.6667');
		expect(text(divideDecimals(d('-2'), d('3'), 4))).toBe('-0.6667');
		expect(text(divideDecimals(d('1'), d('-8'), 2))).toBe('-0.13');
		expect(text(divideDecimals(d('10'), d('0.25'), 2))).toBe('40');
		expect(text(divideDecimals(d('7'), d('2'), 0, DecimalRounding.CEILING))).toBe('4');
		expect(text(divideDecimals(d('-7'), d('2'), 0, DecimalRounding.CEILING))).toBe('-3');
		expect(text(divideDecimals(d('7'), d('2'), 0, DecimalRounding.FLOOR))).toBe('3');
		expect(text(divideDecimals(d('-7'), d('2'), 0, DecimalRounding.FLOOR))).toBe('-4');
		expect(divideDecimals(d('1'), d('0.000'), 2)).toBeNull();
	});

	it('rounds to a scale in each direction', () => {
		expect(text(roundDecimal(d('2.5'), 0))).toBe('3');
		expect(text(roundDecimal(d('-2.5'), 0))).toBe('-3');
		expect(text(roundDecimal(d('2.4999'), 0))).toBe('2');
		expect(text(roundDecimal(d('2.01'), 0, DecimalRounding.CEILING))).toBe('3');
		expect(text(roundDecimal(d('-2.99'), 0, DecimalRounding.CEILING))).toBe('-2');
		expect(text(roundDecimal(d('2.99'), 0, DecimalRounding.FLOOR))).toBe('2');
		expect(text(roundDecimal(d('-2.01'), 0, DecimalRounding.FLOOR))).toBe('-3');
		expect(text(roundDecimal(d('1.005'), 2))).toBe('1.01');
		expect(roundDecimal(d('1.5'), 3)).toEqual(d('1.5'));
	});

	it('counts the digits before the point and reads a safe whole number', () => {
		expect(integerDigitCount(d('0.5'))).toBe(0);
		expect(integerDigitCount(d('-123.45'))).toBe(3);
		expect(decimalToSafeInteger(d('42'))).toBe(42);
		expect(decimalToSafeInteger(d('-3.0'))).toBe(-3);
		expect(decimalToSafeInteger(d('4.5'))).toBeNull();
		expect(decimalToSafeInteger(d('9007199254740993'))).toBeNull();
	});
});
