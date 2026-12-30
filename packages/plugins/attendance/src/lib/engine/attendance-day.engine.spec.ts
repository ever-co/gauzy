/** Whole days as people work them, from their check-ins to the record. Every expected figure is worked out by hand. */
import {
	AttendanceDayKindEnum,
	AttendanceDayReasonEnum,
	AttendanceHalfStatusEnum,
	AttendanceSourceEnum,
	CheckInChannelEnum,
	CheckInDirectionEnum,
	CheckInStateEnum,
	DayHalfEnum,
	ShiftPairingEnum,
	ShiftSummingEnum
} from '@gauzy/contracts';
import { buildAttendanceDay } from './attendance-day.engine';
import { AttendanceDayShift, AttendanceMark, IAttendanceDayDefaults, IAttendanceDayInput } from './engine.types';
import { instantAt, periodOn } from './local-time';

const BERLIN = 'Europe/Berlin';
/** A Monday in winter. */
const MONDAY = '2027-02-01';

const { IN, OUT, BREAK_START, BREAK_END, UNSPECIFIED } = CheckInDirectionEnum;
const { WEB, TIMER, CALENDAR, CORRECTION } = CheckInChannelEnum;
const { PRESENT, ABSENT, HOLIDAY, REST_DAY, PENDING } = AttendanceHalfStatusEnum;
const Reason = AttendanceDayReasonEnum;

/** An organization with eight standard hours that has set nothing else. */
const DEFAULTS: IAttendanceDayDefaults = {
	defaultStart: null,
	defaultEnd: null,
	defaultBreakMinutes: 0,
	fullDayMinutes: null,
	halfDayMinutes: null,
	standardDayMinutes: 480
};

/** The instant a clock in Berlin shows a time: `07:14` on the Monday, or a date and a time. */
function at(time: string): Date {
	const [date, clock] = time.includes(' ') ? time.split(' ') : [MONDAY, time];
	const [hours, minutes, seconds = '00'] = clock.split(':');
	return new Date(instantAt(date, `${hours}:${minutes}`, BERLIN).getTime() + Number(seconds) * 1000);
}

function mark(direction: CheckInDirectionEnum, time: string, more: Partial<AttendanceMark> = {}): AttendanceMark {
	return { id: `${direction} ${time}`, direction, channel: WEB, occurredAt: at(time), ...more };
}

/** The start and the stop of one time log. */
function timeLog(from: string, to: string, timeLogId = `${from}-${to}`): AttendanceMark[] {
	return [mark(IN, from, { channel: TIMER, timeLogId }), mark(OUT, to, { channel: TIMER, timeLogId })];
}

function shift(start: string, end: string, rules: Partial<AttendanceDayShift> = {}, date = MONDAY): AttendanceDayShift {
	return {
		...periodOn(date, start, end, BERLIN),
		unpaidBreakMinutes: 0,
		lateGraceMinutes: 0,
		earlyGraceMinutes: 0,
		pairing: ShiftPairingEnum.BY_DIRECTION,
		summing: ShiftSummingEnum.PAIRS,
		overtimeAllowed: false,
		holidayProcessing: true,
		...rules
	};
}

function build(marks: AttendanceMark[], more: Partial<IAttendanceDayInput> = {}) {
	return buildAttendanceDay({ date: MONDAY, timeZone: BERLIN, marks, defaults: DEFAULTS, closed: true, ...more });
}

const codesOf = ({ reasons }: ReturnType<typeof buildAttendanceDay>) => reasons.map(({ code }) => code);

