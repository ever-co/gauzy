import { DayPortionEnum, IWorkingCalendarDay, TimeOffErrorCode, WorkingDayKindEnum } from '@gauzy/contracts';
import { ICalendarSpan } from '@gauzy/core';
import { TimeOffCountError } from './time-off-count.error';

/** How much of its first and its last day a request asks for. */
export interface IRequestedPortions {
	startPortion?: DayPortionEnum | null;
	endPortion?: DayPortionEnum | null;
}

/** The portion of a request for one day: where one end names the whole day, the other end decides. */
function portionOfSingleDay(start: DayPortionEnum, end: DayPortionEnum, day: string): DayPortionEnum {
	if (start === end || end === DayPortionEnum.FULL) {
		return start;
	}
	if (start === DayPortionEnum.FULL) {
		return end;
	}
	if (start === DayPortionEnum.FIRST_HALF) {
		return DayPortionEnum.FULL;
	}
	throw new TimeOffCountError(
		TimeOffErrorCode.INVALID_RANGE,
		'The time off starts in the second half of the day and ends in the first.',
		day
	);
}

/**
 * How much of a day a request asks for: the first and the last day in the portions it names, every other day whole.
 *
 * @param day The day, one of the span.
 * @param span The days of the request.
 * @param requested The portions of the first and the last day.
 * @returns The portion.
 */
export function requestedPortion(day: string, span: ICalendarSpan, requested: IRequestedPortions): DayPortionEnum {
	const start = requested.startPortion ?? DayPortionEnum.FULL;
	const end = requested.endPortion ?? DayPortionEnum.FULL;
	if (span.first === span.last) {
		return portionOfSingleDay(start, end, day);
	}
	if (day === span.first) {
		return start;
	}
	return day === span.last ? end : DayPortionEnum.FULL;
}

/** Whether the asked half of the day is off anyway. */
function isHalfOnHoliday(day: IWorkingCalendarDay, portion: DayPortionEnum): boolean {
	if (portion === DayPortionEnum.FULL) {
		return false;
	}
	return (
		day.kind === WorkingDayKindEnum.HOLIDAY ||
		(day.kind === WorkingDayKindEnum.HALF_HOLIDAY && day.holidayPortion === portion)
	);
}

/**
 * The part of a day a request takes, from 0 to 1. A half day takes half, a half holiday leaves the other half to
 * take, and rest days and holidays take nothing unless the policy counts them.
 *
 * @param day What the day is on the calendar of the employee.
 * @param portion How much of it is asked for.
 * @param countsNonWorkingDays Whether the policy counts the rest days and holidays inside a request.
 * @returns The part of the day.
 * @throws TimeOffCountError `HALF_DAY_ON_HOLIDAY` when the asked half is a holiday, whatever the policy counts.
 */
export function takenPartOfDay(
	day: IWorkingCalendarDay,
	portion: DayPortionEnum,
	countsNonWorkingDays: boolean
): number {
	if (isHalfOnHoliday(day, portion)) {
		throw new TimeOffCountError(
			TimeOffErrorCode.HALF_DAY_ON_HOLIDAY,
			`A half day cannot be taken on ${day.date}: it is a holiday.`,
			day.date
		);
	}
	const asked = portion === DayPortionEnum.FULL ? 1 : 0.5;
	return countsNonWorkingDays ? asked : Math.min(asked, day.workingDay);
}
