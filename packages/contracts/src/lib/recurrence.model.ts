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
	/** The last day an occurrence may fall on, `YYYY-MM-DD`; none when left out. */
	endOn?: string | null;
	/** How many occurrences there are at most; no limit when left out. */
	maxOccurrences?: number | null;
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