describe('buildAttendanceDay: a day against its shift', () => {
	const EARLY = shift('07:00', '15:00', { lateGraceMinutes: 10, earlyGraceMinutes: 10 });

	it('counts the minutes of a late arrival from the start of the shift, and the day as present', () => {
		expect(build([mark(IN, '07:14'), mark(OUT, '15:05')], { shift: EARLY })).toEqual({
			dayKind: AttendanceDayKindEnum.WORKING,
			firstHalf: PRESENT,
			secondHalf: PRESENT,
			firstIn: at('07:14'),
			lastOut: at('15:05'),
			workedMinutes: 471,
			breakMinutes: 0,
			expectedMinutes: 480,
			lateMinutes: 14,
			earlyMinutes: 0,
			overtimeMinutes: 0,
			nightMinutes: 0,
			holidayWork: false,
			sources: [AttendanceSourceEnum.CHECK_IN],
			reasons: [
				{ code: Reason.FULL_DAY, minutes: 471, limitMinutes: 460 },
				{ code: Reason.LATE_ARRIVAL, minutes: 14, limitMinutes: 10 }
			],
			overtime: { dailyMinutes: 0, weeklyMinutes: 0, nightMinutes: 0 }
		});
	});

	it.each([
		['on time', '07:00', '15:00', 0, 0],
		['at the end of both graces', '07:10', '14:50', 0, 0],
		['seconds past the grace, which the clock does not show', '07:10:59', '14:50:01', 0, 0],
		['a minute past the grace', '07:11', '14:49', 11, 11],
		['early in and late out', '06:40', '15:30', 0, 0]
	])('reads the grace %s', (_name, arrival, departure, lateMinutes, earlyMinutes) => {
		const day = build([mark(IN, arrival), mark(OUT, departure)], { shift: EARLY });

		expect(day).toMatchObject({ lateMinutes, earlyMinutes, firstHalf: PRESENT });
	});

	it('marks the half somebody worked, and the other one absent', () => {
		const morning = build([mark(IN, '07:00'), mark(OUT, '11:00')], { shift: EARLY });
		const afternoon = build([mark(IN, '11:00'), mark(OUT, '15:00')], { shift: EARLY });

		expect(morning).toMatchObject({ firstHalf: PRESENT, secondHalf: ABSENT, earlyMinutes: 240 });
		expect(afternoon).toMatchObject({ firstHalf: ABSENT, secondHalf: PRESENT, lateMinutes: 240 });
		expect(morning.reasons[0]).toEqual({ code: Reason.HALF_DAY, minutes: 240, limitMinutes: 230 });
	});

	it('is absent below the half-day threshold, with the figures that say so', () => {
		const day = build([mark(IN, '07:00'), mark(OUT, '08:30')], { shift: EARLY });

		expect(day).toMatchObject({ firstHalf: ABSENT, secondHalf: ABSENT, workedMinutes: 90 });
		expect(day.reasons[0]).toEqual({ code: Reason.BELOW_HALF_DAY, minutes: 90, limitMinutes: 230 });
	});

	it('is absent on a closed working day without any signal, and says that nothing was heard', () => {
		const day = build([], { shift: EARLY });

		expect(day).toMatchObject({
			firstHalf: ABSENT,
			secondHalf: ABSENT,
			firstIn: null,
			lastOut: null,
			workedMinutes: 0,
			expectedMinutes: 480,
			lateMinutes: 0,
			earlyMinutes: 0,
			sources: [],
			reasons: [{ code: Reason.NO_SIGNAL }]
		});
	});
});

describe('buildAttendanceDay: a night shift over midnight', () => {
	const NIGHT_RULES = {
		unpaidBreakMinutes: 30,
		lateGraceMinutes: 10,
		earlyGraceMinutes: 10,
		overtimeAllowed: true,
		nightStart: '22:00',
		nightEnd: '06:00'
	};

	it('keeps the whole night on the date it starts, with its night minutes and the overtime at its end', () => {
		const night = shift('22:00', '06:00', NIGHT_RULES);
		const day = build([mark(IN, '21:55'), mark(OUT, '2027-02-02 06:04')], { shift: night });

		// 21:55 to 06:04 is 489 minutes, less the 30 of the unpaid break; the shift asks for 450.
		expect(day).toMatchObject({
			firstHalf: PRESENT,
			secondHalf: PRESENT,
			workedMinutes: 459,
			breakMinutes: 30,
			expectedMinutes: 450,
			lateMinutes: 0,
			earlyMinutes: 0,
			nightMinutes: 459,
			overtimeMinutes: 9,
			// Of the last nine minutes, 05:55 to 06:00 are night.
			overtime: { dailyMinutes: 9, weeklyMinutes: 0, nightMinutes: 5 }
		});
	});

	it('counts only the night period of a shift that begins in the evening', () => {
		const late = shift('16:00', '00:30', { nightStart: '22:00', nightEnd: '06:00' });
		const day = build([mark(IN, '16:00'), mark(OUT, '2027-02-02 00:30')], { shift: late });

		expect(day).toMatchObject({ workedMinutes: 510, nightMinutes: 150 });
	});

	it.each([
		// 02:00 becomes 03:00: the night has seven hours.
		['an hour shorter when daylight saving begins', '2027-03-27', '2027-03-28', 390],
		// 03:00 becomes 02:00: the night has nine hours.
		['an hour longer when daylight saving ends', '2027-10-30', '2027-10-31', 510]
	])('is %s, and still a full day without overtime', (_name, date, nextDate, minutes) => {
		const night = shift('22:00', '06:00', NIGHT_RULES, date);
		const day = build([mark(IN, `${date} 22:00`), mark(OUT, `${nextDate} 06:00`)], { shift: night, date });

		expect(day).toMatchObject({
			firstHalf: PRESENT,
			secondHalf: PRESENT,
			workedMinutes: minutes,
			expectedMinutes: minutes,
			nightMinutes: minutes,
			overtimeMinutes: 0
		});
		expect(codesOf(day)).toEqual([Reason.FULL_DAY, Reason.UNPAID_BREAK]);
	});

	it("reads the organization's expected day on the clock of the zone, on the date the clocks change too", () => {
		const defaults = { ...DEFAULTS, defaultStart: '22:00', defaultEnd: '06:00' };
		const marks = [mark(IN, '2027-03-27 22:15'), mark(OUT, '2027-03-28 06:00')];

		expect(build(marks, { defaults, date: '2027-03-27' })).toMatchObject({
			expectedMinutes: 420,
			workedMinutes: 405,
			lateMinutes: 15
		});
	});
});

