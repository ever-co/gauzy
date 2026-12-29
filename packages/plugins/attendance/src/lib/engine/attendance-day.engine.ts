import {
	AttendanceDayKindEnum,
	AttendanceDayReasonEnum,
	AttendanceHalfStatusEnum,
	AttendanceSourceEnum,
	CheckInChannelEnum,
	CheckInDirectionEnum,
	CheckInStateEnum,
	DayHalfEnum,
	IAttendanceDayReason,
	ShiftPairingEnum
} from '@gauzy/contracts';
import { AttendanceMark, IAttendanceDayInput, IAttendanceDayResult, IOvertimeSplit } from './engine.types';
import { IExpectedDay, expectedDayOf, isDayOff } from './expected-day';
import { IMinuteSpan, minuteOf, minutesIn } from './intervals';
import { earlyMinutes, lateMinutes } from './lateness';
import { nightSpans } from './night';
import { NO_OVERTIME, splitOvertime } from './overtime-split';
import { IPairedMarks, IResolvedMark, inReadingOrder, pairMarks } from './pairing';
import { recordedBreakMinutes, uncountedMinutes, unpaidBreakLeft, workedSpans } from './summing';
import { IDayHalves, bothHalves, halvesOfWorkingDay, measureDay, oneHalf } from './thresholds';

/** The marks of a day by where they came from, each source paired on its own. */
interface IDaySources {
	checkIns: IPairedMarks;
	trackedTime: IPairedMarks;
	calendar: IPairedMarks;
}

/** The working time of a day, before it is held against what the day asks for. */
interface IWorkedTime {
	spans: IMinuteSpan[];
	workedMinutes: number;
	breakMinutes: number;
	/** The part of the break nobody recorded, taken off because the shift says so. */
	unpaidMinutes: number;
}

/** What a day came to: the status of its halves, whether it is work on a day off, and why. */
interface IDayVerdict extends IDayHalves {
	holidayWork: boolean;
	reason: IAttendanceDayReason | null;
}

/**
 * Builds an attendance day from its check-ins and the shift, or the organization's expected day, it is held against.
 *
 * The engine is arithmetic alone: it reads no database and no clock, changes nothing it is given, and answers the
 * same day for the same input. It never guesses: a check-in without its counterpart counts as nothing and is named
 * among the reasons, for a person to complete.
 */
export function buildAttendanceDay(input: IAttendanceDayInput): IAttendanceDayResult {
	const { dayKind = AttendanceDayKindEnum.WORKING, closed, timeZone, week } = input;
	const expected = expectedDayOf(input);
	const sources = pairSources(input.marks.filter(isCounted).sort(inReadingOrder), expected.rules.pairing);
	const time = workedTimeOf(sources, expected);
	const night = nightSpans(time.spans, expected.rules, timeZone);
	const marks = Object.values(sources).flatMap((source: IPairedMarks) => source.marks);
	const firstIn = arrivalOf(marks);
	const lastOut = departureOf(marks);

	const verdict = decide(input, dayKind, expected, time, marks.length > 0);
	const late = expected.window
		? lateMinutes(minuteOrNull(firstIn), expected.window.from, expected.rules.lateGraceMinutes)
		: 0;
	const early =
		closed && expected.window
			? earlyMinutes(minuteOrNull(lastOut), expected.window.to, expected.rules.earlyGraceMinutes)
			: 0;
	const isDecided = closed && verdict.reason?.code !== AttendanceDayReasonEnum.HOLIDAY_WORK_SKIPPED;
	const aboveDay = isDecided
		? splitOvertime(time.workedMinutes, expected.expectedMinutes, time.spans, night, week)
		: NO_OVERTIME;
	const overtime = expected.rules.overtimeAllowed ? aboveDay : NO_OVERTIME;

	const reasons = [
		verdict.reason,
		...(closed ? unpairedReasons(sources) : []),
		reasonOf(AttendanceDayReasonEnum.UNPAID_BREAK, time.unpaidMinutes, expected.rules.unpaidBreakMinutes),
		reasonOf(AttendanceDayReasonEnum.LATE_ARRIVAL, late, expected.rules.lateGraceMinutes),
		reasonOf(AttendanceDayReasonEnum.EARLY_DEPARTURE, early, expected.rules.earlyGraceMinutes),
		...overtimeReasons(aboveDay, expected, week?.maxMinutes)
	];

	return {
		dayKind,
		firstHalf: verdict.firstHalf,
		secondHalf: verdict.secondHalf,
		firstIn,
		lastOut,
		workedMinutes: time.workedMinutes,
		breakMinutes: time.breakMinutes,
		expectedMinutes: expected.expectedMinutes,
		lateMinutes: late,
		earlyMinutes: early,
		overtimeMinutes: overtime.dailyMinutes + overtime.weeklyMinutes,
		// Where the unrecorded break lay is not known, so it is not taken off the night while enough is left of the day.
		nightMinutes: Math.min(minutesIn(night), time.workedMinutes),
		holidayWork: verdict.holidayWork,
		sources: sourcesOf(marks),
		reasons: reasons.filter((reason) => reason !== null),
		// A copy: whoever changes this day must not change the next one.
		overtime: { ...overtime }
	};
}

