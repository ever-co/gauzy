import { JobExecutionStatus } from '@gauzy/contracts';
import { ADMIN_RUN_CHART_DAYS } from '../../admin-console-ui.constants';
import { IConsoleJobRun } from '../../models/admin-console.model';

/** The attempts of a job that started in one day, or in one hour. */
export interface IRunBucket {
	start: Date;
	succeeded: number;
	failed: number;
	/** Running, stopped, or skipped because another run was live or the job was paused. */
	other: number;
	/** The mean of the attempts that ended, in milliseconds; none when none did. */
	averageMs: number | null;
}

export interface IRunChart {
	unit: 'day' | 'hour';
	buckets: IRunBucket[];
	/** Set when the job ran more often than one read holds: the chart then starts later than the whole window. */
	partialSince: Date | null;
}

const HOUR_MS = 60 * 60_000;

/** The shortest history a chart by day is worth drawing for; a busier job is drawn by hour. */
const DAYS_WORTH_DRAWING = 4;

function dayOf(instant: Date): Date {
	return new Date(instant.getFullYear(), instant.getMonth(), instant.getDate());
}

function daysAfter(day: Date, days: number): Date {
	return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
}

/** The start of the clock hour, in the reader's time zone (some are half an hour off the others). */
function hourOf(instant: Date): Date {
	const pastTheHour = instant.getMinutes() * 60_000 + instant.getSeconds() * 1_000 + instant.getMilliseconds();
	return new Date(instant.getTime() - pastTheHour);
}

/** The first instant the chart covers: the start of the day thirteen days before today. */
export function runChartStart(now: Date): Date {
	return daysAfter(dayOf(now), 1 - ADMIN_RUN_CHART_DAYS);
}

function emptyBuckets(first: Date, last: Date, next: (start: Date) => Date): IRunBucket[] {
	const buckets: IRunBucket[] = [];
	for (let start = first; start <= last; start = next(start)) {
		buckets.push({ start, succeeded: 0, failed: 0, other: 0, averageMs: null });
	}
	return buckets;
}

/**
 * The bucket an instant is in: the last one that starts at or before it. Its start is not worked out again from the
 * instant, because a clock that moves by half an hour between the two gives another hour than the buckets have.
 */
function bucketAt(buckets: IRunBucket[], instant: Date): IRunBucket | undefined {
	for (let index = buckets.length - 1; index >= 0; index -= 1) {
		if (buckets[index].start <= instant) return buckets[index];
	}
	return undefined;
}

function fill(buckets: IRunBucket[], runs: readonly IConsoleJobRun[]): IRunBucket[] {
	const durations = new Map<IRunBucket, number[]>();
	for (const run of runs) {
		const bucket = bucketAt(buckets, new Date(run.startedAt));
		if (!bucket) continue;
		if (run.status === JobExecutionStatus.SUCCEEDED) bucket.succeeded += 1;
		else if (run.status === JobExecutionStatus.FAILED) bucket.failed += 1;
		else bucket.other += 1;
		const hasEnded = run.status === JobExecutionStatus.SUCCEEDED || run.status === JobExecutionStatus.FAILED;
		if (hasEnded && typeof run.durationMs === 'number') {
			durations.set(bucket, [...(durations.get(bucket) ?? []), run.durationMs]);
		}
	}
	for (const [bucket, values] of durations) {
		bucket.averageMs = values.reduce((sum, value) => sum + value, 0) / values.length;
	}
	return buckets;
}

/**
 * The attempts of the last 14 days, day by day.
 *
 * A job that runs every few minutes has more attempts than one read answers. The chart then covers the attempts that
 * were read, without the first, incomplete day; when they reach back less than four days, or are all of one day, it
 * goes by hour instead.
 *
 * @param runs The attempts read, newest first.
 * @param total How many attempts the window holds.
 * @param now The present, for the last day or hour of the chart.
 */
export function runChartOf(runs: readonly IConsoleJobRun[], total: number, now: Date): IRunChart {
	const today = dayOf(now);
	if (total <= runs.length || runs.length === 0) {
		const days = emptyBuckets(runChartStart(now), today, (day) => daysAfter(day, 1));
		return { unit: 'day', buckets: fill(days, runs), partialSince: null };
	}
	const starts = runs.map((run) => new Date(run.startedAt).getTime());
	const oldest = new Date(Math.min(...starts));
	const newest = new Date(Math.max(...starts));
	const firstWholeDay = daysAfter(dayOf(oldest), 1);
	const goesBackDays = firstWholeDay <= daysAfter(today, 1 - DAYS_WORTH_DRAWING);
	if (goesBackDays && newest >= firstWholeDay) {
		const days = emptyBuckets(firstWholeDay, today, (day) => daysAfter(day, 1));
		return { unit: 'day', buckets: fill(days, runs), partialSince: firstWholeDay };
	}
	// The first hour is left out as well, unless every attempt read is of that hour.
	const firstWholeHour = new Date(hourOf(oldest).getTime() + HOUR_MS);
	const isFirstHourLeftOut = newest >= firstWholeHour;
	const firstHour = isFirstHourLeftOut ? firstWholeHour : hourOf(oldest);
	const hours = emptyBuckets(firstHour, now, (hour) => new Date(hour.getTime() + HOUR_MS));
	return {
		unit: 'hour',
		buckets: fill(hours, runs),
		partialSince: isFirstHourLeftOut ? firstWholeHour : oldest
	};
}
