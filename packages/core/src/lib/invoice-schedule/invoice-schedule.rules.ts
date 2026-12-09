import {
	IInvoiceSchedulePeriod,
	InvoiceScheduleFrequencyEnum,
	IRecurrenceRule,
	RecurrenceFrequency
} from '@gauzy/contracts';
import { daysBetween, lastOccurrenceIndexOnOrBefore, recurrencePeriodAt } from '../recurrence/recurrence.rules';

// Moved to the shared recurrence rules; kept here so existing imports keep working.
export { addDaysToDay, addMonthsToDay, daysBetween, isRealDay } from '../recurrence/recurrence.rules';

/**
 * The rules of a billing schedule's periods, on calendar days (`YYYY-MM-DD`) of the organization's time zone. A day is
 * not an instant: the same key means the same day in every zone, and the sweep reads "today" in the organization's own.
 *
 * Periods follow each other from the schedule's start day, with no gap and no overlap: every week, every two weeks, or
 * every month. A monthly period ends the day before the same day of the next month, counted from the start day each
 * time, so a schedule started on the 31st never drifts: its periods run to the day before the 28th, 29th, 30th or 31st
 * its month has. The invoice of a period is made on the day after it: its run day.
 */

/** How many days after its run day a period's invoice is still made: a sweep that did not run for a while catches up. */
export const INVOICE_SCHEDULE_CATCH_UP_DAYS = 7;

/** The schedule fields the periods are counted from. */
export interface IInvoiceScheduleTimeline {
	frequency: InvoiceScheduleFrequencyEnum;
	startDay: string;
}

/** A period, with its rank among the schedule's periods (0 for the first). */
export interface IRankedInvoiceSchedulePeriod extends IInvoiceSchedulePeriod {
	index: number;
}

/** The shared recurrence the schedule's periods follow: one period starts on each occurrence. */
function recurrenceOf(timeline: IInvoiceScheduleTimeline): IRecurrenceRule {
	switch (timeline.frequency) {
		case InvoiceScheduleFrequencyEnum.WEEKLY:
			return { frequency: RecurrenceFrequency.WEEKLY, startOn: timeline.startDay };
		case InvoiceScheduleFrequencyEnum.BIWEEKLY:
			return { frequency: RecurrenceFrequency.WEEKLY, interval: 2, startOn: timeline.startDay };
		default:
			return { frequency: RecurrenceFrequency.MONTHLY, startOn: timeline.startDay };
	}
}

/**
 * The period of that rank: from its first day to the day before the next period starts, and its run day.
 *
 * @param timeline The schedule's frequency and start day.
 * @param index The period's rank, 0 for the first.
 */
export function periodAt(timeline: IInvoiceScheduleTimeline, index: number): IRankedInvoiceSchedulePeriod {
	return recurrencePeriodAt(recurrenceOf(timeline), index);
}

/**
 * The rank of the last period whose run day has come by `day`, or a negative rank when none has: a period's run day
 * is the start of the next one.
 */
function lastRunRankBy(timeline: IInvoiceScheduleTimeline, day: string): number {
	return lastOccurrenceIndexOnOrBefore(recurrenceOf(timeline), day) - 1;
}

/**
 * The last period whose run day has come by `day`, that day included; null while the first run day is still ahead.
 *
 * @param timeline The schedule's frequency and start day.
 * @param day A day of the organization's time zone, `YYYY-MM-DD`.
 */
export function lastRunPeriodBy(timeline: IInvoiceScheduleTimeline, day: string): IRankedInvoiceSchedulePeriod | null {
	const rank = lastRunRankBy(timeline, day);
	if (rank < 0) {
		return null;
	}
	return periodAt(timeline, rank);
}

/**
 * The first period whose run day is after `day`.
 *
 * @param timeline The schedule's frequency and start day.
 * @param day A day of the organization's time zone, `YYYY-MM-DD`.
 */
export function firstPeriodRunAfter(timeline: IInvoiceScheduleTimeline, day: string): IRankedInvoiceSchedulePeriod {
	const rank = Math.max(lastRunRankBy(timeline, day) + 1, 0);
	return periodAt(timeline, rank);
}

/**
 * The period whose invoice is due today, if any: the last one whose run day has come, unless that day was before the
 * schedule ran (`activeSinceDay`: its creation or its last resume, so the past is never billed), or more than
 * {@link INVOICE_SCHEDULE_CATCH_UP_DAYS} days ago. Only the last period is ever due, so a sweep that did not run for a
 * while, or a start day in the past, makes one invoice at most, never a burst.
 *
 * @param timeline The schedule's frequency and start day.
 * @param today Today in the organization's time zone, `YYYY-MM-DD`.
 * @param activeSinceDay The day the schedule started running, in the organization's time zone.
 */
export function duePeriodOf(
	timeline: IInvoiceScheduleTimeline,
	today: string,
	activeSinceDay: string
): IRankedInvoiceSchedulePeriod | null {
	const period = lastRunPeriodBy(timeline, today);
	if (!period) {
		return null;
	}
	const ranBeforeSchedule = period.runDay < activeSinceDay;
	const isTooLate = daysBetween(period.runDay, today) > INVOICE_SCHEDULE_CATCH_UP_DAYS;
	if (ranBeforeSchedule || isTooLate) {
		return null;
	}
	return period;
}

/**
 * The next period the schedule will bill: the period due today when it has not been billed yet, else the first one
 * whose run day is ahead.
 *
 * @param timeline The schedule's frequency and start day.
 * @param today Today in the organization's time zone, `YYYY-MM-DD`.
 * @param activeSinceDay The day the schedule started running, in the organization's time zone.
 * @param isBilled Whether a run of the period starting on that day was already made.
 */
export function nextPeriodOf(
	timeline: IInvoiceScheduleTimeline,
	today: string,
	activeSinceDay: string,
	isBilled: (periodStart: string) => boolean
): IRankedInvoiceSchedulePeriod {
	const due = duePeriodOf(timeline, today, activeSinceDay);
	if (due && !isBilled(due.startDay)) {
		return due;
	}
	return firstPeriodRunAfter(timeline, today);
}

/** The schedule's period as the API answers it, without its rank. */
export function periodView(period: IRankedInvoiceSchedulePeriod): IInvoiceSchedulePeriod {
	return { startDay: period.startDay, endDay: period.endDay, runDay: period.runDay };
}
