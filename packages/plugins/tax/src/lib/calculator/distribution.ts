import { RoundingMode } from '@gauzy/contracts';
import { Money, toUnitsAtScale } from '@gauzy/core';
import {
	FRACTION_ONE,
	FRACTION_ZERO,
	IExactFraction,
	compareFractions,
	divideFractions,
	magnitude,
	multiplyFractions,
	signOf,
	sumFractions,
	sumUnits,
	toFraction,
	wholeUnits
} from './exact-fraction';
import { roundToUnits } from './rounding';

/**
 * Rounds the sum of exact shares once and splits it back over them by largest remainder.
 *
 * Each share keeps its whole units, and the units left over go one by one to the shares with the largest remainder; a
 * tie goes to the larger share, then to the earlier one. A share that is out of room is passed over. A unit no share
 * has room for is not given, and the parts then sum to that much less than the rounded sum.
 *
 * @param shares The exact shares, in units, for example the unrounded tax of each line in cents.
 * @param room How many units above its whole ones each share can still take; no limit when omitted.
 * @returns One part per share, in whole units.
 */
export function roundTogether(shares: readonly IExactFraction[], room?: readonly bigint[]): bigint[] {
	const parts = shares.map(wholeUnits);
	const missing = roundToUnits(sumFractions(shares)) - sumUnits(parts);
	const step = signOf(missing);

	if (step === 0) {
		return parts;
	}

	// Only a share of the same sign takes a unit: a credit does not shrink because the charges beside it round up.
	const takers = shares
		.map((share, index) => {
			const size = magnitude(share.numerator);

			return {
				index,
				sign: signOf(share.numerator),
				size: { numerator: size, denominator: share.denominator },
				remainder: { numerator: size % share.denominator, denominator: share.denominator },
				room: room?.[index]
			};
		})
		.filter((taker) => taker.sign === step)
		.sort(
			(first, second) =>
				compareFractions(second.remainder, first.remainder) ||
				compareFractions(second.size, first.size) ||
				first.index - second.index
		);

	let left = magnitude(missing);
	let given = true;

	while (left > 0n && given) {
		given = false;

		for (const taker of takers) {
			if (left === 0n) {
				break;
			}
			if (taker.room !== undefined) {
				if (taker.room <= 0n) {
					continue;
				}
				taker.room -= 1n;
			}

			parts[taker.index] += BigInt(step);
			left -= 1n;
			given = true;
		}
	}

	return parts;
}

/**
 * Rounds every share on its own and puts what the parts miss of the whole on the last share that is not zero.
 *
 * Many tiny shares that all round up can add up to more than the last part holds. That part then becomes zero and the
 * rest goes on to the part before it, so no part ends with the opposite sign of its share. A part that has a limit is
 * filled up to it in the same way.
 *
 * @param whole The rounded sum of the shares.
 * @param shares The exact shares, in the same units.
 * @param limits How large each part may become, without its sign; no limit when omitted. No share is above its limit.
 * @returns One part per share, in whole units. They sum to the whole.
 */
export function roundApart(whole: bigint, shares: readonly IExactFraction[], limits?: readonly bigint[]): bigint[] {
	const parts = shares.map(roundToUnits);
	let missing = whole - sumUnits(parts);

	for (let index = shares.length - 1; index >= 0 && missing !== 0n; index--) {
		const sign = signOf(shares[index].numerator);
		if (sign === 0) {
			continue;
		}

		const size = magnitude(parts[index]);
		const room = signOf(missing) === sign ? limits && limits[index] - size : size;
		const taken = room === undefined || magnitude(missing) <= room ? missing : BigInt(signOf(missing)) * room;
		parts[index] += taken;
		missing -= taken;
	}

	return parts;
}

/**
 * Spreads a lump sum over the taxable lines in proportion to what they weigh.
 *
 * Every line's part is rounded on its own and the last line that has one takes the remainder, so the parts add up to
 * the lump sum exactly. A line below zero, such as a discount entered as a line, takes no part while another line is
 * above zero; on a credit, where none is, the lines share by their size. Lines that all weigh nothing share equally,
 * because the lump sum is owed anyway.
 *
 * @param lumpSum The amount, in units.
 * @param weights What each line weighs: its net, its quantity or its weight.
 * @returns One part per line, in units.
 */