describe('buildAttendanceDay: missing check-ins', () => {
	const DAY = shift('08:00', '16:00');

	it('counts a check-in without a check-out as nothing, and names it', () => {
		const day = build([mark(IN, '08:00')], { shift: DAY });

		expect(day).toMatchObject({
			firstHalf: ABSENT,
			secondHalf: ABSENT,
			workedMinutes: 0,
			firstIn: at('08:00'),
			lastOut: null,
			earlyMinutes: 0
		});
		expect(day.reasons).toEqual([
			{ code: Reason.BELOW_HALF_DAY, minutes: 0, limitMinutes: 240 },
			{ code: Reason.MISSING_CHECK_OUT, at: at('08:00'), checkInId: 'IN 08:00' }
		]);
	});

	it('counts the morning when only the afternoon has no check-out, and does not call that an early departure', () => {
		const day = build([mark(IN, '08:00'), mark(OUT, '12:00'), mark(IN, '13:00')], { shift: DAY });

		expect(day).toMatchObject({
			workedMinutes: 240,
			breakMinutes: 0,
			firstHalf: PRESENT,
			secondHalf: ABSENT,
			lastOut: null,
			earlyMinutes: 0
		});
		expect(codesOf(day)).toEqual([Reason.HALF_DAY, Reason.MISSING_CHECK_OUT]);
	});

	it('does not call an unknown arrival late', () => {
		const day = build([mark(OUT, '12:00'), mark(IN, '12:30'), mark(OUT, '16:00')], { shift: DAY });

		expect(day).toMatchObject({ firstIn: null, lateMinutes: 0, workedMinutes: 210 });
		expect(codesOf(day)).toEqual([Reason.BELOW_HALF_DAY, Reason.MISSING_CHECK_IN]);
	});

	it('takes what the timer saw where a check-out is missing, and still names the check-in', () => {
		const day = build([mark(IN, '08:00'), ...timeLog('08:05', '16:02')], {
			shift: DAY,
			defaults: { ...DEFAULTS, fullDayMinutes: 470 }
		});

		expect(day).toMatchObject({
			firstHalf: PRESENT,
			secondHalf: PRESENT,
			workedMinutes: 477,
			firstIn: at('08:00'),
			lastOut: at('16:02')
		});
		expect(codesOf(day)).toEqual([Reason.FULL_DAY, Reason.MISSING_CHECK_OUT]);
	});

	it.each([
		// Away from 11:00 to 12:00; from then on nobody knows.
		['in', mark(IN, '12:00'), 60],
		// Back at a time nobody knows; away again from 12:00 to 13:00.
		['out', mark(OUT, '12:00'), 60],
		['break end', mark(BREAK_END, '12:00'), 0]
	])('calls only the known part a break when an %s inside it has no counterpart', (_name, single, breakMinutes) => {
		const marks = [mark(IN, '08:00'), mark(OUT, '11:00'), single, mark(IN, '13:00'), mark(OUT, '16:00')];

		expect(build(marks, { shift: DAY })).toMatchObject({ workedMinutes: 360, breakMinutes });
	});

	it('does not take a check-in for the end of a break that somebody left the building from', () => {
		const marks = [
			mark(BREAK_START, '12:00'),
			mark(OUT, '13:00'),
			mark(UNSPECIFIED, '18:00'),
			mark(UNSPECIFIED, '20:00')
		];
		const day = build(marks, { shift: DAY });

		expect(day).toMatchObject({ workedMinutes: 120, breakMinutes: 0, lastOut: at('20:00') });
		expect(codesOf(day)).toEqual([Reason.BELOW_HALF_DAY, Reason.UNPAIRED_BREAK, Reason.MISSING_CHECK_IN]);
	});
});

