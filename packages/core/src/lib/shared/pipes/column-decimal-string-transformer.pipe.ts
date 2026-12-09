import { BadRequestException } from '@nestjs/common';
import { ValueTransformer } from 'typeorm';
import { DecimalString, RoundingMode } from '@gauzy/contracts';
import { isNotNullOrUndefined } from '@gauzy/utils';
import { DECIMAL_SYNTAX_PATTERN, formatDecimalUnits, normalizeDecimalString, pow10 } from '../../money/decimal';
import { HalfUpRoundingStrategy } from '../../money/rounding';

/**
 * Rounds a value read back to the column's scale, half up. Not the active money rounding strategy: an installation
 * can swap that one (`MoneyService.useRoundingStrategy`), and a stored measurement such as a conversion factor must
 * read the same whatever rounding policy money follows.
 */
const HALF_UP_ROUNDING = new HalfUpRoundingStrategy();

/**
 * Keeps an exact decimal column a decimal string on the way in and on the way out.
 *
 * `ColumnNumericTransformerPipe` reads a column as a JavaScript number, which holds about fifteen significant
 * digits: a `numeric(24,12)` value such as `123456789012.123456789012` came back changed, and as a number. PostgreSQL
 * and MySQL hand a numeric column over as text, which this keeps digit for digit. SQLite stores its numeric columns as
 * floating point and hands a number over, which is written in plain decimal notation, never in exponent form.
 *
 * Every value comes out in its canonical form (`12`, not `12.000000000000`), so one value reads the same on every
 * database. A value the column cannot hold without rounding is refused on its way in, as the column would refuse or
 * round it. A stored value is never refused on its way out, and reads as a value the column can store again, since
 * MikroORM passes every value it reads through `to()` to compare it at the next flush. SQLite keeps about fifteen
 * significant digits, so a value the column accepted can come back with more fractional digits than the column holds,
 * which round to its scale, or just past its largest value (`999999999999.999999999999` is stored as
 * `1000000000000`), which reads as that largest value.
 */
export class ColumnDecimalStringTransformerPipe implements ValueTransformer {
	/**
	 * @param precision The total digits of the column, as `numeric(precision, scale)` declares them.
	 * @param scale The fractional digits of the column.
	 */
	constructor(
		private readonly precision: number,
		private readonly scale: number
	) {}

	/**
	 * @param value The decimal to store, `null` to clear the column, or `undefined` to leave it out of the statement
	 * so the column's own default applies.
	 * @returns The canonical decimal string, `null` or `undefined`.
	 * @throws BadRequestException when the value is not an exact decimal the column can hold.
	 */
	to(value?: unknown): DecimalString | null | undefined {
		if (value === undefined) {
			return undefined;
		}
		if (value === null) {
			return null;
		}
		const decimal = this.toStorableDecimalString(value);
		if (decimal === null) {
			throw new BadRequestException('Invalid decimal value: expected an exact decimal.');
		}
		return decimal;
	}

	/**
	 * @param value The value the database driver hands over: text on PostgreSQL and MySQL, a number on SQLite.
	 * @returns The closest value the column holds, as a canonical decimal string, or `null` when the column holds
	 * nothing or something that is not a decimal.
	 */
	from(value?: unknown): DecimalString | null {
		if (!isNotNullOrUndefined(value)) {
			return null;
		}
		const decimal = this.toDecimalString(value);
		if (decimal === null) {
			return null;
		}
		return this.closestStorableDecimal(decimal);
	}

	private toStorableDecimalString(value: unknown): DecimalString | null {
		const decimal = this.toDecimalString(value);
		if (decimal === null) {
			return null;
		}
		if (!this.fitsColumn(decimal)) {
			return null;
		}
		return decimal;
	}

	private closestStorableDecimal(decimal: DecimalString): DecimalString {
		if (this.fitsColumn(decimal)) {
			return decimal;
		}
		const rounded = this.roundToScale(decimal);
		if (this.fitsColumn(rounded)) {
			return rounded;
		}
		return this.largestStorableDecimal(rounded);
	}

	private roundToScale(decimal: DecimalString): DecimalString {
		const rounded = HALF_UP_ROUNDING.round(decimal, this.scale, RoundingMode.HALF_UP);
		return normalizeDecimalString(rounded);
	}

	/** The largest value the column holds, on the side of zero `decimal` is on. */
	private largestStorableDecimal(decimal: DecimalString): DecimalString {
		const largestUnits = pow10(this.precision) - 1n;
		if (decimal.startsWith('-')) {
			return formatDecimalUnits(-largestUnits, this.scale);
		}
		return formatDecimalUnits(largestUnits, this.scale);
	}

	private toDecimalString(value: unknown): DecimalString | null {
		const text = this.decimalText(value);
		if (text === null) {
			return null;
		}
		if (!DECIMAL_SYNTAX_PATTERN.test(text)) {
			return null;
		}
		return normalizeDecimalString(text);
	}

	/** At most `precision - scale` integer digits and `scale` fractional digits. */
	private fitsColumn(decimal: DecimalString): boolean {
		const [integerPart, fractionPart = ''] = decimal.replace(/^-/, '').split('.');
		const fitsIntegerDigits = integerPart.length <= this.precision - this.scale;
		const fitsFractionDigits = fractionPart.length <= this.scale;
		return fitsIntegerDigits && fitsFractionDigits;
	}

	private decimalText(value: unknown): string | null {
		if (typeof value === 'string') {
			return value.trim();
		}
		if (typeof value !== 'number') {
			return null;
		}
		if (!Number.isFinite(value)) {
			return null;
		}
		const text = String(value);
		if (text.includes('e')) {
			return expandExponent(text);
		}
		return text;
	}
}

/**
 * The plain decimal text of a number JavaScript prints with an exponent (`1.5e-12`, `1e+21`): its digits with the
 * point moved, so nothing is rounded and a value with more digits than the column holds is refused, as its plain
 * text is.
 */
function expandExponent(text: string): string {
	const [mantissa, exponent] = text.split('e');
	const sign = signOf(mantissa);
	const [integerPart, fractionPart = ''] = mantissa.replace(/^[+-]/, '').split('.');
	const point = integerPart.length + Number(exponent);
	return `${sign}${placePoint(`${integerPart}${fractionPart}`, point)}`;
}

function signOf(mantissa: string): string {
	if (mantissa.startsWith('-')) {
		return '-';
	}
	return '';
}

/** Writes `digits` with the decimal point `point` digits from their left, padding with zeros either side. */
function placePoint(digits: string, point: number): string {
	if (point <= 0) {
		return `0.${'0'.repeat(-point)}${digits}`;
	}
	if (point >= digits.length) {
		return `${digits}${'0'.repeat(point - digits.length)}`;
	}
	return `${digits.slice(0, point)}.${digits.slice(point)}`;
}