export function distributeLumpSum(lumpSum: bigint, weights: readonly IExactFraction[]): bigint[] {
	return roundApart(lumpSum, sharesByWeight(lumpSum, weights));
}

/** The exact share of each weight in a whole, by the rules {@link distributeLumpSum} states. */
function sharesByWeight(whole: bigint, weights: readonly IExactFraction[]): IExactFraction[] {
	const sign = weights.some((weight) => weight.numerator > 0n) ? 1n : -1n;
	const weighing = weights.map((weight) =>
		weight.numerator * sign > 0n
			? { numerator: weight.numerator * sign, denominator: weight.denominator }
			: FRACTION_ZERO
	);
	const total = sumFractions(weighing);
	const shares =
		total.numerator === 0n
			? weights.map(() => divideFractions(FRACTION_ONE, toFraction(BigInt(weights.length))))
			: weighing.map((weight) => divideFractions(weight, total));

	return shares.map((share) => multiplyFractions(toFraction(whole), share));
}

/**
 * What the lines of a document are taxed on once the document's own discount is taken off them.
 *
 * The discount is split in proportion to the nets and the last line takes the remainder, as a document's totals split
 * it, so a line is taxed on the net the document shows. A remainder larger than the last line's net goes on to the line
 * before it: no line is discounted below zero while the discount is no larger than the nets. A line below zero takes no
 * part of it unless every line is. An organization whose discounts come after tax is taxed on the full nets, and the
 * discount is taken off the total elsewhere.
 *
 * Nets finer than the currency can round to less than their discount does: two of 0.014 hold 0.02, and a discount of
 * 0.028, which is all of them, rounds to 0.03. It then takes the lines to zero and no further. A discount that is
 * larger than the nets themselves is taken whole, below zero: whether a document may have one is for it to decide.
 *
 * A document that already holds each line's share of its discount is taxed on its nets less those shares instead.
 *
 * @param nets The net of each line after the line's own discounts.
 * @param documentDiscount The discount on the document as a whole; below zero on a credit, whose nets are too.
 * @param discountAfterTax Whether the document discount leaves the taxed amounts as they are.
 * @returns The taxed amount of each line, at the currency's scale.
 * @throws Error when a net and the discount are in different currencies, also when the discount comes after tax.
 */
export function taxableAmounts(nets: readonly Money[], documentDiscount: Money, discountAfterTax: boolean): Money[] {
	const { currency, decimals } = documentDiscount;
	// The discount's scale rounds the nets, so another currency is refused before that; comparing the two does it.
	nets.forEach((net) => net.compare(documentDiscount));

	// Rounded first, as the calculator rounds them: a line then holds whole units, like the parts taken off it.
	const rounded = nets.map((net) => net.round(RoundingMode.HALF_UP, decimals));

	if (discountAfterTax) {
		return rounded;
	}

	const discount = documentDiscount.round().toMinorUnits();
	const weights = rounded.map((net) => toUnitsAtScale(net.amount, decimals));
	const shares = sharesByWeight(discount, weights.map(toFraction));
	const limits = weights.map((weight, index) => (shares[index].numerator === 0n ? 0n : magnitude(weight)));
	const fits = magnitude(discount) <= sumUnits(limits);

	if (!fits) {
		// What the lines that share the discount hold before rounding, those that round to zero included.
		const sharing = nets.filter(
			(net, index) =>
				(weights[index] === 0n || limits[index] > 0n) &&
				net.compareToZero() === documentDiscount.compareToZero()
		);

		if (documentDiscount.abs().lessThanOrEqual(Money.sum(sharing, currency, decimals).abs())) {
			return rounded.map((net, index) => (limits[index] > 0n ? Money.zero(currency, decimals) : net));
		}
	}

	const parts = roundApart(discount, shares, fits ? limits : undefined);

	return rounded.map((net, index) => net.subtract(Money.fromMinorUnits(parts[index], currency, decimals)));
}