describe('buildAttendanceDay: several pairs and breaks', () => {
	const pairs = [
		mark(IN, '08:00'),
		mark(OUT, '10:00'),
		mark(IN, '10:30'),
		mark(OUT, '12:15'),
		mark(IN, '13:00'),
		mark(OUT, '17:00')
	];

	it('sums each pair, and the time between them as breaks', () => {
		expect(build(pairs, { shift: shift('08:00', '17:00') })).toMatchObject({
			workedMinutes: 465,
			breakMinutes: 75,
			firstIn: at('08:00'),
			lastOut: at('17:00')
		});
	});

	it('sums from the first in to the last out when the shift says so, less its unpaid break', () => {
		const rules = { summing: ShiftSummingEnum.FIRST_LAST, unpaidBreakMinutes: 60 };

		expect(build(pairs, { shift: shift('08:00', '17:00', rules) })).toMatchObject({
			workedMinutes: 480,
			breakMinutes: 60
		});
	});

	describe('a missing check-out between the first in and the last out', () => {
		const marks = [mark(IN, '08:00'), mark(OUT, '11:00'), mark(IN, '12:00'), mark(IN, '13:00'), mark(OUT, '16:00')];
		const dayOf = (summing: ShiftSummingEnum, ...added: AttendanceMark[]) =>
			build([...marks, ...added], { shift: shift('08:00', '16:00', { summing }) });
		const missing = { code: Reason.MISSING_CHECK_OUT, at: at('12:00'), checkInId: 'IN 12:00' };

		it('is named and changes nothing from the first in to the last out, whenever the check-out was', () => {
			const day = dayOf(ShiftSummingEnum.FIRST_LAST);

			expect(day).toMatchObject({ workedMinutes: 480, firstIn: at('08:00'), lastOut: at('16:00') });
			expect(day.reasons).toContainEqual(missing);
			for (const checkOut of ['12:01', '12:30', '12:59']) {
				const completed = dayOf(ShiftSummingEnum.FIRST_LAST, mark(OUT, checkOut));

				expect(completed.workedMinutes).toBe(day.workedMinutes);
				expect(codesOf(completed)).not.toContain(Reason.MISSING_CHECK_OUT);
			}
		});

		it('is named and counts as nothing pair by pair', () => {
			const day = dayOf(ShiftSummingEnum.PAIRS);

			expect(day).toMatchObject({ workedMinutes: 360 });
			expect(day.reasons).toContainEqual(missing);
		});
	});

	it('ends at the last known out when the check-out after it is missing, from the first in to the last out too', () => {
		const day = build([mark(IN, '08:00'), mark(OUT, '11:00'), mark(IN, '12:00')], {
			shift: shift('08:00', '16:00', { summing: ShiftSummingEnum.FIRST_LAST })
		});

		expect(day).toMatchObject({ workedMinutes: 180, lastOut: null });
		expect(codesOf(day)).toContain(Reason.MISSING_CHECK_OUT);
	});

	it.each([
		['a longer break than the unpaid one', '12:45', 495, 45, 0],
		['a shorter one, topped up to the unpaid one', '12:20', 510, 30, 10]
	])('takes off %s', (_name, breakEnd, workedMinutes, breakMinutes, deducted) => {
		const day = build(
			[mark(IN, '08:00'), mark(BREAK_START, '12:00'), mark(BREAK_END, breakEnd), mark(OUT, '17:00')],
			{
				shift: shift('08:00', '17:00', { unpaidBreakMinutes: 30 })
			}
		);
		const unpaid = day.reasons.find(({ code }) => code === Reason.UNPAID_BREAK);

		expect(day).toMatchObject({ workedMinutes, breakMinutes });
		expect(unpaid?.minutes ?? 0).toBe(deducted);
	});

	it.each([
		['12:00', 240, 0],
		['12:20', 240, 20],
		['14:00', 300, 60]
	])('takes the unpaid break off the time beyond half the day only: until %s', (end, workedMinutes, breakMinutes) => {
		const day = build([mark(IN, '08:00'), mark(OUT, end)], {
			shift: shift('08:00', '17:00', { unpaidBreakMinutes: 60 })
		});

		expect(day).toMatchObject({ workedMinutes, breakMinutes });
	});

	it('takes the default break off a day without a shift, at whatever hour it is worked', () => {
		const defaults = { ...DEFAULTS, defaultBreakMinutes: 30 };
		const evening = [mark(IN, '14:00'), mark(OUT, '22:30')];

		expect(build(evening, { defaults })).toMatchObject({ workedMinutes: 480, breakMinutes: 30 });
	});

	it('takes no lunch break off somebody who worked the morning alone', () => {
		const day = build([mark(IN, '08:00'), mark(OUT, '12:00')], {
			shift: shift('08:00', '17:00', { unpaidBreakMinutes: 60 })
		});

		expect(day).toMatchObject({ workedMinutes: 240, breakMinutes: 0, firstHalf: PRESENT, secondHalf: ABSENT });
	});

	it('counts nothing after a break that never ended, and names it', () => {
		const day = build([mark(IN, '08:00'), mark(BREAK_START, '12:00'), mark(OUT, '16:00')], {
			shift: shift('08:00', '16:00')
		});

		expect(day).toMatchObject({ workedMinutes: 240, breakMinutes: 0, lastOut: at('16:00') });
		expect(day.reasons).toContainEqual({
			code: Reason.UNPAIRED_BREAK,
			at: at('12:00'),
			checkInId: 'BREAK_START 12:00'
		});
	});

	it.each([
		['an out', [mark(OUT, '12:00'), mark(OUT, '12:00:20'), mark(IN, '13:00')], 60],
		['an in', [mark(OUT, '12:00'), mark(IN, '13:00'), mark(IN, '13:00:20')], 60],
		['a break start', [mark(BREAK_START, '12:00'), mark(BREAK_START, '12:00:20'), mark(BREAK_END, '13:00')], 60],
		['a break end', [mark(BREAK_START, '12:00'), mark(BREAK_END, '13:00'), mark(BREAK_END, '13:00:20')], 60],
		// Nobody knows about the minute between the two.
		['an out, as the minute turns', [mark(OUT, '12:00:50'), mark(OUT, '12:01:10'), mark(IN, '13:00')], 59]
	])('takes no second break off when the badge is read twice for %s', (_name, lunch, breakMinutes) => {
		const day = build([mark(IN, '08:00'), ...lunch, mark(OUT, '17:00')], {
			shift: shift('08:00', '17:00', { unpaidBreakMinutes: 60 })
		});

		expect(day).toMatchObject({ workedMinutes: 480, breakMinutes, firstHalf: PRESENT, secondHalf: PRESENT });
		expect(codesOf(day)).not.toContain(Reason.UNPAID_BREAK);
	});

	it.each([
		['a break that ends as somebody leaves', [mark(BREAK_START, '16:00'), mark(BREAK_END, '17:00')], 480, 60],
		['a break that never ended', [mark(BREAK_START, '14:00')], 360, 0]
	])('takes no unpaid break off beside %s', (_name, last, workedMinutes, breakMinutes) => {
		const day = build([mark(IN, '08:00'), ...last, mark(OUT, '17:00')], {
			shift: shift('08:00', '17:00', { unpaidBreakMinutes: 60 })
		});

		expect(day).toMatchObject({ workedMinutes, breakMinutes });
		expect(codesOf(day)).not.toContain(Reason.UNPAID_BREAK);
	});

	it('knows the break of somebody whose arrival is missing', () => {
		const day = build([mark(BREAK_START, '12:00'), mark(IN, '12:30'), mark(OUT, '17:00')], {
			shift: shift('08:00', '17:00', { unpaidBreakMinutes: 30 })
		});

		expect(day).toMatchObject({ workedMinutes: 270, breakMinutes: 30 });
	});

	it('alternates in and out whatever the terminal says, when the shift says so', () => {
		const wrong = ['08:00', '12:00', '12:30', '16:30'].map((time) => mark(IN, time));
		const rules = { pairing: ShiftPairingEnum.ALTERNATE };

		expect(build(wrong, { shift: shift('08:00', '16:30', rules) })).toMatchObject({
			workedMinutes: 480,
			breakMinutes: 30,
			lastOut: at('16:30')
		});
	});

	it('continues from the last state for a badge that says no direction', () => {
		const marks = [
			mark(IN, '08:00'),
			mark(BREAK_START, '12:00'),
			mark(UNSPECIFIED, '12:30'),
			mark(UNSPECIFIED, '16:30')
		];

		expect(build(marks, { shift: shift('08:00', '16:30') })).toMatchObject({
			workedMinutes: 480,
			breakMinutes: 30
		});
	});
});

