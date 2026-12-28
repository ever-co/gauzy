import { inject, Pipe, PipeTransform } from '@angular/core';
import { Store } from '@gauzy/ui-core/core';
import { plainDecimal } from '../purchasing-ui.helpers';

const formatters = new Map<string, Intl.NumberFormat | null>();

/** Writes an exact decimal string as an amount of a currency, in the user's language. */
export function formatMoney(value: string | null | undefined, currency: string, locale: string, digits = 2): string {
	const amount = plainDecimal(value ?? '0') || '0';
	const key = `${locale} ${currency} ${digits}`;
	if (!formatters.has(key)) {
		formatters.set(key, moneyFormatter(currency, locale, digits));
	}
	// `Intl` reads a decimal string exactly; the type of the installed library only knows numbers.
	return formatters.get(key)?.format(amount as unknown as number) ?? `${amount} ${currency}`.trim();
}

function moneyFormatter(currency: string, locale: string, digits: number): Intl.NumberFormat | null {
	try {
		const standard = new Intl.NumberFormat(locale, { style: 'currency', currency });
		const own = standard.resolvedOptions().maximumFractionDigits;
		return digits <= own
			? standard
			: new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: digits });
	} catch {
		// Not a currency code this browser knows: the amount is shown with the code as it is.
		return null;
	}
}

/**
 * `amount | purchasingMoney: 'EUR'`; a unit price takes `: 6` to keep every digit it was agreed with. Not pure: the
 * same amount is written another way once the user changes the language.
 */
@Pipe({ name: 'purchasingMoney', standalone: true, pure: false })
export class PurchasingMoneyPipe implements PipeTransform {
	private readonly store = inject(Store);

	transform(value: string | null | undefined, currency: string, digits = 2): string {
		return formatMoney(value, currency, this.store.preferredLanguage || 'en', digits);
	}
}
