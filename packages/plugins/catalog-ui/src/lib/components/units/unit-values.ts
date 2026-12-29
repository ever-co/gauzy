import { DecimalString } from '@gauzy/contracts';

/** The most decimal places a quantity in a unit may have. */
export const UNIT_DECIMAL_PLACES = [0, 1, 2, 3, 4, 5, 6] as const;

/** A factor as the API keeps it, without the zeros that say nothing: "12.0000000000" reads "12". */
export function plainFactor(factor: DecimalString | number | null | undefined): string {
	const text = String(factor ?? '').trim();
	return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** A factor typed with a decimal comma, or with spaces around it, as the API takes it. */
export function typedFactor(text: string): string {
	return text.trim().replace(',', '.');
}

/**
 * Whether a typed factor is one the API keeps exactly: a number of 1 or more, because a family is measured in its
 * smallest unit, with at most 12 digits before the point and 12 after it.
 */
export function isFactor(text: string): boolean {
	const typed = typedFactor(text);
	return /^\d{1,12}(\.\d{1,12})?$/.test(typed) && Number(typed) >= 1;
}
