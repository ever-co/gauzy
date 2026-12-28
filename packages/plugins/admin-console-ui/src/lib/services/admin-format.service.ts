import { inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type TimeUnit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day';

/** The larger and the smaller unit a duration is written in, from the longest down. */
const DURATION_STEPS: readonly { from: number; unit: TimeUnit; size: number; restUnit: TimeUnit; restSize: number }[] =
	[
		{ from: DAY, unit: 'day', size: DAY, restUnit: 'hour', restSize: HOUR },
		{ from: HOUR, unit: 'hour', size: HOUR, restUnit: 'minute', restSize: MINUTE },
		{ from: MINUTE, unit: 'minute', size: MINUTE, restUnit: 'second', restSize: SECOND }
	];

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;

const DATE_STYLES = {
	dateTime: { dateStyle: 'medium', timeStyle: 'medium' },
	day: { month: 'short', day: 'numeric' },
	dayAndHour: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** The parameters of the text that says how many of a job's runs failed. */
export interface IFailedRuns {
	failed: string;
	runs: string;
}

/** The prefix of an interval in the console's schedule notation, `every:<ms>`. */
const INTERVAL = /^every:(\d+)$/;

/**
 * Dates, durations, ages, sizes and schedules in words of the language the app is shown in. They come from the browser
 * (`Intl`), so none of them is a translation key.
 */
@Injectable({ providedIn: 'root' })
export class AdminFormatService {
	private readonly translate = inject(TranslateService);
	private readonly dateFormats = new Map<string, Intl.DateTimeFormat>();

	/** `850 ms`, `12.4 sec`, `3 min 5 sec`, `2 hr 10 min`; a dash for none. */
	duration(milliseconds: number | null | undefined): string {
		if (milliseconds === null || milliseconds === undefined) return '–';
		const value = Math.max(0, milliseconds);
		if (value < SECOND) return this.unit(Math.round(value), 'millisecond');
		// Rounded first, so that 59.6 seconds reads as a minute and not as 60 seconds.
		const whole = Math.round(value / SECOND) * SECOND;
		const step = DURATION_STEPS.find((one) => whole >= one.from);
		if (!step) return this.unit(Math.round(value / 100) / 10, 'second');
		const count = Math.floor(whole / step.size);
		const rest = Math.floor((whole - count * step.size) / step.restSize);
		const head = this.unit(count, step.unit);
		return rest > 0 ? `${head} ${this.unit(rest, step.restUnit)}` : head;
	}

	/** How long ago an instant was: `20 seconds ago`, `3 hours ago`. */
	ago(instant: string | null | undefined, now: Date = new Date()): string {
		if (!instant) return '–';
		// A process whose clock is a little ahead of this one was seen now, not in the future.
		const seconds = Math.max(0, Math.round((now.getTime() - new Date(instant).getTime()) / SECOND));
		if (Number.isNaN(seconds)) return '–';
		const format = new Intl.RelativeTimeFormat(this.language, { numeric: 'always' });
		if (seconds < 60) return format.format(-seconds, 'second');
		const minutes = Math.round(seconds / 60);
		if (minutes < 60) return format.format(-minutes, 'minute');
		const hours = Math.round(minutes / 60);
		if (hours < 48) return format.format(-hours, 'hour');
		return format.format(-Math.round(hours / 24), 'day');
	}

	/** `512 byte`, `1.4 kB`, `3 MB`. */
	bytes(size: number | null | undefined): string {
		if (size === null || size === undefined) return '–';
		let value = Math.max(0, size);
		let index = 0;
		while (value >= 1_000 && index < BYTE_UNITS.length - 1) {
			value /= 1_000;
			index += 1;
		}
		return this.unit(Math.round(value * 10) / 10, BYTE_UNITS[index]);
	}

	/** An instant with its day and time, in the language of the app and the time zone of the browser. */
	dateTime(instant: string | Date | null | undefined): string {
		return this.dateIn(instant, 'dateTime');
	}

	/** `Dec 28`. */
	day(instant: string | Date | null | undefined): string {
		return this.dateIn(instant, 'day');
	}

	/** `Dec 28, 2:00 PM`. */
	dayAndHour(instant: string | Date | null | undefined): string {
		return this.dateIn(instant, 'dayAndHour');
	}

	number(value: number | null | undefined): string {
		return value === null || value === undefined ? '–' : new Intl.NumberFormat(this.language).format(value);
	}

	/**
	 * How many of a job's runs failed, as the parameters of its text; nothing for a job without a run.
	 *
	 * Said as it is counted, not turned into a rate of success: the API counts a run that was cut short (its process
	 * ended, or an operator stopped it) as a run and not as a failure, so what is left is not what succeeded.
	 */
	failedRuns(runs: number, failures: number): IFailedRuns | null {
		return runs > 0 ? { failed: this.number(failures), runs: this.number(runs) } : null;
	}

	/** The interval of a schedule in words, or nothing for a cron expression (shown as it is written). */
	interval(schedule: string | null | undefined): string | null {
		const match = INTERVAL.exec(schedule ?? '');
		return match ? this.duration(Number(match[1])) : null;
	}

	private dateIn(instant: string | Date | null | undefined, style: keyof typeof DATE_STYLES): string {
		const date = instant ? new Date(instant) : null;
		if (!date || Number.isNaN(date.getTime())) return '–';
		// Kept, because a format costs far more to make than to use, and a list shows two dates a row.
		const key = `${this.language ?? ''} ${style}`;
		let format = this.dateFormats.get(key);
		if (!format) {
			format = new Intl.DateTimeFormat(this.language, DATE_STYLES[style]);
			this.dateFormats.set(key, format);
		}
		return format.format(date);
	}

	private unit(value: number, unit: string): string {
		return new Intl.NumberFormat(this.language, {
			style: 'unit',
			unit,
			unitDisplay: 'short',
			maximumFractionDigits: 1
		}).format(value);
	}

	/** The language the app shows; the browser's own while none is chosen yet. */
	private get language(): string | undefined {
		return this.translate.getCurrentLang() || undefined;
	}
}
