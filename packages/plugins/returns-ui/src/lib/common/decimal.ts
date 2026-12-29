/** The digits after the point that the API keeps of a quantity. */
const QUANTITY_SCALE = 6;
const SCALE = 10 ** QUANTITY_SCALE;

/** A quantity in whole millionths, so that sums and comparisons are exact. */
export function quantityUnits(quantity: string | number | null | undefined): number {
	const value = Number(quantity ?? 0);
	return Number.isFinite(value) ? Math.round(value * SCALE) : 0;
}

export function quantityOf(units: number): number {
	return units / SCALE;
}

/** The sum of quantities, exact to the millionth. */
export function sumQuantities(quantities: readonly (string | number | null | undefined)[]): number {
	return quantityOf(quantities.reduce<number>((sum, quantity) => sum + quantityUnits(quantity), 0));
}

/**
 * A number somebody typed, with a point or a comma before its decimals, or nothing when it is not one. More decimals
 * than asked for are refused rather than guessed at: `1,000` may be a thousand or one.
 */
function typedDecimal(text: string, decimals: number): string | null {
	const match = /^(\d+)(?:[.,](\d+))?$/.exec(text.trim());
	if (!match || (match[2]?.length ?? 0) > decimals) return null;
	return match[2] ? `${match[1]}.${match[2]}` : match[1];
}

/** The quantity typed: zero for an empty field, nothing for what is not a quantity. */
export function typedQuantity(text: string): number | null {
	if (!text.trim()) return 0;
	const typed = typedDecimal(text, QUANTITY_SCALE);
	return typed === null ? null : Number(typed);
}

/** The amount typed as an exact decimal, when it is above zero and has no more decimals than the currency. */
export function typedAmount(text: string, currency: string): string | null {
	const typed = typedDecimal(text, currencyDecimals(currency));
	return typed !== null && Number(typed) > 0 ? typed : null;
}

/** The decimals of a currency: two for the dollar, none for the yen; two for a code the browser does not know. */
export function currencyDecimals(currency: string): number {
	try {
		const format = new Intl.NumberFormat('en', { style: 'currency', currency });
		return format.resolvedOptions().maximumFractionDigits ?? 2;
	} catch {
		return 2;
	}
}
