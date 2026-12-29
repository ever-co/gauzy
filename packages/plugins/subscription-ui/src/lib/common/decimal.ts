/** The digits after the point that the API keeps of a quantity. */
const QUANTITY_DECIMALS = 6;
/** The digits of a percentage: the API keeps six of the fraction, and a fraction is a hundredth of it. */
const PERCENT_DECIMALS = 4;

/**
 * A number somebody typed, with a point or a comma before its decimals, or nothing when it is not one. More decimals
 * than asked for are refused rather than guessed at: `1,000` may be a thousand or one.
 */
function typedDecimal(text: string, decimals: number): string | null {
	const match = /^(\d+)(?:[.,](\d+))?$/.exec(text.trim());
	if (!match || (match[2]?.length ?? 0) > decimals) return null;
	return plain(match[1], match[2]);
}

/** A decimal without the zeros that say nothing: `007.50` is `7.5`. */
function plain(whole: string, decimals = ''): string {
	const digits = decimals.replace(/0+$/, '');
	return `${whole.replace(/^0+(?=\d)/, '')}${digits ? `.${digits}` : ''}`;
}

/** The amount typed as an exact decimal, when it has no more decimals than the currency. */
export function typedAmount(text: string, currency: string): string | null {
	return typedDecimal(text, currencyDecimals(currency));
}

/** The quantity typed, when it is above zero. */
export function typedQuantity(text: string): string | null {
	const typed = typedDecimal(text, QUANTITY_DECIMALS);
	return typed !== null && Number(typed) > 0 ? typed : null;
}

/** The whole number typed, when it is not below the least one allowed. */
export function typedWhole(text: string, least: number): number | null {
	const typed = typedDecimal(text, 0);
	const value = Number(typed);
	return typed !== null && Number.isSafeInteger(value) && value >= least ? value : null;
}

/** The percentage typed, from 0 to 100, as the fraction the API keeps: `12.5` is `0.125`. */
export function typedPercent(text: string): string | null {
	const typed = typedDecimal(text, PERCENT_DECIMALS);
	if (typed === null || Number(typed) > 100) return null;
	const [whole, decimals = ''] = typed.split('.');
	const digits = whole.padStart(3, '0');
	return plain(digits.slice(0, -2), `${digits.slice(-2)}${decimals}`);
}

/** The percentage of a fraction, moved by its digits so that nothing is rounded: `0.125000` is `12.5`. */
export function percentOf(fraction: string | number): string {
	const [whole, decimals = ''] = String(fraction).split('.');
	const digits = decimals.padEnd(2, '0');
	return plain(`${whole}${digits.slice(0, 2)}`, digits.slice(2));
}

/** A decimal of the API as somebody would type it: `49.000000` is `49`. */
export function typeable(value: string | number | null | undefined): string {
	if (value === null || value === undefined || value === '') return '';
	const [whole, decimals] = String(value).split('.');
	return plain(whole, decimals);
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
