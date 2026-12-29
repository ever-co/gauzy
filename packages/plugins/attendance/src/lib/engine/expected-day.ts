import { AttendanceDayKindEnum, DayHalfEnum, IShiftRules, ShiftPairingEnum, ShiftSummingEnum } from '@gauzy/contracts';
import { IAttendanceDayDefaults, IAttendanceDayInput } from './engine.types';
import { IMinuteSpan, minuteOf } from './intervals';
import { instantAt, periodOn } from './local-time';
import { IDayThresholds, halveThresholds, thresholdsOf } from './thresholds';

const NOON = '12:00';

/** What a day asks for. */
export interface IExpectedDay {
	rules: IShiftRules;
	/** When the employee is expected, or null on a day off and on a day that asks for no particular time. */
	window: IMinuteSpan | null;
	/** The minute between the two halves of the day. */
	middle: number;
	/** The paid time the day asks for: none on a day off. */
	expectedMinutes: number;
	/** The paid time of such a day when it is no holiday. */
	fullMinutes: number;
	thresholds: IDayThresholds;
}

/** Whether nobody is expected to work on such a day. */
export function isDayOff(dayKind: AttendanceDayKindEnum): boolean {
	return dayKind === AttendanceDayKindEnum.HOLIDAY || dayKind === AttendanceDayKindEnum.REST_DAY;
}

/**
 * How a day without a shift is read: marks by their direction, each pair on its own, and time above the expected day
 * as overtime of the organization's default type.
 */
function rulesOfDefaults({ defaultBreakMinutes }: IAttendanceDayDefaults): IShiftRules {
	return {
		unpaidBreakMinutes: defaultBreakMinutes,
		lateGraceMinutes: 0,
		earlyGraceMinutes: 0,
		pairing: ShiftPairingEnum.BY_DIRECTION,
		summing: ShiftSummingEnum.PAIRS,
		overtimeAllowed: true,
		holidayProcessing: true
	};
}

/** The start and the end of the shift, or of the organization's expected day when it names both. */
function spanOf({ shift, defaults, date, timeZone }: IAttendanceDayInput): IMinuteSpan | null {
	if (shift) {
		return { from: minuteOf(shift.startsAt), to: minuteOf(shift.endsAt) };
	}
	if (!defaults.defaultStart || !defaults.defaultEnd) {
		return null;
	}
	const { startsAt, endsAt } = periodOn(date, defaults.defaultStart, defaults.defaultEnd, timeZone);
	return { from: minuteOf(startsAt), to: minuteOf(endsAt) };
}

/** What the shift, or the organization's defaults, ask of the employee on the day. */
export function expectedDayOf(input: IAttendanceDayInput): IExpectedDay {
	const { shift, defaults, date, timeZone, dayKind = AttendanceDayKindEnum.WORKING } = input;
	const rules = shift ?? rulesOfDefaults(defaults);
	const span = spanOf(input);
	const paidMinutes = span
		? Math.max(0, span.to - span.from - rules.unpaidBreakMinutes)
		: defaults.standardDayMinutes;
	const graceMinutes = rules.lateGraceMinutes + rules.earlyGraceMinutes;
	const day: IExpectedDay = {
		rules,
		window: span,
		middle: span ? Math.floor((span.from + span.to) / 2) : minuteOf(instantAt(date, NOON, timeZone)),
		expectedMinutes: paidMinutes,
		fullMinutes: paidMinutes,
		thresholds: thresholdsOf(rules, defaults, defaults.standardDayMinutes, paidMinutes, graceMinutes)
	};
	if (isDayOff(dayKind)) {
		return { ...day, window: null, expectedMinutes: 0 };
	}
	if (dayKind === AttendanceDayKindEnum.HALF_HOLIDAY) {
		return halfOf(day, input.holidayHalf ?? DayHalfEnum.SECOND);
	}
	return day;
}

/** The day with one half off: half of its time, from its start or up to its end, and half of its thresholds. */
function halfOf(day: IExpectedDay, holidayHalf: DayHalfEnum): IExpectedDay {
	const expectedMinutes = Math.floor(day.expectedMinutes / 2);
	return {
		...day,
		window: day.window && workingHalf(day.window, expectedMinutes, holidayHalf),
		expectedMinutes,
		thresholds: halveThresholds(day.thresholds)
	};
}

function workingHalf({ from, to }: IMinuteSpan, minutes: number, holidayHalf: DayHalfEnum): IMinuteSpan {
	return holidayHalf === DayHalfEnum.SECOND ? { from, to: from + minutes } : { from: to - minutes, to };
}
