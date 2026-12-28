import { BadRequestException } from '@nestjs/common';
import { CurrencyCode, DecimalString, TaxCalculationBasisEnum, TaxCostTreatmentEnum } from '@gauzy/contracts';
import { Money, formatDecimalUnits, pow10 } from '@gauzy/core';
import { IEarlierTax, distributionWeight, isRateOnBase, taxBase, unroundedTax } from './calculation-bases';
import {
	ICalculatedDocumentTax,
	ICalculatedTax,
	ICalculatedTaxLine,
	ITaxCalculatorDocument,
	ITaxCalculatorLine,
	ITaxCalculatorRate,
	TaxRoundingLevel
} from './calculator.types';
import { distributeLumpSum, roundTogether } from './distribution';
import { multiplyFractions, sumUnits, toFraction } from './exact-fraction';
import { assertCanBeIncluded, pricesIncludeTax, taxesInPrice, taxesInPricesOfDocument } from './prices-including-tax';
import { assertRateDependencies, describeRate, orderRates } from './rate-ordering';
import { roundToUnits } from './rounding';

/** A line while its taxes are computed. Amounts are whole units of the currency. */
interface ILineInUnits {
	line: ITaxCalculatorLine;
	/** The line's rates, in the order they are applied. */
	chain: ITaxCalculatorRate[];
	includesTax: boolean;
	/** The entered amount: with its taxes when the line includes them, else the net. */
	price: bigint;
	taxes: Array<{ rate: ITaxCalculatorRate; amount: bigint }>;
}

/**
 * Computes the taxes of a document.
 *
 * The calculation is pure: it reads no record, keeps nothing, and gives the same answer for the same document. Every
 * amount is exact until it is rounded, once, at the currency's scale. A line's taxes and the document's totals are sums
 * of the rounded amounts it returns, so nothing has to be reconciled afterwards.
 *
 * @param document The document's rates and lines.
 * @returns The taxes of each line, and the totals of the document and of each rate.
 * @throws BadRequestException when the rates cannot be applied as they are stated.
 * @throws ApiException `TAX_INCLUSIVE_MISMATCH` (409) when a line mixes included and added rates.
 */
export function calculateDocumentTax(document: ITaxCalculatorDocument): ICalculatedDocumentTax {
	const { currency, decimals } = Money.zero(document.currency, document.decimals);
	const unitsPerCurrency = pow10(decimals);
	const rounding = document.rounding ?? 'LINE';
	const rates = applicableRates(document, currency);
	const lines = document.lines.map((line) => toUnits(line, rates, unitsPerCurrency));

	computeIncludedTaxes(rates, lines, rounding);
	computeAddedTaxes(rates, lines, rounding, unitsPerCurrency);

	return summarize(rates, lines, currency, decimals);
}

/**
 * The document's rates in the order they are applied, once all of them are known to be applicable.
 */
function applicableRates(document: ITaxCalculatorDocument, currency: CurrencyCode): ITaxCalculatorRate[] {
	const rates = orderRates(document.rates);

	if (new Set(rates.map((rate) => rate.key)).size < rates.length) {
		throw new BadRequestException('TAX_RATE_DUPLICATE: two rates of one document have the same key.');
	}

	assertRateDependencies(rates);

	for (const rate of rates) {
		assertCanBeIncluded(rate);

		// The document's code is trimmed and in capitals by now, so the rate's is compared the same way.
		if (!isRateOnBase(rate) && rate.amountCurrency?.trim().toUpperCase() !== currency) {
			throw new BadRequestException(
				`TAX_RATE_CURRENCY_MISMATCH: the rate ${describeRate(rate)} states its amount in ` +
					`${rate.amountCurrency}, and the document is in ${currency}.`
			);
		}
	}

	return rates;
}

function toUnits(
	line: ITaxCalculatorLine,
	rates: readonly ITaxCalculatorRate[],
	unitsPerCurrency: bigint
): ILineInUnits {
	const unknown = line.rateKeys.find((key) => !rates.some((rate) => rate.key === key));

	if (unknown !== undefined) {
		throw new BadRequestException(`TAX_RATE_UNKNOWN: the line "${line.key}" names the rate "${unknown}".`);
	}

	const chain = rates.filter((rate) => line.rateKeys.includes(rate.key));

	return {
		line,
		chain,
		includesTax: pricesIncludeTax(line.key, chain),
		price: roundToUnits(multiplyFractions(toFraction(line.amount), toFraction(unitsPerCurrency))),
		taxes: []
	};
}

function computeIncludedTaxes(
	rates: readonly ITaxCalculatorRate[],
	lines: readonly ILineInUnits[],
	rounding: TaxRoundingLevel
): void {
	const including = lines.filter((line) => line.includesTax);
	const taxes = rounding === 'DOCUMENT' ? taxesInPricesOfDocument(rates, including) : including.map(taxesInPrice);

	including.forEach((line, index) => {
		line.taxes = line.chain.map((rate, position) => ({ rate, amount: taxes[index][position] }));
	});
}

