import {
	CalendarTargetEnum,
	DayPortionEnum,
	HolidayKindEnum,
	ID,
	IHolidayCalendarAssignment,
	ITimeOffCalendarSubject,
	IWorkingCalendarDay,
	WorkingDayKindEnum
} from '@gauzy/contracts';
import { CalendarDay, DEFAULT_WEEKEND_DAYS, holidayDaysWithin, ITimeOffHolidayDates } from '@gauzy/core';
import { eachDay, weekdayOf } from './calendar-days';

/** A holiday of a calendar: the dates of the official holiday, and what it is in this calendar. */
export interface ICalendarHoliday extends ITimeOffHolidayDates {
	kind: HolidayKindEnum;
	/** The half that is off; the whole day when there is none. */
	halfDayPortion?: DayPortionEnum | null;
}

/** A holiday calendar as the counting reads it. */
export interface ICountingCalendar {
	id: ID;
	/** `0` for Sunday to `6` for Saturday. */
	weeklyRestDays: ReadonlyArray<number>;
	holidays: ReadonlyArray<ICalendarHoliday>;
	/** The calendar of the organization where no assignment names one. */
	isDefault?: boolean;
}

/** From when on a target follows a calendar. */
export type ICalendarAssignmentDates = Pick<
	IHolidayCalendarAssignment,
	'calendarId' | 'targetType' | 'targetId' | 'effectiveFrom'
>;

/** Whose days are counted. */
export interface ICountingSubject extends ITimeOffCalendarSubject {
	organizationId: ID;
}

/** What the days of an organization are read from. */
export interface ICalendarSources {
	calendars: ReadonlyArray<ICountingCalendar>;
	assignments: ReadonlyArray<ICalendarAssignmentDates>;
	/**
	 * Every official holiday of the organization. Where no calendar applies they count together with the usual
	 * weekend, which is how the core module counts a request.
	 */
	officialHolidays: ReadonlyArray<ITimeOffHolidayDates>;
}

/** A calendar that applies on some of the days; the one without an id is the rule of the core module. */
interface IApplicableCalendar {
	id: ID | null;
	restDays: ReadonlySet<number>;
	holidays: ReadonlyArray<ICalendarHoliday>;
}

/** Whom an assignment may name, the most specific first. */
const TARGETS_BY_PRECEDENCE: ReadonlyArray<CalendarTargetEnum> = [
	CalendarTargetEnum.EMPLOYEE,
	CalendarTargetEnum.BRANCH,
	CalendarTargetEnum.ORGANIZATION
];

function targetIdOf(subject: ICountingSubject, target: CalendarTargetEnum): ID | undefined {
	switch (target) {
		case CalendarTargetEnum.EMPLOYEE:
			return subject.employeeId;
		case CalendarTargetEnum.BRANCH:
			return subject.branchId;
		default:
			return subject.organizationId;
	}
}

/** The stored day of an assignment, whichever way the driver hands a `date` column back. */
function startOf(assignment: ICalendarAssignmentDates): CalendarDay {
	return String(assignment.effectiveFrom).slice(0, 10);
}

/** Says for each day which calendar applies to one employee, branch or organization. */
class CalendarResolver {
	private readonly calendars: ReadonlyMap<ID, IApplicableCalendar>;
	/** Per target, most specific first: its assignments, the latest first. */
	private readonly assignments: ReadonlyArray<ReadonlyArray<ICalendarAssignmentDates>>;
	private readonly unassigned: IApplicableCalendar;

	constructor(subject: ICountingSubject, sources: ICalendarSources) {
		this.calendars = new Map(
			sources.calendars.map(({ id, weeklyRestDays, holidays }) => [
				id,
				{ id, holidays, restDays: new Set(weeklyRestDays) }
			])
		);
		this.assignments = TARGETS_BY_PRECEDENCE.map((target) => {
			const targetId = targetIdOf(subject, target);
			return sources.assignments
				.filter((assignment) => assignment.targetType === target && assignment.targetId === targetId)
				.filter((assignment) => this.calendars.has(assignment.calendarId))
				.sort((left, right) => startOf(right).localeCompare(startOf(left)));
		});
		const standard = sources.calendars.find((calendar) => calendar.isDefault);
		this.unassigned = (standard && this.calendars.get(standard.id)) ?? {
			id: null,
			restDays: new Set(DEFAULT_WEEKEND_DAYS),
			holidays: sources.officialHolidays.map((holiday) => ({
				date: holiday.date,
				endDate: holiday.endDate,
				isRecurring: holiday.isRecurring,
				kind: HolidayKindEnum.PUBLIC
			}))
		};
	}

