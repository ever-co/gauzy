import * as contracts from '../index';
import {
	ATTENDANCE_EVENT_NAMES,
	ATTENDANCE_LIMITS,
	AttendanceDayKindEnum,
	AttendanceDayOriginEnum,
	AttendanceDayReasonEnum,
	AttendanceDayStateEnum,
	AttendanceDeviceKindEnum,
	AttendanceErrorCode,
	AttendanceEventName,
	AttendanceExceptionKindEnum,
	AttendanceExceptionResolutionEnum,
	AttendanceExceptionStageEnum,
	AttendanceExceptionStateEnum,
	AttendanceHalfStatusEnum,
	AttendanceRequestKindEnum,
	AttendanceRequestStateEnum,
	AttendanceSourceEnum,
	CheckInChannelEnum,
	CheckInDirectionEnum,
	CheckInStateEnum,
	DayHalfEnum,
	IAttendanceApprovals,
	IAttendanceCalendarSignals,
	IAttendanceDay,
	IAttendanceDayEvent,
	IAttendanceEventPayloads,
	IAttendanceExceptionEvent,
	IAttendanceRequestEvent,
	IOvertimeStatementEvent,
	OvertimeRateBasisEnum,
	OvertimeStatementKindEnum,
	WorkModeEnum
} from './attendance.model';

const ANA = 'employee-ana';
const RECORD = 'record-1';
const SCOPE = { tenantId: 'tenant-1', organizationId: 'organization-1' };

const DAY_EVENT: IAttendanceDayEvent = {
	attendanceDayId: RECORD,
	employeeId: ANA,
	date: '2027-02-01',
	shiftAssignmentId: null,
	state: AttendanceDayStateEnum.FINAL,
	firstHalf: AttendanceHalfStatusEnum.PRESENT,
	secondHalf: AttendanceHalfStatusEnum.TIME_OFF,
	workedMinutes: 240,
	overtimeMinutes: 0
};

const EXCEPTION_EVENT: IAttendanceExceptionEvent = {
	exceptionId: RECORD,
	employeeId: ANA,
	attendanceDayId: RECORD,
	kind: AttendanceExceptionKindEnum.MISSING_CHECK_OUT,
	state: AttendanceExceptionStateEnum.OPEN,
	resolution: null
};

const REQUEST_EVENT: IAttendanceRequestEvent = {
	requestId: RECORD,
	employeeId: ANA,
	kind: AttendanceRequestKindEnum.REMOTE,
	state: AttendanceRequestStateEnum.PENDING,
	fromDate: '2027-02-01',
	toDate: '2027-02-05'
};

const STATEMENT_EVENT: IOvertimeStatementEvent = {
	statementId: RECORD,
	employeeId: ANA,
	kind: OvertimeStatementKindEnum.REGULAR,
	correctsId: null,
	periodStart: '2027-02-01',
	periodEnd: '2027-02-28'
};

/** One payload per event: a name without its payload, or with another one, does not compile. */
const SAMPLE_EVENTS: { [Name in AttendanceEventName]: IAttendanceEventPayloads[Name] } = {
	'attendance.check_in.recorded': {
		checkInId: RECORD,
		employeeId: ANA,
		occurredAt: '2027-02-01T08:02:00.000Z',
		localDate: '2027-02-01',
		direction: CheckInDirectionEnum.IN,
		channel: CheckInChannelEnum.PHONE,
		locationId: null
	},
	'attendance.day.marked': DAY_EVENT,
	'attendance.day.changed': DAY_EVENT,
	'attendance.day.locked': { ...DAY_EVENT, state: AttendanceDayStateEnum.LOCKED },
	'attendance.day.voided': { ...DAY_EVENT, state: AttendanceDayStateEnum.VOID },
	'attendance.exception.raised': EXCEPTION_EVENT,
	'attendance.exception.resolved': {
		...EXCEPTION_EVENT,
		state: AttendanceExceptionStateEnum.RESOLVED,
		resolution: AttendanceExceptionResolutionEnum.ADD_TIME
	},
	'attendance.request.submitted': REQUEST_EVENT,
	'attendance.request.decided': { ...REQUEST_EVENT, state: AttendanceRequestStateEnum.APPROVED },
	'attendance.request.cancelled': { ...REQUEST_EVENT, state: AttendanceRequestStateEnum.CANCELLED },
	'attendance.correction.approved': {
		requestId: RECORD,
		employeeId: ANA,
		attendanceDayId: RECORD,
		date: '2027-02-01',
		before: { workedMinutes: 240 },
		after: { workedMinutes: 480 }
	},
	'attendance.overtime_statement.approved': STATEMENT_EVENT,
	'attendance.overtime_statement.cancelled': STATEMENT_EVENT,
	'attendance.overtime_statement.corrected': {
		...STATEMENT_EVENT,
		kind: OvertimeStatementKindEnum.CORRECTION,
		correctsId: RECORD
	}
};