/**
 * Adds the taxes that come on top of the lines' nets, rate by rate, because a lump sum and a tax rounded per document
 * are shared by all the lines of the rate before the next rate is applied to them.
 *
 * With rounding per line the next rate sees the rounded tax, so that every tax line can be recomputed from the base it
 * states. With rounding per document it sees the unrounded one.
 */
function computeAddedTaxes(
	rates: readonly ITaxCalculatorRate[],
	lines: readonly ILineInUnits[],
	rounding: TaxRoundingLevel,
	unitsPerCurrency: bigint
): void {
	const earlier = new Map<ILineInUnits, IEarlierTax[]>(lines.map((line) => [line, []]));

	for (const rate of rates.filter((candidate) => !candidate.isInclusive)) {
		const taxed = lines.filter((line) => line.chain.includes(rate));

		if (rate.basis === TaxCalculationBasisEnum.LUMP_SUM) {
			const lumpSum = roundToUnits(multiplyFractions(toFraction(rate.amount), toFraction(unitsPerCurrency)));
			const parts = distributeLumpSum(
				lumpSum,
				taxed.map(({ line, price }) =>
					distributionWeight(line, toFraction(price), rate.distributionKey ?? 'NET')
				)
			);

			taxed.forEach((line, index) => {
				line.taxes.push({ rate, amount: parts[index] });
				earlier.get(line).push({ rate, amount: toFraction(parts[index]) });
			});
			continue;
		}

		const unrounded = taxed.map((line) =>
			unroundedTax(rate, line.line, taxBase(rate, toFraction(line.price), earlier.get(line)), unitsPerCurrency)
		);
		const rounded = rounding === 'DOCUMENT' ? roundTogether(unrounded) : unrounded.map(roundToUnits);

		taxed.forEach((line, index) => {
			line.taxes.push({ rate, amount: rounded[index] });
			earlier.get(line).push({
				rate,
				amount: rounding === 'DOCUMENT' ? unrounded[index] : toFraction(rounded[index])
			});
		});
	}
}

function summarize(
	rates: readonly ITaxCalculatorRate[],
	lines: readonly ILineInUnits[],
	currency: CurrencyCode,
	decimals: number
): ICalculatedDocumentTax {
	const format = (units: bigint): DecimalString => formatDecimalUnits(units, decimals);
	const totals = new Map(rates.map((rate) => [rate, { base: 0n, amount: 0n, isApplied: false }]));
	let netTotal = 0n;
	let taxTotal = 0n;
	let costTotal = 0n;

	const calculated = lines.map(({ line, price, includesTax, taxes }): ICalculatedTaxLine => {
		const net = includesTax ? price - sumUnits(taxes.map((tax) => tax.amount)) : price;
		const tax = sumUnits(taxes.filter(({ rate }) => isPayable(rate)).map(({ amount }) => amount));
		const cost = sumUnits(taxes.filter(({ rate }) => isCost(rate)).map(({ amount }) => amount));
		const applied = taxes.map(({ rate, amount }) => ({ rate, amount: toFraction(amount) }));

		netTotal += net;
		taxTotal += tax;
		costTotal += cost;

		return {
			key: line.key,
			netAmount: format(net),
			taxAmount: format(tax),
			costAmount: format(cost),
			grossAmount: format(net + tax),
			taxes: taxes.map(({ rate, amount }, position) => {
				// Read from the rounded amounts, so the base a tax line states is a sum of amounts the document shows.
				const base = roundToUnits(taxBase(rate, toFraction(net), applied.slice(0, position)));
				const total = totals.get(rate);

				total.base += base;
				total.amount += amount;
				total.isApplied = true;

				return calculatedTax(rate, format(base), format(amount));
			})
		};
	});

	return {
		currency,
		decimals,
		netTotal: format(netTotal),
		taxTotal: format(taxTotal),
		costTotal: format(costTotal),
		grossTotal: format(netTotal + taxTotal),
		lines: calculated,
		rates: rates
			.filter((rate) => totals.get(rate).isApplied)
			.map((rate) => calculatedTax(rate, format(totals.get(rate).base), format(totals.get(rate).amount)))
	};
}

function calculatedTax(rate: ITaxCalculatorRate, baseAmount: DecimalString, amount: DecimalString): ICalculatedTax {
	return {
		rateKey: rate.key,
		baseAmount,
		amount,
		costTreatment: rate.costTreatment ?? TaxCostTreatmentEnum.PAYABLE
	};
}

function isPayable(rate: ITaxCalculatorRate): boolean {
	return rate.costTreatment !== TaxCostTreatmentEnum.COST_ONLY;
}

function isCost(rate: ITaxCalculatorRate): boolean {
	return (
		rate.costTreatment === TaxCostTreatmentEnum.COST_ONLY ||
		rate.costTreatment === TaxCostTreatmentEnum.PAYABLE_AND_COST
	);
}
