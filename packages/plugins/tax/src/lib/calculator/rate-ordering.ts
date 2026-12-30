import { BadRequestException } from '@nestjs/common';
import { TaxCalculationBasisEnum } from '@gauzy/contracts';
import { ITaxCalculatorRate } from './calculator.types';

/**
 * The order the rates of a document are applied in: the lowest priority first, then by code.
 *
 * The order is the same on every line and on every run. Two rates of one priority and one code follow their keys, and
 * texts are compared by their characters, so that no locale changes the order.
 *
 * @param rates The rates, in any order.
 * @returns The rates in the order they are applied.
 */
export function orderRates(rates: readonly ITaxCalculatorRate[]): ITaxCalculatorRate[] {
	return [...rates].sort(
		(left, right) =>
			left.priority - right.priority ||
			compareText(left.code || '', right.code || '') ||
			compareText(left.key, right.key)
	);
}

/**
 * Refuses a rate on named earlier taxes that no order can satisfy.
 *
 * A name that matches none of the rates is accepted: the tax it names does not apply here, so it adds nothing to the
 * base. Whether that tax can ever apply together with the rate is known only where a rate is saved.
 *
 * @param ordered The rates in the order they are applied.
 * @throws BadRequestException when a rate names no earlier tax, itself, or a rate applied after it.
 */
export function assertRateDependencies(ordered: readonly ITaxCalculatorRate[]): void {
	ordered.forEach((rate, position) => {
		if (rate.basis !== TaxCalculationBasisEnum.PRIOR_TAX) {
			return;
		}

		const named = new Set(rate.basisRateCodes);

		if (!named.size) {
			throw new BadRequestException(
				`TAX_RATE_BASIS_EMPTY: the rate ${describeRate(rate)} applies to earlier taxes and names none.`
			);
		}
		if (rate.code && named.has(rate.code)) {
			throw new BadRequestException(
				`TAX_RATE_DEPENDS_ON_ITSELF: the rate ${describeRate(rate)} names itself as an earlier tax.`
			);
		}

		const later = ordered.slice(position + 1).find((other) => other.code && named.has(other.code));

		if (later) {
			throw new BadRequestException(
				`TAX_RATE_DEPENDS_ON_LATER: the rate ${describeRate(rate)} names ${describeRate(later)}, ` +
					'which is applied after it.'
			);
		}
	});
}

/**
 * @param rate A rate.
 * @returns What a message calls it: its code, or its key when it has none.
 */
export function describeRate(rate: ITaxCalculatorRate): string {
	return `"${rate.code || rate.key}"`;
}

function compareText(left: string, right: string): number {
	if (left === right) {
		return 0;
	}

	return left < right ? -1 : 1;
}
