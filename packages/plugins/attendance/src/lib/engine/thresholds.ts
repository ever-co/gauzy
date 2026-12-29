import { AttendanceDayReasonEnum, AttendanceHalfStatusEnum, DayHalfEnum } from '@gauzy/contracts';
import { IMinuteSpan, minutesAround } from './intervals';

/** The worked minutes that make a full day and half a day; 0 asks for no minimum. */
export interface IDayThresholds {
	fullDayMinutes: number;
	halfDayMinutes: number;
}

type OptionalThresholds = { [Name in keyof IDayThresholds]?: number | null };

/**
 * The thresholds of a day: those of the shift, else those of the organization, else its standard hours with half of
 * the full day for the half day.
 *
 * No day asks for more than its own time, so a shift that is shorter than the standard day, or an hour shorter because
 * the clocks changed that night, can still be a full day. Where nobody set a threshold, coming and leaving within the
 * grace is a full day as well. Half a day never asks for more than the full day, unless that one asks for no minimum.
 *
 * @param dayMinutes The paid time of the day.
 * @param graceMinutes The grace at its start and its end together.
 */
export function thresholdsOf(
	shift: OptionalThresholds,
	organization: OptionalThresholds,
	standardDayMinutes: number,
	dayMinutes: number,
	graceMinutes: number
): IDayThresholds {
	const setFull = shift.fullDayMinutes ?? organization.fullDayMinutes;
	const setHalf = shift.halfDayMinutes ?? organization.halfDayMinutes;
	const fullDayMinutes =
		setFull == null
			? Math.min(standardDayMinutes, Math.max(0, dayMinutes - graceMinutes))
			: Math.min(setFull, dayMinutes);
	const mostOfHalfDay = fullDayMinutes > 0 ? fullDayMinutes : dayMinutes;
	return {
		fullDayMinutes: Math.ceil(fullDayMinutes),
		halfDayMinutes: Math.ceil(setHalf == null ? fullDayMinutes / 2 : Math.min(setHalf, mostOfHalfDay))
	};
}

/** The thresholds of a day of which one half is a holiday. */
export function halveThresholds({ fullDayMinutes, halfDayMinutes }: IDayThresholds): IDayThresholds {
	return { fullDayMinutes: Math.ceil(fullDayMinutes / 2), halfDayMinutes: Math.ceil(halfDayMinutes / 2) };
}

/** How much of a day the worked time makes, and the threshold that decided it. */
export interface IDayMeasure {
	halves: 0 | 1 | 2;
	code: AttendanceDayReasonEnum.FULL_DAY | AttendanceDayReasonEnum.HALF_DAY | AttendanceDayReasonEnum.BELOW_HALF_DAY;
	limitMinutes: number;
}

/** Holds the worked time against the thresholds. Whoever worked nothing is absent, whatever they say. */
export function measureDay(workedMinutes: number, { fullDayMinutes, halfDayMinutes }: IDayThresholds): IDayMeasure {
	if (workedMinutes <= 0 || workedMinutes < halfDayMinutes) {
		return { halves: 0, code: AttendanceDayReasonEnum.BELOW_HALF_DAY, limitMinutes: halfDayMinutes };
	}
	if (workedMinutes < fullDayMinutes) {
		return { halves: 1, code: AttendanceDayReasonEnum.HALF_DAY, limitMinutes: halfDayMinutes };
	}
	return { halves: 2, code: AttendanceDayReasonEnum.FULL_DAY, limitMinutes: fullDayMinutes };
}

/** The status of both halves of a day. */
export interface IDayHalves {
	firstHalf: AttendanceHalfStatusEnum;
	secondHalf: AttendanceHalfStatusEnum;
}

/** Both halves in one status. */
export function bothHalves(status: AttendanceHalfStatusEnum): IDayHalves {
	return { firstHalf: status, secondHalf: status };
}

/** A day with one half in a status, and the other one in another. */
export function oneHalf(
	half: DayHalfEnum,
	status: AttendanceHalfStatusEnum,
	other: AttendanceHalfStatusEnum
): IDayHalves {
	return half === DayHalfEnum.FIRST
		? { firstHalf: status, secondHalf: other }
		: { firstHalf: other, secondHalf: status };
}

/** The half of the day with more work in it; the first one when they are even. */
export function busierHalf(worked: readonly IMinuteSpan[], middle: number): DayHalfEnum {
	const { before, after } = minutesAround(worked, middle);
	return after > before ? DayHalfEnum.SECOND : DayHalfEnum.FIRST;
}

/** The halves of a working day. */
export function halvesOfWorkingDay(measure: IDayMeasure, worked: readonly IMinuteSpan[], middle: number): IDayHalves {
	const { PRESENT, ABSENT } = AttendanceHalfStatusEnum;
	if (measure.halves === 1) {
		return oneHalf(busierHalf(worked, middle), PRESENT, ABSENT);
	}
	return bothHalves(measure.halves === 2 ? PRESENT : ABSENT);
}
