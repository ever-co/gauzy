import { BadRequestException } from '@nestjs/common';
import { CurrencyCode, DecimalString, TaxCostTreatmentEnum } from '@gauzy/contracts';
import { Money, formatDecimalUnits, pow10 } from '@gauzy/core';
import { ICalculatedDocumentTax, ICalculatedTax } from './calculator.types';
import { roundApart } from './distribution';
import { IExactFraction, multiplyFractions, sumFractions, toFraction } from './exact-fraction';
import { roundToUnits } from './rounding';

/** How a document's amounts become amounts in its organization's currency. */
export interface IOrganizationCurrencyConversion {
	organizationCurrency: CurrencyCode;
	/** The organization currency's decimal places, read from the precision table when omitted. */
	decimals?: number;
	/** How much of the organization's currency one unit of the document's currency is worth. */
	exchangeRate: DecimalString;
}

/** One tax of one line in the organization's currency. */
export interface ITaxCurrencyTwin {
	lineKey: string;
	rateKey: string;
	organizationBaseAmount: DecimalString;
	organizationAmount: DecimalString;
}

export interface IDocumentTaxTwins {
	organizationCurrency: CurrencyCode;
	/** The document's payable tax, converted once. */
	organizationTaxTotal: DecimalString;
	/** One entry per tax of the document: line by line, each line's in the order the rates were applied. */
	taxes: ITaxCurrencyTwin[];
}

/**
 * Converts the taxes of a document to the organization's currency.
 *
 * Each amount is converted and rounded on its own. The document's payable tax is converted once, and what the lines
 * miss of it goes on the last tax line, so the converted lines sum to the converted total. Cost-only taxes are not in
 * that total; they settle among themselves in the same way.
 *
 * @param document The document's taxes, as they were computed.
 * @param conversion The organization's currency and the document's rate.
 * @returns The converted taxes.
 * @throws BadRequestException when the exchange rate is not above zero.
 */
export function organizationCurrencyTwins(
	document: ICalculatedDocumentTax,
	conversion: IOrganizationCurrencyConversion
): IDocumentTaxTwins {
	const { currency: organizationCurrency, decimals } = Money.zero(
		conversion.organizationCurrency,
		conversion.decimals
	);
	const exchangeRate = toFraction(conversion.exchangeRate);

	if (exchangeRate.numerator <= 0n) {
		throw new BadRequestException(
			`TAX_EXCHANGE_RATE_INVALID: ${conversion.exchangeRate} is not a rate from ${document.currency} to ` +
				`${organizationCurrency}.`
		);
	}

	const unitsPerCurrency = toFraction(pow10(decimals));
	const convert = (amount: DecimalString): IExactFraction =>
		multiplyFractions(multiplyFractions(toFraction(amount), exchangeRate), unitsPerCurrency);
	const format = (units: bigint): DecimalString => formatDecimalUnits(units, decimals);

	const taxes = document.lines.flatMap((line) => line.taxes.map((tax) => ({ lineKey: line.key, tax })));
	const converted = new Map<ICalculatedTax, bigint>();

	for (const isPayable of [true, false]) {
		const settled = taxes
			.map(({ tax }) => tax)
			.filter((tax) => (tax.costTreatment !== TaxCostTreatmentEnum.COST_ONLY) === isPayable);
		const amounts = settled.map((tax) => convert(tax.amount));
		const parts = roundApart(roundToUnits(sumFractions(amounts)), amounts);

		settled.forEach((tax, index) => converted.set(tax, parts[index]));
	}

	return {
		organizationCurrency,
		organizationTaxTotal: format(roundToUnits(convert(document.taxTotal))),
		taxes: taxes.map(({ lineKey, tax }) => ({
			lineKey,
			rateKey: tax.rateKey,
			organizationBaseAmount: format(roundToUnits(convert(tax.baseAmount))),
			organizationAmount: format(converted.get(tax))
		}))
	};
}