/** The stored columns whose width the plan fixes, and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'attendance_device.kind', width: 12, values: Object.values(AttendanceDeviceKindEnum) },
	{ column: 'attendance_check_in.direction', width: 12, values: Object.values(CheckInDirectionEnum) },
	{ column: 'attendance_check_in.channel', width: 12, values: Object.values(CheckInChannelEnum) },
	{ column: 'attendance_check_in.state', width: 8, values: Object.values(CheckInStateEnum) },
	{ column: 'attendance_day.dayKind', width: 12, values: Object.values(AttendanceDayKindEnum) },
	{ column: 'attendance_day.firstHalf', width: 12, values: Object.values(AttendanceHalfStatusEnum) },
	{ column: 'attendance_day.workMode', width: 8, values: Object.values(WorkModeEnum) },
	{ column: 'attendance_day.origin', width: 8, values: Object.values(AttendanceDayOriginEnum) },
	{ column: 'attendance_day.state', width: 8, values: Object.values(AttendanceDayStateEnum) },
	{ column: 'attendance_exception.kind', width: 32, values: Object.values(AttendanceExceptionKindEnum) },
	{ column: 'attendance_exception.state', width: 16, values: Object.values(AttendanceExceptionStateEnum) },
	{ column: 'attendance_exception.stage', width: 10, values: Object.values(AttendanceExceptionStageEnum) },
	{ column: 'attendance_exception.resolution', width: 24, values: Object.values(AttendanceExceptionResolutionEnum) },
	{ column: 'attendance_request.kind', width: 12, values: Object.values(AttendanceRequestKindEnum) },
	{ column: 'attendance_request.halfPortion', width: 12, values: Object.values(DayHalfEnum) },
	{ column: 'attendance_request.state', width: 12, values: Object.values(AttendanceRequestStateEnum) },
	{ column: 'overtime_type.rateBasis', width: 16, values: Object.values(OvertimeRateBasisEnum) }
];

describe('Attendance contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('gives every event one payload, named attendance.<record>.<what happened>', () => {
		const names = Object.values(ATTENDANCE_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^attendance\.[a-z_]+\.[a-z]+$/);
		}
	});

	it('never puts coordinates in the event of a check-in', () => {
		expect(Object.keys(SAMPLE_EVENTS['attendance.check_in.recorded'])).toEqual(
			expect.not.arrayContaining(['latitude', 'longitude', 'accuracyMeters', 'distanceMeters'])
		);
	});

	it('answers a refusal with a code that names itself', () => {
		for (const [key, code] of Object.entries(AttendanceErrorCode)) {
			expect(code).toBe(key);
			expect(code).toMatch(/^(ATTENDANCE|OVERTIME)_[A-Z_]+$/);
		}
	});

	it('keeps raw coordinates for half a year at most', () => {
		expect(ATTENDANCE_LIMITS.maxCoordinateRetentionDays).toBe(180);
		expect(ATTENDANCE_LIMITS.deviceBatchSize).toBe(500);
	});

	it('exports one distinct injection token per port, named as itself', () => {
		for (const token of ['ATTENDANCE_APPROVALS', 'ATTENDANCE_CALENDAR_SIGNALS']) {
			expect((contracts as Record<string, unknown>)[token]).toBe(token);
		}
	});

	it('describes a day with the reasons it came out as it did', () => {
		const day: IAttendanceDay = {
			employeeId: ANA,
			date: '2027-02-01',
			dayKind: AttendanceDayKindEnum.WORKING,
			firstHalf: AttendanceHalfStatusEnum.PRESENT,
			secondHalf: AttendanceHalfStatusEnum.PRESENT,
			firstIn: new Date('2027-02-01T08:14:00.000Z'),
			lastOut: new Date('2027-02-01T17:00:00.000Z'),
			workedMinutes: 481,
			breakMinutes: 45,
			expectedMinutes: 480,
			lateMinutes: 14,
			earlyMinutes: 0,
			overtimeMinutes: 0,
			nightMinutes: 0,
			holidayWork: false,
			sources: [AttendanceSourceEnum.CHECK_IN],
			reasons: [
				{ code: AttendanceDayReasonEnum.LATE_ARRIVAL, minutes: 14, limitMinutes: 10 },
				{ code: AttendanceDayReasonEnum.FULL_DAY, minutes: 481, limitMinutes: 480 }
			],
			workMode: WorkModeEnum.ON_SITE,
			origin: AttendanceDayOriginEnum.AUTO,
			overridden: false,
			state: AttendanceDayStateEnum.FINAL,
			version: 1
		};

		expect(day.reasons.map(({ code }) => code)).toEqual(['LATE_ARRIVAL', 'FULL_DAY']);
	});

	it('lets a feature provide each port with plain objects', async () => {
		const approvals: IAttendanceApprovals = {
			request: async ({ recordType }) =>
				recordType === 'attendance.request' ? { approvalRef: 'approval-1' } : null,
			withdraw: async () => undefined
		};
		const signals: IAttendanceCalendarSignals = {
			awayFromOffice: async (employeeIds, { from, to }) =>
				employeeIds.map((employeeId) => ({ eventKey: RECORD, employeeId, startsAt: from, endsAt: to }))
		};
		const range = { from: new Date('2027-02-01T09:00:00.000Z'), to: new Date('2027-02-01T11:00:00.000Z') };

		await expect(
			approvals.request(
				{
					recordType: 'attendance.request',
					recordId: RECORD,
					title: 'Remote work',
					requesterEmployeeId: ANA,
					values: { days: 2 }
				},
				SCOPE
			)
		).resolves.toEqual({ approvalRef: 'approval-1' });
		await expect(signals.awayFromOffice([ANA], range, SCOPE)).resolves.toEqual([
			{ eventKey: RECORD, employeeId: ANA, startsAt: range.from, endsAt: range.to }
		]);
	});
});