describe('buildAttendanceDay: tracked time and other sources', () => {
	it('builds a remote day from the timer alone', () => {
		const defaults = { ...DEFAULTS, fullDayMinutes: 450 };
		const day = build([...timeLog('09:02', '12:30'), ...timeLog('13:15', '17:40')], { defaults });

		expect(day).toMatchObject({
			firstHalf: PRESENT,
			secondHalf: PRESENT,
			workedMinutes: 473,
			breakMinutes: 45,
			expectedMinutes: 480,
			lateMinutes: 0,
			earlyMinutes: 0,
			sources: [AttendanceSourceEnum.TRACKED_TIME],
			reasons: [{ code: Reason.FULL_DAY, minutes: 473, limitMinutes: 450 }]
		});
	});

	it('counts what check-ins and the timer both saw once', () => {
		const marks = [
			mark(IN, '09:00'),
			mark(OUT, '17:00'),
			...timeLog('08:30', '12:00'),
			...timeLog('16:00', '18:00')
		];

		expect(build(marks)).toMatchObject({
			workedMinutes: 570,
			firstIn: at('08:30'),
			lastOut: at('18:00'),
			overtimeMinutes: 90,
			sources: [AttendanceSourceEnum.CHECK_IN, AttendanceSourceEnum.TRACKED_TIME]
		});
	});

	it('keeps time logs that overlap whole, and logs that touch without a break between them', () => {
		const overlapping = build([...timeLog('09:00', '12:00'), ...timeLog('11:00', '13:00')]);
		const touching = build([...timeLog('09:00', '11:00'), ...timeLog('11:00', '13:00')]);

		expect(overlapping).toMatchObject({ workedMinutes: 240, breakMinutes: 0 });
		expect(touching).toMatchObject({ workedMinutes: 240, breakMinutes: 0 });
		expect(codesOf(overlapping)).toEqual([Reason.HALF_DAY]);
	});

	it('takes a break log of the timer off the check-ins', () => {
		const breakLog = [
			mark(BREAK_START, '12:00', { channel: TIMER, timeLogId: 'break' }),
			mark(BREAK_END, '12:30', { channel: TIMER, timeLogId: 'break' })
		];
		const day = build([mark(IN, '08:00'), mark(OUT, '16:30'), ...breakLog]);

		expect(day).toMatchObject({ workedMinutes: 480, breakMinutes: 30 });
	});

	it('names the calendar and approved corrections among the sources', () => {
		const visit = { channel: CALENDAR, eventKey: 'visit' };
		const marks = [
			mark(IN, '09:00', visit),
			mark(OUT, '12:00', visit),
			mark(IN, '13:00'),
			mark(OUT, '18:00', { channel: CORRECTION })
		];

		expect(build(marks)).toMatchObject({
			workedMinutes: 480,
			sources: [AttendanceSourceEnum.CHECK_IN, AttendanceSourceEnum.REQUEST, AttendanceSourceEnum.CALENDAR]
		});
	});

	it('leaves out what a person excluded and what is void', () => {
		const marks = [
			mark(IN, '06:00', { excluded: true }),
			mark(IN, '09:00'),
			mark(OUT, '17:00'),
			mark(OUT, '20:00', { state: CheckInStateEnum.VOID })
		];

		expect(build(marks)).toMatchObject({ workedMinutes: 480, firstIn: at('09:00'), lastOut: at('17:00') });
	});
});

