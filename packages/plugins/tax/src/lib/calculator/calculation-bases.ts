import { BadRequestException } from '@nestjs/common';
import { DecimalString, TaxCalculationBasisEnum } from '@gauzy/contracts';
import { ITaxCalculatorLine, ITaxCalculatorRate, TaxDistributionKey, TaxUnitMeasure } from './calculator.types';
import { IExactFraction, addFractions, multiplyFractions, sumFractions, toFraction } from './exact-fraction';

/** A rate that is a fraction of its base, as opposed to an amount per unit or per document. */
export type TaxRateOnBase = Extract<ITaxCalculatorRate, { rate: DecimalString }>;

/** The tax of a rate that was applied to the line before. */
export interface IEarlierTax {
	rate: ITaxCalculatorRate;
	amount: IExactFraction;
}

/**
 * @param rate A rate.
 * @returns Whether the rate is a fraction of its base. Its basis decides, whatever other fields the caller filled.
 */
export function isRateOnBase(rate: ITaxCalculatorRate): rate is TaxRateOnBase {
	return rate.basis !== TaxCalculationBasisEnum.PER_UNIT && rate.basis !== TaxCalculationBasisEnum.LUMP_SUM;
}

/**
 * What a rate is applied to on one line.
 *
 * @param rate The rate.
 * @param net The line's net.
 * @param earlier The taxes of the rates applied to the line before this one.
 * @returns The net and every earlier tax for a rate on the running total, the taxes it names for a rate on earlier
 * taxes, and the net for every other rate.
 */
export function taxBase(
	rate: ITaxCalculatorRate,
	net: IExactFraction,
	earlier: readonly IEarlierTax[]
): IExactFraction {
	switch (rate.basis) {
		case TaxCalculationBasisEnum.RUNNING_TOTAL:
			return addFractions(net, sumFractions(earlier.map((tax) => tax.amount)));
		case TaxCalculationBasisEnum.PRIOR_TAX:
			return sumFractions(
				earlier.filter((tax) => rate.basisRateCodes.includes(tax.rate.code)).map((tax) => tax.amount)
			);
		default:
			return net;
	}
}

/**
 * The unrounded tax of a rate on one line.
 *
 * @param rate The rate, any but a lump sum, which is owed once per document.
 * @param line The line.
 * @param base What the rate is applied to, from {@link taxBase}, in units.
 * @param unitsPerCurrency How many units the currency has, a hundred cents for example.
 * @returns The tax, in units.
 */
export function unroundedTax(
	rate: Exclude<ITaxCalculatorRate, { basis: TaxCalculationBasisEnum.LUMP_SUM }>,
	line: ITaxCalculatorLine,
	base: IExactFraction,
	unitsPerCurrency: bigint
): IExactFraction {
	if (isRateOnBase(rate)) {
		return multiplyFractions(base, toFraction(rate.rate));
	}

	const perUnit = multiplyFractions(toFraction(rate.amount), toFraction(unitsPerCurrency));

	return multiplyFractions(perUnit, toFraction(measured(line, rate.perUnitMeasure ?? 'QUANTITY')));
}

/**
 * What a line weighs when a lump sum is spread over the lines.
 *
 * @param line The line.
 * @param net The line's net.
 * @param key What the lump sum is spread by.
 * @returns The line's net, quantity or weight.
 */
export function distributionWeight(
	line: ITaxCalculatorLine,
	net: IExactFraction,
	key: TaxDistributionKey
): IExactFraction {
	return key === 'NET' ? net : toFraction(measured(line, key));
}

/**
 * @param line The line.
 * @param measure What is counted.
 * @returns How much of it the line has. A quantity that is not stated is one unit, credited when the line is a credit.
 * @throws BadRequestException when the line states no weight or volume: taking it as zero would leave the line untaxed
 * without anybody noticing.
 */
function measured(line: ITaxCalculatorLine, measure: TaxUnitMeasure): DecimalString {
	if (measure === 'QUANTITY') {
		return line.quantity ?? (toFraction(line.amount).numerator < 0n ? '-1' : '1');
	}

	const value = measure === 'WEIGHT' ? line.weight : line.volume;

	if (value === undefined || value === null) {
		throw new BadRequestException(
			`TAX_LINE_MEASURE_MISSING: a rate of the line "${line.key}" needs its ${measure.toLowerCase()}, ` +
				'and the line states none.'
		);
	}

	return value;
}
