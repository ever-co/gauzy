import { inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { DecimalText } from '../models/returns.model';

const DATE_STYLES = {
	day: { dateStyle: 'medium' },
	dateTime: { dateStyle: 'medium', timeStyle: 'short' }
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** What a cell shows when there is nothing to show. */
const NONE = '–';

/** Dates, quantities and amounts, written the way of the language the app is shown in. */
@Injectable({ providedIn: 'root' })
export class ReturnsFormatService {
	private readonly translate = inject(TranslateService);
	private readonly dateFormats = new Map<string, Intl.DateTimeFormat>();

	/** `Dec 28, 2026`. */
	day(instant: string | null | undefined): string {
		return this.dateIn(instant, 'day');
	}

	/** `Dec 28, 2026, 2:00 PM`. */
	dateTime(instant: string | null | undefined): string {
		return this.dateIn(instant, 'dateTime');
	}

	/** `3`, `1.5`: without the zeros the API keeps after the point. */
	quantity(value: DecimalText | number | null | undefined): string {
		if (value === null || value === undefined || value === '') return NONE;
		return new Intl.NumberFormat(this.language, { maximumFractionDigits: 6 }).format(Number(value));
	}

	money(amount: DecimalText | number | null | undefined, currency: string): string {
		if (amount === null || amount === undefined || amount === '') return NONE;
		try {
			return new Intl.NumberFormat(this.language, { style: 'currency', currency }).format(Number(amount));
		} catch {
			// A code the browser does not know is written out beside the number.
			return `${this.quantity(amount)} ${currency}`;
		}
	}

	private dateIn(instant: string | null | undefined, style: keyof typeof DATE_STYLES): string {
		const date = instant ? new Date(instant) : null;
		if (!date || Number.isNaN(date.getTime())) return NONE;
		// Kept, because a format costs far more to make than to use.
		const key = `${this.language ?? ''} ${style}`;
		let format = this.dateFormats.get(key);
		if (!format) {
			format = new Intl.DateTimeFormat(this.language, DATE_STYLES[style]);
			this.dateFormats.set(key, format);
		}
		return format.format(date);
	}

	/** The language the app shows; the browser's own while none is chosen yet. */
	private get language(): string | undefined {
		return this.translate.getCurrentLang() || undefined;
	}
}