// ------------------------------------------------------------------ marks

function isCounted({ excluded, state }: AttendanceMark): boolean {
	return !excluded && state !== CheckInStateEnum.VOID;
}

/**
 * Pairs each source on its own. The starts and ends of tracked time and of the calendar say what they are, and belong
 * together by their time log or event, so logs that overlap stay whole; check-ins are paired as the shift says.
 */
function pairSources(marks: readonly AttendanceMark[], pairing: ShiftPairingEnum): IDaySources {
	const { TIMER, CALENDAR } = CheckInChannelEnum;
	const of = (channel: CheckInChannelEnum) => marks.filter((mark) => mark.channel === channel);
	return {
		checkIns: pairMarks(
			marks.filter(({ channel }) => channel !== TIMER && channel !== CALENDAR),
			pairing
		),
		trackedTime: pairRecords(of(TIMER)),
		calendar: pairRecords(of(CALENDAR))
	};
}

function pairRecords(marks: readonly AttendanceMark[]): IPairedMarks {
	const records = new Map<string, AttendanceMark[]>();
	for (const mark of marks) {
		const key = mark.timeLogId ?? mark.eventKey ?? '';
		records.set(key, [...(records.get(key) ?? []), mark]);
	}
	const paired = [...records.values()].map((record) => pairMarks(record, ShiftPairingEnum.BY_DIRECTION));
	return {
		marks: paired.flatMap((record) => record.marks),
		pairs: paired.flatMap((record) => record.pairs),
		breaks: paired.flatMap((record) => record.breaks),
		unfinishedBreaks: paired.flatMap((record) => record.unfinishedBreaks),
		unpaired: paired.flatMap((record) => record.unpaired)
	};
}

function minuteOrNull(instant: Date | null): number | null {
	return instant && minuteOf(instant);
}

/** The first in, or null when the first thing known of the day is an out: nobody knows when that employee came. */
function arrivalOf(marks: readonly IResolvedMark[]): Date | null {
	return edgeOf(marks, CheckInDirectionEnum.IN, (at, edge) => at < edge);
}

/** The last out, or null when an in follows it: nobody knows when that employee left. */
function departureOf(marks: readonly IResolvedMark[]): Date | null {
	return edgeOf(marks, CheckInDirectionEnum.OUT, (at, edge) => at > edge);
}

/** The instant of the outermost in or out, when it has the direction; of two at once, the one that has it counts. */
function edgeOf(
	marks: readonly IResolvedMark[],
	wanted: CheckInDirectionEnum.IN | CheckInDirectionEnum.OUT,
	isFurther: (at: number, edge: number) => boolean
): Date | null {
	let edge: IResolvedMark | null = null;
	for (const next of marks) {
		if (next.direction !== CheckInDirectionEnum.IN && next.direction !== CheckInDirectionEnum.OUT) {
			continue;
		}
		const at = next.mark.occurredAt.getTime();
		const edgeAt = edge?.mark.occurredAt.getTime();
		if (edgeAt === undefined || isFurther(at, edgeAt) || (at === edgeAt && next.direction === wanted)) {
			edge = next;
		}
	}
	return edge?.direction === wanted ? edge.mark.occurredAt : null;
}

function sourceOf({ mark }: IResolvedMark): AttendanceSourceEnum {
	switch (mark.channel) {
		case CheckInChannelEnum.TIMER:
			return AttendanceSourceEnum.TRACKED_TIME;
		case CheckInChannelEnum.CALENDAR:
			return AttendanceSourceEnum.CALENDAR;
		case CheckInChannelEnum.CORRECTION:
			return AttendanceSourceEnum.REQUEST;
		default:
			return AttendanceSourceEnum.CHECK_IN;
	}
}

/** The sources the day was built from, in the order the settings list them. */
function sourcesOf(marks: readonly IResolvedMark[]): AttendanceSourceEnum[] {
	const used = new Set(marks.map(sourceOf));
	return Object.values(AttendanceSourceEnum).filter((source) => used.has(source));
}

// ------------------------------------------------------------------ time