describe('buildAttendanceDay: holidays and rest days', () => {
	const DAY = shift('08:00', '16:00', { overtimeAllowed: true });
	const work = [mark(IN, '09:00'), mark(OUT, '12:00')];

	it.each([
		[AttendanceDayKindEnum.HOLIDAY, HOLIDAY],
		[AttendanceDayKindEnum.REST_DAY, REST_DAY]
	])('is a free %s without work: nobody is absent', (dayKind, status) => {
		expect(build([], { dayKind, shift: DAY })).toMatchObject({
			dayKind,
			firstHalf: status,
			secondHalf: status,
			expectedMinutes: 0,
			holidayWork: false,
			reasons: []
		});
	});

	it.each([AttendanceDayKindEnum.HOLIDAY, AttendanceDayKindEnum.REST_DAY])(
		'marks work on a %s as present with holiday work, all of it overtime and none of it late',
		(dayKind) => {
			expect(build(work, { dayKind, shift: DAY })).toMatchObject({
				firstHalf: PRESENT,
				secondHalf: PRESENT,
				holidayWork: true,
				workedMinutes: 180,
				expectedMinutes: 0,
				overtimeMinutes: 180,
				lateMinutes: 0,
				earlyMinutes: 0,
				reasons: [
					{ code: Reason.HOLIDAY_WORK, minutes: 180 },
					{ code: Reason.OVERTIME, minutes: 180, limitMinutes: 0 }
				]
			});
		}
	);

	it('leaves work on a holiday to a person when the shift does not process holidays', () => {
		const day = build(work, {
			dayKind: AttendanceDayKindEnum.HOLIDAY,
			shift: { ...DAY, holidayProcessing: false }
		});

		expect(day).toMatchObject({
			firstHalf: PENDING,
			secondHalf: PENDING,
			holidayWork: false,
			overtimeMinutes: 0,
			reasons: [{ code: Reason.HOLIDAY_WORK_SKIPPED, minutes: 180 }]
		});
	});

	it.each([
		['afternoon', DayHalfEnum.SECOND, '08:00', '12:00', { firstHalf: PRESENT, secondHalf: HOLIDAY }],
		['morning', DayHalfEnum.FIRST, '13:00', '17:00', { firstHalf: HOLIDAY, secondHalf: PRESENT }]
	])('asks for half a day when the %s is a holiday', (_name, holidayHalf, from, to, halves) => {
		const day = build([mark(IN, from), mark(OUT, to)], {
			dayKind: AttendanceDayKindEnum.HALF_HOLIDAY,
			holidayHalf,
			shift: shift('08:00', '17:00', { unpaidBreakMinutes: 60 })
		});

		expect(day).toMatchObject({
			...halves,
			workedMinutes: 240,
			expectedMinutes: 240,
			lateMinutes: 0,
			earlyMinutes: 0,
			overtimeMinutes: 0
		});
		expect(codesOf(day)).toEqual([Reason.FULL_DAY]);
	});

	it.each([
		[240, Reason.FULL_DAY, PRESENT],
		[120, Reason.HALF_DAY, PRESENT],
		[119, Reason.BELOW_HALF_DAY, ABSENT]
	])('halves both thresholds on a half holiday: %i minutes are %s', (minutes, code, firstHalf) => {
		const end = new Date(at('08:00').getTime() + minutes * 60_000);
		const day = build([mark(IN, '08:00'), mark(OUT, '08:00', { occurredAt: end })], {
			dayKind: AttendanceDayKindEnum.HALF_HOLIDAY,
			shift: shift('08:00', '16:00')
		});

		expect(day).toMatchObject({ firstHalf, secondHalf: HOLIDAY });
		expect(day.reasons[0].code).toBe(code);
	});

	it('is absent in the working half of a half holiday without any signal', () => {
		expect(build([], { dayKind: AttendanceDayKindEnum.HALF_HOLIDAY })).toMatchObject({
			firstHalf: ABSENT,
			secondHalf: HOLIDAY,
			reasons: [{ code: Reason.NO_SIGNAL }]
		});
	});
});

