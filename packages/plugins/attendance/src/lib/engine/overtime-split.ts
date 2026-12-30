import { IAttendanceWeek, IOvertimeSplit } from './engine.types';
import { IMinuteSpan, intersectSpans, lastMinutes, minutesIn } from './intervals';

export const NO_OVERTIME: Readonly<IOvertimeSplit> = { dailyMinutes: 0, weeklyMinutes: 0, nightMinutes: 0 };

/**
 * Splits the overtime of a day: first what is above its expected time, then what the rest of the day adds above the
 * weekly maximum. Overtime of earlier days is not part of the week so far, so no minute counts twice.
 *
 * Overtime is the end of the working time: that is the part held against the night period.
 *
 * @param workedMinutes The worked time of the day, its unpaid break taken off.
 * @param worked When it was worked.
 * @param night The part of it inside the night period.
 */
export function splitOvertime(
	workedMinutes: number,
	expectedMinutes: number,
	worked: readonly IMinuteSpan[],
	night: readonly IMinuteSpan[],
	week?: IAttendanceWeek | null
): IOvertimeSplit {
	const dailyMinutes = Math.max(0, workedMinutes - expectedMinutes);
	const regularMinutes = workedMinutes - dailyMinutes;
	const weeklyMinutes = week ? aboveWeek(regularMinutes, week) : 0;
	const overtime = lastMinutes(worked, dailyMinutes + weeklyMinutes);
	return { dailyMinutes, weeklyMinutes, nightMinutes: minutesIn(intersectSpans(overtime, night)) };
}

function aboveWeek(regularMinutes: number, { maxMinutes, regularMinutesBefore }: IAttendanceWeek): number {
	const above = regularMinutesBefore + regularMinutes - maxMinutes;
	return Math.min(regularMinutes, Math.max(0, above));
}