	/** The calendar in force on a day: that of the most specific target with an assignment by then. */
	on(day: CalendarDay): IApplicableCalendar {
		for (const assignments of this.assignments) {
			const inForce = assignments.find((assignment) => startOf(assignment) <= day);
			if (inForce) {
				return this.calendars.get(inForce.calendarId);
			}
		}
		return this.unassigned;
	}
}

/**
 * The holidays of a calendar between two days, each day with the half that is off, or `FULL`. Optional holidays are
 * left out: they are worked unless an employee takes one. Two holidays on the two halves of a day take the whole day.
 */
function holidayPortions(
	holidays: ReadonlyArray<ICalendarHoliday>,
	first: CalendarDay,
	last: CalendarDay
): Map<CalendarDay, DayPortionEnum> {
	const portions = new Map<CalendarDay, DayPortionEnum>();
	const observed = holidays.filter((holiday) => holiday.kind !== HolidayKindEnum.OPTIONAL);
	for (const portion of [DayPortionEnum.FULL, DayPortionEnum.FIRST_HALF, DayPortionEnum.SECOND_HALF]) {
		const ofPortion = observed.filter((holiday) => (holiday.halfDayPortion ?? DayPortionEnum.FULL) === portion);
		for (const day of holidayDaysWithin(ofPortion, first, last)) {
			portions.set(day, portions.has(day) ? DayPortionEnum.FULL : portion);
		}
	}
	return portions;
}

/** What a day is on a calendar. A rest day stays one when a holiday falls on it. */
function workingCalendarDay(
	date: CalendarDay,
	calendar: IApplicableCalendar,
	holiday: DayPortionEnum | undefined
): IWorkingCalendarDay {
	const calendarId = calendar.id;
	if (calendar.restDays.has(weekdayOf(date))) {
		return { date, kind: WorkingDayKindEnum.REST_DAY, holidayPortion: null, workingDay: 0, calendarId };
	}
	if (holiday === undefined) {
		return { date, kind: WorkingDayKindEnum.WORKING_DAY, holidayPortion: null, workingDay: 1, calendarId };
	}
	if (holiday === DayPortionEnum.FULL) {
		return { date, kind: WorkingDayKindEnum.HOLIDAY, holidayPortion: null, workingDay: 0, calendarId };
	}
	return { date, kind: WorkingDayKindEnum.HALF_HOLIDAY, holidayPortion: holiday, workingDay: 0.5, calendarId };
}

/**
 * What each day from `first` to `last`, both included, is for an employee, a branch or an organization.
 *
 * The calendar is looked up for every day on its own, so a calendar that changes inside the range counts from the day
 * it takes effect: the assignment of the employee, else of the branch, else of the organization, else the default
 * calendar, else the rule of the core module. An assignment to a calendar that is gone is passed over.
 *
 * @param first The first day.
 * @param last The last day.
 * @param subject Whose days they are.
 * @param sources The calendars of the organization, their assignments and its official holidays.
 * @returns One entry per day, earliest first.
 */
export function workingCalendarDays(
	first: CalendarDay,
	last: CalendarDay,
	subject: ICountingSubject,
	sources: ICalendarSources
): IWorkingCalendarDay[] {
	const resolver = new CalendarResolver(subject, sources);
	const holidays = new Map<IApplicableCalendar, Map<CalendarDay, DayPortionEnum>>();
	return eachDay(first, last).map((day) => {
		const calendar = resolver.on(day);
		if (!holidays.has(calendar)) {
			holidays.set(calendar, holidayPortions(calendar.holidays, first, last));
		}
		return workingCalendarDay(day, calendar, holidays.get(calendar).get(day));
	});
}