describe('buildAttendanceDay: overtime', () => {
	const marks = [mark(IN, '08:00'), mark(OUT, '18:00')];

	it('records nothing above a shift that allows no overtime, and says so', () => {
		const day = build(marks, { shift: shift('08:00', '16:00') });

		expect(day).toMatchObject({ workedMinutes: 600, overtimeMinutes: 0 });
		expect(day.reasons).toContainEqual({ code: Reason.OVERTIME_NOT_ALLOWED, minutes: 120, limitMinutes: 480 });
	});

	it('says so too for time above the weekly maximum alone', () => {
		const day = build([mark(IN, '08:00'), mark(OUT, '16:00')], {
			shift: shift('08:00', '16:00'),
			week: { maxMinutes: 2400, regularMinutesBefore: 2000 }
		});

		expect(day).toMatchObject({ workedMinutes: 480, overtimeMinutes: 0 });
		expect(day.reasons).toContainEqual({ code: Reason.OVERTIME_NOT_ALLOWED, minutes: 80, limitMinutes: 2400 });
	});

	it('adds what the rest of the day brings above the weekly maximum, and counts no minute twice', () => {
		const day = build(marks, {
			shift: shift('08:00', '16:00', { overtimeAllowed: true }),
			week: { maxMinutes: 2400, regularMinutesBefore: 2000 }
		});

		// 120 above the day; of its 480 regular minutes, 400 fit in the week and 80 do not.
		expect(day.overtime).toEqual({ dailyMinutes: 120, weeklyMinutes: 80, nightMinutes: 0 });
		expect(day.overtimeMinutes).toBe(200);
		expect(day.reasons).toContainEqual({ code: Reason.OVERTIME, minutes: 120, limitMinutes: 480 });
		expect(day.reasons).toContainEqual({ code: Reason.OVERTIME, minutes: 80, limitMinutes: 2400 });
	});
});

describe('buildAttendanceDay: a day that is still open', () => {
	it('counts so far and decides nothing but the lateness it already knows', () => {
		const day = build([mark(IN, '08:20'), mark(OUT, '12:00'), mark(IN, '12:30')], {
			closed: false,
			shift: shift('08:00', '16:00', { lateGraceMinutes: 5 })
		});

		expect(day).toMatchObject({
			firstHalf: PENDING,
			secondHalf: PENDING,
			workedMinutes: 220,
			lateMinutes: 20,
			earlyMinutes: 0,
			overtimeMinutes: 0
		});
		expect(codesOf(day)).toEqual([Reason.NOT_CLOSED, Reason.LATE_ARRIVAL]);
	});
});

