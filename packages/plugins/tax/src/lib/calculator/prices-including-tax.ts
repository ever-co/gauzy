import { BadRequestException, HttpStatus } from '@nestjs/common';
import { TaxCostTreatmentEnum } from '@gauzy/contracts';
import { ApiErrorCode, ApiException } from '@gauzy/core';
import { IEarlierTax, isRateOnBase, taxBase } from './calculation-bases';
import { ITaxCalculatorRate } from './calculator.types';
import { roundTogether } from './distribution';
import {
	FRACTION_ONE,
	FRACTION_ZERO,
	IExactFraction,
	addFractions,
	divideFractions,
	magnitude,
	multiplyFractions,
	sumFractions,
	sumUnits,
	toFraction,
	wholeUnits
} from './exact-fraction';
import { describeRate } from './rate-ordering';

/** A line whose price contains its taxes. */
export interface ILineIncludingTax {
	/** The entered price, in units. */
	price: bigint;
	/** The line's rates, in the order they are applied. */
	chain: readonly ITaxCalculatorRate[];
}

/**
 * Refuses a rate that cannot be part of a price.
 *
 * The tax inside a price is found by taking the price apart in proportion, so every included rate has to be a share of
 * the net. An amount per unit or per document is not one, a cost-only amount is never in what the customer pays, and a
 * rate that deducts would leave another tax of the line above its price.
 *
 * @param rate The rate.
 * @throws BadRequestException when the rate is marked as included and cannot be.
 */
export function assertCanBeIncluded(rate: ITaxCalculatorRate): void {
	if (!rate.isInclusive) {
		return;
	}

	const isShareOfNet = isRateOnBase(rate) && toFraction(rate.rate).numerator >= 0n;

	if (!isShareOfNet || rate.costTreatment === TaxCostTreatmentEnum.COST_ONLY) {
		throw new BadRequestException(
			`TAX_RATE_CANNOT_BE_INCLUDED: the rate ${describeRate(rate)} cannot be included in a price: a lump sum, an ` +
				'amount per unit, a cost-only amount and a deduction are always added.'
		);
	}
}

/**
 * Refuses a line taxed at included and at added rates together: its price would be neither with nor without tax.
 *
 * @param lineKey The line.
 * @param chain The line's rates.
 * @returns Whether the line's price includes its taxes.
 * @throws ApiException `TAX_INCLUSIVE_MISMATCH` (409) when the rates differ.
 */
export function pricesIncludeTax(lineKey: string, chain: readonly ITaxCalculatorRate[]): boolean {
	const included = chain.filter((rate) => rate.isInclusive);

	if (included.length && included.length < chain.length) {
		const added = chain.filter((rate) => !rate.isInclusive);

		throw new ApiException(
			HttpStatus.CONFLICT,
			ApiErrorCode.TAX_INCLUSIVE_MISMATCH,
			`The line "${lineKey}" mixes rates included in its price (${included.map(describeRate).join(', ')}) ` +
				`with rates added to it (${added.map(describeRate).join(', ')}).`
		);
	}

	return included.length > 0;
}

/**
 * The taxes inside one price, rounded once for the line.
 *
 * @param line The line.
 * @returns The tax of each rate of the chain, in units. Their sum is the rounded tax of the line, never above its price.
 */
export function taxesInPrice(line: ILineIncludingTax): bigint[] {
	return roundTogether(unroundedTaxesInPrice(line));
}

/**
 * The taxes inside the prices of a document, rounded once per rate for the whole document.
 *
 * The rates are distributed together, in the order they are applied. Every line first holds the whole units of all its
 * taxes, and a rate's units left over go only to lines whose taxes are still below their price. No line's taxes exceed
 * its price that way, and a unit no line has room for lowers the document's tax of that rate.
 *
 * @param rates The document's rates, in the order they are applied.
 * @param lines The lines whose prices include their taxes.
 * @returns For each line the tax of each rate of its chain, in units.
 */
export function taxesInPricesOfDocument(
	rates: readonly ITaxCalculatorRate[],
	lines: readonly ILineIncludingTax[]
): bigint[][] {
	const unrounded = lines.map(unroundedTaxesInPrice);
	const taxes = unrounded.map((exact) => exact.map(wholeUnits));
	const room = lines.map((line, index) => magnitude(line.price) - magnitude(sumUnits(taxes[index])));

	for (const rate of rates) {
		const taxed = lines
			.map((line, index) => ({ index, position: line.chain.indexOf(rate) }))
			.filter(({ position }) => position >= 0);
		const rounded = roundTogether(
			taxed.map(({ index, position }) => unrounded[index][position]),
			taxed.map(({ index }) => room[index])
		);

		taxed.forEach(({ index, position }, order) => {
			room[index] -= magnitude(rounded[order] - taxes[index][position]);
			taxes[index][position] = rounded[order];
		});
	}

	return taxes;
}

/**
 * Takes a price apart into the exact tax of each of its rates.
 *
 * Every included tax is a share of the net, through the whole chain. Applying the chain to a net of one gives those
 * shares; a price is the net and all its shares, so each tax is the price times its share over one plus their sum.
 */
function unroundedTaxesInPrice({ price, chain }: ILineIncludingTax): IExactFraction[] {
	const shares: IEarlierTax[] = [];

	for (const rate of chain) {
		// assertCanBeIncluded lets no other rate into a price.
		const factor = isRateOnBase(rate) ? toFraction(rate.rate) : FRACTION_ZERO;

		shares.push({ rate, amount: multiplyFractions(taxBase(rate, FRACTION_ONE, shares), factor) });
	}

	const priceOfOne = addFractions(FRACTION_ONE, sumFractions(shares.map((share) => share.amount)));

	return shares.map((share) => multiplyFractions(toFraction(price), divideFractions(share.amount, priceOfOne)));
}