function workedTimeOf(
	{ checkIns, trackedTime, calendar }: IDaySources,
	{ rules, fullMinutes }: IExpectedDay
): IWorkedTime {
	const sources = [checkIns, trackedTime, calendar];
	const spans = workedSpans(checkIns, rules.summing, [trackedTime, calendar]);
	const presentMinutes = minutesIn(spans);
	const uncounted = uncountedMinutes(spans, sources);
	const unpaidMinutes = unpaidBreakLeft(rules.unpaidBreakMinutes, uncounted, presentMinutes, fullMinutes);
	return {
		spans,
		workedMinutes: presentMinutes - unpaidMinutes,
		breakMinutes: recordedBreakMinutes(spans, sources) + unpaidMinutes,
		unpaidMinutes
	};
}

// ------------------------------------------------------------------ verdict

function decide(
	{ closed, holidayHalf = DayHalfEnum.SECOND }: IAttendanceDayInput,
	dayKind: AttendanceDayKindEnum,
	{ rules, thresholds, middle }: IExpectedDay,
	{ spans, workedMinutes }: IWorkedTime,
	hasSignal: boolean
): IDayVerdict {
	const { PRESENT, ABSENT, HOLIDAY, PENDING } = AttendanceHalfStatusEnum;
	if (!closed) {
		return {
			...bothHalves(PENDING),
			holidayWork: false,
			reason: { code: AttendanceDayReasonEnum.NOT_CLOSED }
		};
	}
	if (isDayOff(dayKind)) {
		return decideDayOff(dayKind, workedMinutes, rules.holidayProcessing);
	}
	const measure = measureDay(workedMinutes, thresholds);
	const { code, limitMinutes } = measure;
	const reason = hasSignal
		? { code, minutes: workedMinutes, limitMinutes }
		: { code: AttendanceDayReasonEnum.NO_SIGNAL };
	const halves =
		dayKind === AttendanceDayKindEnum.HALF_HOLIDAY
			? oneHalf(holidayHalf, HOLIDAY, measure.halves > 0 ? PRESENT : ABSENT)
			: halvesOfWorkingDay(measure, spans, middle);
	return { ...halves, holidayWork: false, reason };
}

/** A holiday or a rest day: free without work, and present with work unless the shift leaves such work to a person. */
function decideDayOff(dayKind: AttendanceDayKindEnum, workedMinutes: number, isProcessed: boolean): IDayVerdict {
	const { PRESENT, PENDING, HOLIDAY, REST_DAY } = AttendanceHalfStatusEnum;
	if (workedMinutes <= 0) {
		const free = dayKind === AttendanceDayKindEnum.HOLIDAY ? HOLIDAY : REST_DAY;
		return { ...bothHalves(free), holidayWork: false, reason: null };
	}
	const code = isProcessed ? AttendanceDayReasonEnum.HOLIDAY_WORK : AttendanceDayReasonEnum.HOLIDAY_WORK_SKIPPED;
	return {
		...bothHalves(isProcessed ? PRESENT : PENDING),
		holidayWork: isProcessed,
		reason: { code, minutes: workedMinutes }
	};
}

// ------------------------------------------------------------------ reasons

function reasonOf(
	code: AttendanceDayReasonEnum,
	minutes: number,
	limitMinutes: number | undefined
): IAttendanceDayReason | null {
	return minutes > 0 ? { code, minutes, limitMinutes } : null;
}

function overtimeReasons(
	{ dailyMinutes, weeklyMinutes }: IOvertimeSplit,
	{ rules, expectedMinutes }: IExpectedDay,
	weeklyMaximum: number | undefined
): Array<IAttendanceDayReason | null> {
	const { OVERTIME, OVERTIME_NOT_ALLOWED } = AttendanceDayReasonEnum;
	const code = rules.overtimeAllowed ? OVERTIME : OVERTIME_NOT_ALLOWED;
	return [reasonOf(code, dailyMinutes, expectedMinutes), reasonOf(code, weeklyMinutes, weeklyMaximum)];
}

/** The marks without their counterpart, in the order they were made. */
function unpairedReasons(sources: IDaySources): IAttendanceDayReason[] {
	const unpaired = Object.values(sources).flatMap((source: IPairedMarks) => source.unpaired);
	unpaired.sort((left, right) => left.mark.occurredAt.getTime() - right.mark.occurredAt.getTime());
	return unpaired.map(({ mark, direction }) => ({
		code: missingFrom(direction),
		at: mark.occurredAt,
		checkInId: mark.id
	}));
}

function missingFrom(direction: CheckInDirectionEnum): AttendanceDayReasonEnum {
	switch (direction) {
		case CheckInDirectionEnum.IN:
			return AttendanceDayReasonEnum.MISSING_CHECK_OUT;
		case CheckInDirectionEnum.OUT:
			return AttendanceDayReasonEnum.MISSING_CHECK_IN;
		default:
			return AttendanceDayReasonEnum.UNPAIRED_BREAK;
	}
}
