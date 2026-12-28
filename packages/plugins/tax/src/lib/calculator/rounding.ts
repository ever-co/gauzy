import { BadRequestException } from '@nestjs/common';
import { CurrencyCode, DecimalString, RoundingMode } from '@gauzy/contracts';
import {
	Money,
	compareDecimalStrings,
	formatDecimalUnits,
	normalizeDecimalString,
	parseDecimalString,
	roundingStrategies
} from '@gauzy/core';
import { IExactFraction, signOf } from './exact-fraction';

/**
 * Rounds an exact value to whole units with the platform's rounding strategy, half away from zero.
 *
 * The strategy reads a decimal, so the value is handed over as one that rounds the same way: its first fractional
 * digit, and a second one that is not zero when anything at all follows.
 *
 * @param value An exact number of units, for example of cents.
 * @returns The whole number of units.
 */
export function roundToUnits(value: IExactFraction): bigint {
	const tenths = value.numerator * 10n;
	const follows = tenths % value.denominator === 0n ? 0 : signOf(tenths);
	const text = formatDecimalUnits((tenths / value.denominator) * 10n + BigInt(follows), 2);

	return BigInt(roundingStrategies.active.round(text, 0, RoundingMode.HALF_UP));
}

/** A payable total rounded to the smallest amount that can be paid in cash. */
export interface IRoundedPayableTotal {
	payableTotal: DecimalString;
	/** The document's one rounding row, `payableTotal` less the total it came from; none when nothing was rounded. */
	roundingAmount: DecimalString | null;
}

/**
 * Rounds a document's payable total to the currency's cash increment.
 *
 * The difference is a row of its own. It is no part of a tax, so the document's taxes are the same with and without it.
 *
 * @param total The document's payable total.
 * @param increment The smallest amount that can be paid, for example `0.05`.
 * @param currency The currency of both.
 * @param decimals The currency's decimal places, read from the precision table when omitted.
 * @returns The rounded total and the rounding row.
 * @throws BadRequestException when the increment is not above zero, or finer than the currency's own scale.
 */
export function roundPayableTotal(
	total: DecimalString,
	increment: DecimalString,
	currency: CurrencyCode,
	decimals?: number
): IRoundedPayableTotal {
	const payable = Money.of(total, currency, decimals);
	// An increment read from a column is padded with zeros (`0.050000`), and the money layer would answer in as many
	// decimal places as it is written with.
	const step = normalizeDecimalString(increment);

	if (compareDecimalStrings(step, '0') <= 0 || parseDecimalString(step).scale > payable.decimals) {
		throw new BadRequestException(
			`TAX_ROUNDING_INCREMENT_INVALID: ${increment} is not an amount that can be paid in ${payable.currency}.`
		);
	}

	const { rounded, difference } = payable.roundToIncrement(step);

	return {
		payableTotal: formatDecimalUnits(rounded.toMinorUnits(), payable.decimals),
		roundingAmount: difference.isZero() ? null : formatDecimalUnits(difference.toMinorUnits(), payable.decimals)
	};
}
