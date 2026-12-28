import { inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { DecimalText, ISubscriptionPlan } from '../models/subscription.model';

const DATE_STYLES = {
	day: { dateStyle: 'medium' },
	dateTime: { dateStyle: 'medium', timeStyle: 'short' },
	month: { month: 'long', year: 'numeric' },
	monthName: { month: 'short' }
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const MONTHS_OF_A_QUARTER = 3;

/** The billing periods as the units of time a browser can count. */
const UNITS = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const;

/** What a cell shows when there is nothing to show. */
const NONE = '–';

/** Dates, quantities and amounts, written the way of the language the app is shown in. */
@Injectable({ providedIn: 'root' })
export class SubscriptionFormatService {
	private readonly translate = inject(TranslateService);
	private readonly dateFormats = new Map<string, Intl.DateTimeFormat>();

	/** `Dec 28, 2026`. */
	day(instant: string | Date | null | undefined): string {
		return this.dateIn(instant, 'day');
	}

	/** `Dec 28, 2026, 2:00 PM`. */
	dateTime(instant: string | Date | null | undefined): string {
		return this.dateIn(instant, 'dateTime');
	}

	/** `Dec 1, 2026 – Jan 1, 2027`. */
	period(start: string | null | undefined, end: string | null | undefined): string {
		return start && end ? `${this.day(start)} – ${this.day(end)}` : this.day(start ?? end);
	}

	/** `December 2026`; the month counts from 0. */
	month(year: number, month: number): string {
		return this.dateIn(new Date(year, month, 1), 'month');
	}

	/** `Dec`; the month counts from 0. */
	monthName(month: number): string {
		return this.dateIn(new Date(2026, month, 1), 'monthName');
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

	/** `12.5%` of the fraction `0.125`. */
	percent(fraction: DecimalText | null | undefined): string {
		if (!Number(fraction)) return NONE;
		return new Intl.NumberFormat(this.language, { style: 'percent', maximumFractionDigits: 4 }).format(
			Number(fraction)
		);
	}

	/** `Every month`, `Every 3 months`; two quarters are `Every 6 months`. */
	cadence({ billingPeriod, billingInterval }: Pick<ISubscriptionPlan, 'billingPeriod' | 'billingInterval'>): string {
		if (billingInterval <= 1) return this.translate.instant(`SUBSCRIPTIONS.EVERY.${billingPeriod}.ONE`);
		const [period, count] =
			billingPeriod === 'QUARTERLY'
				? (['MONTHLY', billingInterval * MONTHS_OF_A_QUARTER] as const)
				: ([billingPeriod, billingInterval] as const);
		// The browser knows the form a word takes after each number; the texts cannot hold them all.
		const time = new Intl.NumberFormat(this.languages, {
			style: 'unit',
			unit: UNITS[period],
			unitDisplay: 'long'
		}).format(count);
		return this.translate.instant(`SUBSCRIPTIONS.EVERY.${period}.MANY`, { time });
	}

	private dateIn(instant: string | Date | null | undefined, style: keyof typeof DATE_STYLES): string {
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

	/** For words: a language the browser has none of is shown in English, as the texts of the app are. */
	private get languages(): string[] | undefined {
		return this.language ? [this.language, 'en'] : undefined;
	}

	/** The language the app shows; the browser's own while none is chosen yet. */
	private get language(): string | undefined {
		return this.translate.getCurrentLang() || undefined;
	}
}
