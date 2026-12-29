import {
	AttendanceDayKindEnum,
	DayHalfEnum,
	IAttendanceDayFigures,
	IAttendanceSettings,
	ICheckIn,
	IResolvedShift,
	IShiftRules
} from '@gauzy/contracts';

/** A check-in as the engine reads it: a stored check-in, or a start or an end from another source in the same shape. */
export type AttendanceMark = Pick<ICheckIn, 'id' | 'occurredAt' | 'direction' | 'channel'> &
	Partial<Pick<ICheckIn, 'excluded' | 'state' | 'timeLogId'>> & {
		/** The calendar event the mark starts or ends. */
		eventKey?: string | null;
	};

/** The shift of the day: its actual start and end, and how check-ins are read against it. */
export type AttendanceDayShift = Pick<IResolvedShift, 'startsAt' | 'endsAt'> & IShiftRules;

/** What an organization expects of a day no shift covers, and the thresholds of a shift that sets none. */
export interface IAttendanceDayDefaults extends Pick<
	IAttendanceSettings,
	'defaultStart' | 'defaultEnd' | 'defaultBreakMinutes' | 'fullDayMinutes' | 'halfDayMinutes'
> {
	/** The organization's standard hours per day, in minutes. */
	standardDayMinutes: number;
}

/** The week so far, for overtime above a weekly maximum. */
export interface IAttendanceWeek {
	maxMinutes: number;
	/** Minutes worked on the earlier days of the week, without what was overtime there. */
	regularMinutesBefore: number;
}

export interface IAttendanceDayInput {
	/** The attendance date: the date the shift, or the day, starts on. */
	date: string;
	/** The IANA zone of the location. */
	timeZone: string;
	/** The check-ins of the day, in any order. */
	marks: readonly AttendanceMark[];
	/** None reads the day against the defaults. */
	shift?: AttendanceDayShift | null;
	defaults: IAttendanceDayDefaults;
	/** A working day when left out. */
	dayKind?: AttendanceDayKindEnum;
	/** The half of a half holiday nobody works; the second one when left out. */
	holidayHalf?: DayHalfEnum;
	/** Every source has reported past the end of the day. An open day is counted so far and decides nothing. */
	closed: boolean;
	week?: IAttendanceWeek | null;
}

/** The overtime of a day. Every minute is in one of the first two, never in both. */
export interface IOvertimeSplit {
	/** Above the expected time of the day. */
	dailyMinutes: number;
	/** Above the weekly maximum, and not above the day. */
	weeklyMinutes: number;
	/** The part of both inside the night period, which has its own multiplier. */
	nightMinutes: number;
}

export interface IAttendanceDayResult extends IAttendanceDayFigures {
	overtime: IOvertimeSplit;
}
