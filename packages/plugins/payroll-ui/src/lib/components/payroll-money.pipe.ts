import { inject, Pipe, PipeTransform } from '@angular/core';
import { Store } from '@gauzy/ui-core/core';
import { AMOUNT_DIGITS, QUANTITY_DIGITS } from '../payroll-ui.helpers';

/** Kept, because the pipes below run again with every change detection. */
const formatters = new Map<string, Intl.NumberFormat | null>();

/** Writes an amount of a currency in the user's language. */
export function formatMoney(value: number | null | undefined, currency: string, locale: string): string {
	const amount = Number(value ?? 0);
	const key = `${locale} ${currency}`;
	if (!formatters.has(key)) {
		formatters.set(key, moneyFormatter(currency, locale));
	}
	return formatters.get(key)?.format(amount) ?? `${amount.toFixed(2)} ${currency}`.trim();
}

function moneyFormatter(currency: string, locale: string): Intl.NumberFormat | null {
	try {
		const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
		if ((formatter.resolvedOptions().maximumFractionDigits ?? AMOUNT_DIGITS) >= AMOUNT_DIGITS) {
			return formatter;
		}
		// A currency without cents: the register keeps two digits all the same, and an amount is never shown rounded.
		return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: AMOUNT_DIGITS });
	} catch {
		// Not a currency code this browser knows: the amount is shown with the code as it is.
		return null;
	}
}

function formatQuantity(value: number, locale: string): string {
	let formatter = formatters.get(locale);
	if (!formatter) {
		formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: QUANTITY_DIGITS });
		formatters.set(locale, formatter);
	}
	return formatter.format(value);
}

/** `amount | payrollMoney: 'EUR'`. Not pure: the user can change the language while the page is open. */
@Pipe({ name: 'payrollMoney', standalone: true, pure: false })
export class PayrollMoneyPipe implements PipeTransform {
	private readonly store = inject(Store);

	transform(value: number | null | undefined, currency: string): string {
		return formatMoney(value, currency, this.store.preferredLanguage || 'en');
	}
}

/** `quantity | payrollQuantity`: hours, days or pieces, with the digits they have. Not pure, as above. */
@Pipe({ name: 'payrollQuantity', standalone: true, pure: false })
export class PayrollQuantityPipe implements PipeTransform {
	private readonly store = inject(Store);

	transform(value: number | null | undefined): string {
		return value === null || value === undefined
			? ''
			: formatQuantity(Number(value), this.store.preferredLanguage || 'en');
	}
}