describe('buildAttendanceDay: thresholds', () => {
	const worked = [mark(IN, '08:00'), mark(OUT, '14:00')];

	it("prefers the thresholds of the shift, then the organization's, then its standard hours", () => {
		const limitOf = (more: Partial<IAttendanceDayInput>) => build(worked, more).reasons[0];
		const organization = { ...DEFAULTS, fullDayMinutes: 360, halfDayMinutes: 200 };
		const own = shift('08:00', '16:00', { fullDayMinutes: 400, halfDayMinutes: 100 });

		expect(limitOf({ shift: own, defaults: organization })).toMatchObject({
			code: Reason.HALF_DAY,
			limitMinutes: 100
		});
		expect(limitOf({ defaults: organization })).toMatchObject({ code: Reason.FULL_DAY, limitMinutes: 360 });
		expect(limitOf({})).toMatchObject({ code: Reason.HALF_DAY, limitMinutes: 240 });
	});

	it('asks for no minimum where a threshold is zero, but for some work', () => {
		const defaults = { ...DEFAULTS, fullDayMinutes: 0, halfDayMinutes: 0 };
		const minute = build([mark(IN, '08:00'), mark(OUT, '08:01')], { defaults });
		const nothing = build([mark(IN, '08:00')], { defaults });

		expect(minute).toMatchObject({ firstHalf: PRESENT, secondHalf: PRESENT });
		expect(nothing).toMatchObject({ firstHalf: ABSENT, secondHalf: ABSENT });
	});

	it.each([
		['a default', DEFAULTS],
		['a threshold of the organization', { ...DEFAULTS, fullDayMinutes: 450, halfDayMinutes: 225 }]
	])('asks for no more than a shift shorter than the standard day: %s', (_name, defaults) => {
		const day = build(worked, { defaults, shift: shift('08:00', '14:00') });

		expect(day).toMatchObject({ firstHalf: PRESENT, secondHalf: PRESENT, expectedMinutes: 360 });
	});

	it('never asks more for half a day than for the full one: a short shift worked within its grace is no absence', () => {
		const defaults = { ...DEFAULTS, halfDayMinutes: 240 };
		const short = shift('08:00', '12:00', { lateGraceMinutes: 5, earlyGraceMinutes: 5 });
		const day = build([mark(IN, '08:05'), mark(OUT, '12:00')], { defaults, shift: short });

		expect(day).toMatchObject({ firstHalf: PRESENT, secondHalf: PRESENT, workedMinutes: 235 });
		expect(day.reasons[0]).toEqual({ code: Reason.FULL_DAY, minutes: 235, limitMinutes: 230 });
	});

	it('keeps the half-day threshold where the full day asks for no minimum', () => {
		const defaults = { ...DEFAULTS, fullDayMinutes: 0, halfDayMinutes: 240 };

		expect(build([mark(IN, '08:00'), mark(OUT, '11:59')], { defaults })).toMatchObject({ firstHalf: ABSENT });
		expect(build([mark(IN, '08:00'), mark(OUT, '12:00')], { defaults })).toMatchObject({
			firstHalf: PRESENT,
			secondHalf: PRESENT
		});
	});

	it('takes the grace off the default alone: a threshold somebody set stands as it is', () => {
		const marks = [mark(IN, '08:10'), mark(OUT, '16:00')];
		const graced = { lateGraceMinutes: 10 };

		expect(build(marks, { shift: shift('08:00', '16:00', graced) })).toMatchObject({ secondHalf: PRESENT });
		expect(build(marks, { shift: shift('08:00', '16:00', { ...graced, fullDayMinutes: 480 }) }).reasons[0]).toEqual(
			{
				code: Reason.HALF_DAY,
				minutes: 470,
				limitMinutes: 240
			}
		);
	});
});

describe('buildAttendanceDay: a function of its input alone', () => {
	const marks = [
		mark(IN, '08:00'),
		mark(OUT, '12:00'),
		mark(IN, '13:00'),
		mark(OUT, '17:00'),
		...timeLog('08:30', '11:00')
	];

	it('answers the same day in whatever order the check-ins arrive, and leaves them as they are', () => {
		const frozen = Object.freeze(marks.map((entry) => Object.freeze(entry))) as AttendanceMark[];
		const reversed = Object.freeze([...frozen].reverse()) as AttendanceMark[];

		expect(build(reversed)).toEqual(build(frozen));
	});

	const startOf = (id: string) => mark(IN, '09:00', { id, channel: TIMER, timeLogId: id });

	it.each([
		['when somebody comes', [mark(UNSPECIFIED, '09:00'), mark(IN, '09:00'), mark(OUT, '17:00')], 480],
		[
			'when somebody goes for lunch',
			[
				mark(IN, '08:00'),
				mark(UNSPECIFIED, '12:00'),
				mark(OUT, '12:00'),
				mark(UNSPECIFIED, '13:00'),
				mark(UNSPECIFIED, '17:00')
			],
			480
		],
		['twice over', [mark(IN, '09:00', { id: 'a' }), mark(IN, '09:00', { id: 'b' }), mark(OUT, '17:00')], 480],
		['in two time logs that never stopped', ['a', 'b'].map(startOf), 0]
	])(
		'reads two marks at one instant alike in any order, the one that says its direction last: %s',
		(_name, day, minutes) => {
			const built = build(day);

			expect(built.workedMinutes).toBe(minutes);
			expect(build([...day].reverse())).toEqual(built);
		}
	);

	it.each([
		['open', { closed: false }],
		['without overtime', { shift: shift('08:00', '17:00') }]
	])('answers a day of its own each time, so changing one that is %s changes no other', (_name, more) => {
		const first = build(marks, more);
		first.overtime.dailyMinutes = 60;

		expect(build(marks, more)).toMatchObject({ overtimeMinutes: 0, overtime: { dailyMinutes: 0 } });
	});

	it('refuses a zone it does not know instead of counting in another one', () => {
		expect(() => build(marks, { timeZone: 'Europe/Nowhere' })).toThrow(RangeError);
	});
});
