import { WeekDaysEnum } from './organization.model';

/** How often a recurrence repeats; the step is multiplied by the rule's `interval`. */
export enum RecurrenceFrequency {
	DAILY = 'DAILY',
	WEEKLY = 'WEEKLY',
	MONTHLY = 'MONTHLY',
	QUARTERLY = 'QUARTERLY',
	HALF_YEARLY = 'HALF_YEARLY',
	YEARLY = 'YEARLY'
}

/** What happens to an occurrence that falls on a holiday or a weekend of the organization. */
export enum RecurrenceHolidayPolicy {
	NONE = 'NONE',
	SKIP = 'SKIP',
	NEXT_WORKING_DAY = 'NEXT_WORKING_DAY'
}

/** Which of the dates missed while the platform was down or the recurrence was paused are created. */
export enum RecurrenceCatchUp {
	ALL = 'ALL',
	LATEST = 'LATEST',
	NONE = 'NONE'
}

/** The `dayOfMonth` that stands for the last day of each month. */
export const RECURRENCE_LAST_DAY_OF_MONTH = -1;

/** The `position` that stands for the last such weekday of each month. */
export const RECURRENCE_LAST_WEEKDAY_OF_MONTH = -1;

/** One weekday of a month, such as its second Tuesday or its last Friday. */
export interface IRecurrenceWeekdayOfMonth {
	weekday: WeekDaysEnum;
	/** 1 to 5 from the start of the month, or -1 for the last one. A month without a fifth one has no occurrence. */
	position: number;
}

/**
 * When a recurrence happens, on calendar days (`YYYY-MM-DD`) of the organization's time zone: a day is not an
 * instant, so the same key means the same day in every zone.
 */
export interface IRecurrenceRule {
	frequency: RecurrenceFrequency;
	/** Every how many steps of the frequency: 2 with `WEEKLY` is every two weeks. Defaults to 1. */
	interval?: number;
	/** The first day the recurrence may happen, `YYYY-MM-DD`. */
	startOn: string;
	/**
	 * For the month-based frequencies, the day of the month, 1 to 31, or -1 for the last day. A month with fewer
	 * days uses its last day. Left out, the day of `startOn` is kept, counted from `startOn` each time so it never
	 * drifts.
	 */
	dayOfMonth?: number | null;
	/**
	 * What a month without the rule's day does: `true` leaves that month out, otherwise its last day is used. It
	 * matters from the 29th on.
	 */
	skipMissingDay?: boolean | null;
	/**
	 * For the month-based frequencies, a weekday of the month instead of a day of the month, so never both. A yearly
	 * rule keeps the month of `startOn`: the fourth Thursday of November is a yearly rule that starts in November.
	 */
	weekdayOfMonth?: IRecurrenceWeekdayOfMonth | null;
	/**
	 * For `WEEKLY`, the weekdays it happens on, at least one, in any order. Left out, the weekday of `startOn`. The
	 * first occurrence is the first of them on or after `startOn`.
	 */
	weekdays?: WeekDaysEnum[] | null;
	/**
	 * The day a week starts on, which decides which weeks a list of weekdays every two or more weeks takes. Monday
	 * when left out.
	 */
	startWeekOn?: WeekDaysEnum | null;
	/** The last day an occurrence may fall on, `YYYY-MM-DD`; none when left out. */
	endOn?: string | null;
	/** How many occurrences there are at most; no limit when left out. A skipped day counts as one of them. */
	maxOccurrences?: number | null;
	/** Days without their occurrence, `YYYY-MM-DD`; a day the rule does not come to changes nothing. */
	skipDates?: string[] | null;
}

/** The time of day the occurrences of a rule start at, on the clocks of a time zone. */
export interface IRecurrenceClock {
	/** `HH:mm` or `HH:mm:ss`; `00:00` for an occurrence that takes the whole day. */
	time: string;
	/** An IANA name, such as `Europe/Paris`. */
	timeZone: string;
}

/** An occurrence and the instant it starts at. */
export interface IRecurrenceInstant {
	/** The day of the rule, `YYYY-MM-DD`, which names the occurrence in its series. */
	day: string;
	startAt: Date;
}

/** A series cut in two at one of its occurrences; together both parts have the days of the whole. */
export interface IRecurrenceSplit {
	/** The part that ends the day before the cut, or `null` when no occurrence is left before the cut. */
	before: IRecurrenceRule | null;
	/** The part from the cut on. */
	following: IRecurrenceRule;
}

/** What fills in a text: a number, days (`YYYY-MM-DD`) the reader's language formats, or other texts. */
export type RecurrenceTextParam = number | string | string[] | IRecurrenceText | IRecurrenceText[];

/** A text to be said in the reader's language: its translation key and what fills it in. */
export interface IRecurrenceText {
	key: string;
	params?: Record<string, RecurrenceTextParam>;
}

/**
 * The period that starts on one occurrence: it runs to the day before the next occurrence, and its run day is the
 * next occurrence, the first day the whole period is behind.
 */
export interface IRecurrencePeriod {
	/** The rank of the occurrence that starts the period, 0 for the first. */
	index: number;
	startDay: string;
	endDay: string;
	runDay: string;
}
