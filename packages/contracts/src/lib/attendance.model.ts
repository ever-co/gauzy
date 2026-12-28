import { IAddressBook, IAddressBookCreateInput } from './address.model';
import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';

/**
 * Attendance: the places and devices people check in at, the check-ins, the attendance day built from check-ins,
 * tracked time, approved requests and the calendar, the exceptions that need a person, remote work, off-site work and
 * corrections, overtime and its statements, and who is present now.
 *
 * The timer, time logs, timesheets, availability and appointments keep their own records: they are sources of an
 * attendance day, never replaced by it.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings, times of a day as `HH:mm` and instants as `Date`; durations are whole
 * minutes; amounts and multipliers are exact decimals.
 */

// ------------------------------------------------------------------ enums

/** What a check-in says the employee did. */
export enum CheckInDirectionEnum {
	IN = 'IN',
	OUT = 'OUT',
	BREAK_START = 'BREAK_START',
	BREAK_END = 'BREAK_END',
	/** The source does not know: the direction alternates from the employee's last state. */
	UNSPECIFIED = 'UNSPECIFIED'
}

/** Where a check-in came from. */
export enum CheckInChannelEnum {
	WEB = 'WEB',
	PHONE = 'PHONE',
	KIOSK = 'KIOSK',
	DEVICE = 'DEVICE',
	/** The start or the stop of a time log. */
	TIMER = 'TIMER',
	IMPORT = 'IMPORT',
	/** Written by an approved correction. */
	CORRECTION = 'CORRECTION',
	/** The start or the end of an appointment away from the office. */
	CALENDAR = 'CALENDAR'
}

export enum CheckInStateEnum {
	ACTIVE = 'ACTIVE',
	/** Kept for the history, and counted nowhere. */
	VOID = 'VOID'
}

export enum AttendanceDeviceKindEnum {
	/** A shared screen people identify themselves at. */
	KIOSK = 'KIOSK',
	/** A badge or time terminal. */
	TERMINAL = 'TERMINAL',
	/** Another system that posts check-ins. */
	INTEGRATION = 'INTEGRATION'
}

/** What an attendance day can be built from; an organization chooses which of them count. */
export enum AttendanceSourceEnum {
	CHECK_IN = 'CHECK_IN',
	TRACKED_TIME = 'TRACKED_TIME',
	REQUEST = 'REQUEST',
	CALENDAR = 'CALENDAR'
}

/** How time added by hand counts. */
export enum ManualTimeModeEnum {
	COUNT = 'COUNT',
	COUNT_AND_FLAG = 'COUNT_AND_FLAG',
	IGNORE = 'IGNORE'
}

/** What happens to a web or phone check-in away from the work location. */
export enum LocationProofModeEnum {
	/** No location is asked for. */
	OFF = 'OFF',
	/** Accepted, and raised as an exception. */
	FLAG = 'FLAG',
	REFUSE = 'REFUSE'
}

/** What the calendar says about a day of an employee. */
export enum AttendanceDayKindEnum {
	WORKING = 'WORKING',
	REST_DAY = 'REST_DAY',
	HOLIDAY = 'HOLIDAY',
	/** One half is a working half, the other one a holiday. */
	HALF_HOLIDAY = 'HALF_HOLIDAY'
}

export enum DayHalfEnum {
	FIRST = 'FIRST',
	SECOND = 'SECOND'
}

/** Where one half of an attendance day stands. */
export enum AttendanceHalfStatusEnum {
	PRESENT = 'PRESENT',
	ABSENT = 'ABSENT',
	TIME_OFF = 'TIME_OFF',
	HOLIDAY = 'HOLIDAY',
	REST_DAY = 'REST_DAY',
	/** The day is not closed yet, or needs a person. */
	PENDING = 'PENDING'
}

export enum WorkModeEnum {
	ON_SITE = 'ON_SITE',
	REMOTE = 'REMOTE',
	OFF_SITE = 'OFF_SITE'
}

/** What last decided an attendance day. */
export enum AttendanceDayOriginEnum {
	AUTO = 'AUTO',
	MANUAL = 'MANUAL',
	REQUEST = 'REQUEST'
}

export enum AttendanceDayStateEnum {
	PENDING = 'PENDING',
	FINAL = 'FINAL',
	/** The pay period is closed: only an approved correction changes the day. */
	LOCKED = 'LOCKED',
	VOID = 'VOID'
}

/** Why an attendance day came out as it did. The figures of each reason are on {@link IAttendanceDayReason}. */
export enum AttendanceDayReasonEnum {
	/** Every source the day waits for has not reported yet, so nothing is decided. */
	NOT_CLOSED = 'NOT_CLOSED',
	/** No check-in, tracked time or other signal exists for the day. */
	NO_SIGNAL = 'NO_SIGNAL',
	/** The worked time reaches the full-day threshold, or the day asks for none. */
	FULL_DAY = 'FULL_DAY',
	/** The worked time reaches the half-day threshold only. */
	HALF_DAY = 'HALF_DAY',
	/** The worked time stays below the half-day threshold. */
	BELOW_HALF_DAY = 'BELOW_HALF_DAY',
	/** Work on a holiday or a rest day. */
	HOLIDAY_WORK = 'HOLIDAY_WORK',
	/** Work on a holiday or a rest day under a shift that does not process holidays: a person has to look at it. */
	HOLIDAY_WORK_SKIPPED = 'HOLIDAY_WORK_SKIPPED',
	/** A check-out without a check-in before it. */
	MISSING_CHECK_IN = 'MISSING_CHECK_IN',
	/** A check-in without a check-out after it. */
	MISSING_CHECK_OUT = 'MISSING_CHECK_OUT',
	/** A break start without its end, or an end without its start. */
	UNPAIRED_BREAK = 'UNPAIRED_BREAK',
	/** The shift's unpaid break was taken off, for the part no recorded break covers. */
	UNPAID_BREAK = 'UNPAID_BREAK',
	LATE_ARRIVAL = 'LATE_ARRIVAL',
	EARLY_DEPARTURE = 'EARLY_DEPARTURE',
	/** Time worked above the day, or above the week's maximum. */
	OVERTIME = 'OVERTIME',
	/** Time worked above the day under a shift that allows no overtime: it is not counted as overtime. */
	OVERTIME_NOT_ALLOWED = 'OVERTIME_NOT_ALLOWED'
}

/** What needs a person. Each exception names its facts and proposes a fix. */
export enum AttendanceExceptionKindEnum {
	MISSING_CHECK_IN = 'MISSING_CHECK_IN',
	MISSING_CHECK_OUT = 'MISSING_CHECK_OUT',
	UNPAIRED_SEQUENCE = 'UNPAIRED_SEQUENCE',
	TRACKED_TIME_WITHOUT_CHECK_IN = 'TRACKED_TIME_WITHOUT_CHECK_IN',
	OUTSIDE_LOCATION = 'OUTSIDE_LOCATION',
	OFF_SHIFT_CHECK_IN = 'OFF_SHIFT_CHECK_IN',
	SOURCES_DISAGREE = 'SOURCES_DISAGREE',
	LATE_ARRIVAL = 'LATE_ARRIVAL',
	EARLY_DEPARTURE = 'EARLY_DEPARTURE',
	OVERTIME_WITHOUT_APPROVAL = 'OVERTIME_WITHOUT_APPROVAL',
	/** Work on a rest day or a holiday. */
	WORK_ON_DAY_OFF = 'WORK_ON_DAY_OFF',
	SILENT_DEVICE = 'SILENT_DEVICE'
}

export enum AttendanceExceptionStateEnum {
	OPEN = 'OPEN',
	RESOLVED = 'RESOLVED',
	DISMISSED = 'DISMISSED',
	/** Accepted by a rule of the organization. */
	AUTO_ACCEPTED = 'AUTO_ACCEPTED',
	/** Its facts no longer hold. */
	AUTO_CLOSED = 'AUTO_CLOSED'
}

/** Who an open exception waits for. */
export enum AttendanceExceptionStageEnum {
	EMPLOYEE = 'EMPLOYEE',
	APPROVER = 'APPROVER'
}

export enum AttendanceExceptionResolutionEnum {
	ACCEPT_PROPOSAL = 'ACCEPT_PROPOSAL',
	ADD_TIME = 'ADD_TIME',
	MARK_REMOTE = 'MARK_REMOTE',
	MARK_OFF_SITE = 'MARK_OFF_SITE',
	REQUEST_TIME_OFF = 'REQUEST_TIME_OFF',
	ACCEPT_AS_IS = 'ACCEPT_AS_IS',
	DISMISS = 'DISMISS'
}

export enum AttendanceRequestKindEnum {
	REMOTE = 'REMOTE',
	OFF_SITE = 'OFF_SITE',
	/** Missing or wrong times, or a wrong status, of a past day. */
	CORRECTION = 'CORRECTION'
}

export enum AttendanceRequestStateEnum {
	DRAFT = 'DRAFT',
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	CANCELLED = 'CANCELLED'
}

/** What an hour of overtime is worth before its multiplier. */
export enum OvertimeRateBasisEnum {
	PAY_ELEMENT = 'PAY_ELEMENT',
	EMPLOYEE_RATE = 'EMPLOYEE_RATE',
	FIXED = 'FIXED'
}

export enum OvertimeStatementKindEnum {
	REGULAR = 'REGULAR',
	/** Corrects a statement payroll already paid. */
	CORRECTION = 'CORRECTION'
}

export enum OvertimeStatementStateEnum {
	DRAFT = 'DRAFT',
	SUBMITTED = 'SUBMITTED',
	APPROVED = 'APPROVED',
	HANDED_OFF = 'HANDED_OFF',
	PAID = 'PAID',
	CANCELLED = 'CANCELLED'
}

/** How the employee is compensated for a line of overtime. */
export enum OvertimeSettlementEnum {
	PAY = 'PAY',
	TIME_OFF = 'TIME_OFF'
}

/** Where an employee is right now. */
export enum PresenceStateEnum {
	IN = 'IN',
	ON_BREAK = 'ON_BREAK',
	OUT = 'OUT',
	LATE = 'LATE',
	ABSENT = 'ABSENT',
	/** A rest day, a holiday or time off. */
	OFF = 'OFF',
	REMOTE = 'REMOTE',
	EXPECTED_LATER = 'EXPECTED_LATER'
}

/** Who sees the presence board. */
export enum PresenceVisibilityEnum {
	/** The managers of the employees, and holders of `ATTENDANCE_VIEW`. */
	MANAGERS = 'MANAGERS',
	/** Colleagues too: in, out and off only. */
	COLLEAGUES = 'COLLEAGUES'
}

/** How one item of a batch ended. */
export enum CheckInResultEnum {
	ACCEPTED = 'ACCEPTED',
	/** The same check-in is stored already. */
	DUPLICATE = 'DUPLICATE',
	REFUSED = 'REFUSED'
}

/** How a device names the employee of a check-in. */
export enum CheckInIdentifierEnum {
	/** The number the device knows the employee by. */
	DEVICE_ID = 'DEVICE_ID',
	EMPLOYEE_NUMBER = 'EMPLOYEE_NUMBER',
	BADGE = 'BADGE',
	EMPLOYEE_ID = 'EMPLOYEE_ID',
	/** The code of the employee's phone app, which changes every 30 seconds. */
	PHONE_CODE = 'PHONE_CODE'
}

/** The stable codes a refused attendance action answers with. */
export enum AttendanceErrorCode {
	/** The employee does not work for the organization on the date. */
	ATTENDANCE_EMPLOYEE_INACTIVE = 'ATTENDANCE_EMPLOYEE_INACTIVE',
	/** The employee is an agent, not a person. */
	ATTENDANCE_AGENT_EMPLOYEE = 'ATTENDANCE_AGENT_EMPLOYEE',
	ATTENDANCE_CHANNEL_DISABLED = 'ATTENDANCE_CHANNEL_DISABLED',
	ATTENDANCE_OUTSIDE_LOCATION = 'ATTENDANCE_OUTSIDE_LOCATION',
	ATTENDANCE_DAY_LOCKED = 'ATTENDANCE_DAY_LOCKED',
	/** The portion can only be marked as time off once time off is approved for it. */
	ATTENDANCE_TIME_OFF_REQUIRED = 'ATTENDANCE_TIME_OFF_REQUIRED',
	ATTENDANCE_OVERLAP = 'ATTENDANCE_OVERLAP',
	/** Raw coordinates are neither kept nor read while no access audit can record the read. */
	ATTENDANCE_LOCATION_AUDIT_UNAVAILABLE = 'ATTENDANCE_LOCATION_AUDIT_UNAVAILABLE',
	/** The employee already has a statement for the period. */
	OVERTIME_STATEMENT_EXISTS = 'OVERTIME_STATEMENT_EXISTS'
}

// ------------------------------------------------------------------ limits

export const ATTENDANCE_LIMITS = {
	/** Check-ins in one batch of a device. */
	deviceBatchSize: 500,
	/** Days raw coordinates may be kept at most. */
	maxCoordinateRetentionDays: 180,
	/** Wrong PINs in a row before a PIN is locked, and for how long. */
	pinAttempts: 3,
	pinLockMinutes: 5,
	/** How long a code of the phone app is valid. */
	phoneCodeSeconds: 30,
	/** The clock offset of a device from which its times are corrected and flagged. */
	clockOffsetToleranceSeconds: 120
} as const;

// ------------------------------------------------------------------ scope

/** The organization of a tenant a call is about. */
export interface IAttendanceScope {
	tenantId: ID;
	organizationId: ID;
}

/** The calendar days from `from` to `to`, both included. */
export interface IAttendanceDateRange {
	from: string;
	to: string;
}

// ------------------------------------------------------------------ settings

/** Which exception kinds an organization raises, and which of them it accepts without asking anyone. */
export interface IAttendanceExceptionRules {
	raise: AttendanceExceptionKindEnum[];
	autoAccept: AttendanceExceptionKindEnum[];
}

/** Minutes after the late grace, and after the check-out window, a reminder goes out; none turns it off. */
export interface IAttendanceReminderMinutes {
	checkIn: number | null;
	checkOut: number | null;
}

/** The attendance rules of an organization; a branch may override any of them. */
export interface IAttendanceSettings {
	sources: AttendanceSourceEnum[];
	manualTimeMode: ManualTimeModeEnum;
	/** The hour a day without a shift starts at, from 0 to 23. */
	dayBoundaryHour: number;
	/** The expected day without a shift. Without a start and an end nobody is late, and nobody leaves early. */
	defaultStart: string | null;
	defaultEnd: string | null;
	defaultBreakMinutes: number;
	/** None follows the organization's standard hours per day. */
	fullDayMinutes: number | null;
	/** None is half of the full day. */
	halfDayMinutes: number | null;
	/** Days a day without any signal stays pending after it closed; 0 marks it absent at once. */
	absentDelayDays: number;
	channels: CheckInChannelEnum[];
	locationMode: LocationProofModeEnum;
	keepCoordinates: boolean;
	coordinateRetentionDays: number;
	/** How long an open day waits for a device that does not report. */
	deviceMaxWaitMinutes: number;
	/** How old a check-in queued offline may be. */
	offlineMaxAgeDays: number;
	/** How far check-ins and tracked time may differ before they disagree. */
	conflictToleranceMinutes: number;
	exceptionRules: IAttendanceExceptionRules;
	/** Hours an exception waits for the employee before it goes to the approver. */
	escalationHours: number;
	presenceVisibility: PresenceVisibilityEnum;
	reminderMinutes: IAttendanceReminderMinutes;
	allowSeveralShiftsPerDay: boolean;
}

/** The settings a branch overrides, by branch id. */
export type AttendanceBranchOverrides = Record<ID, Partial<IAttendanceSettings>>;

// ------------------------------------------------------------------ locations and devices

/** A place where people check in. Its postal address and its coordinates are a row of the address book. */
export interface IWorkLocation extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	branchId?: ID | null;
	/** How far from the coordinates a check-in is still inside; 0 means no check. */
	radiusMeters: number;
	/** Office networks in CIDR notation. A check-in from one of them is inside, whatever its coordinates. */
	networks?: string[] | null;
	/** An IANA zone name, for example `Europe/Berlin`. */
	timeZone?: string | null;
	isActive: boolean;
	address?: IAddressBook | null;
}

export type IWorkLocationInput = Pick<IWorkLocation, 'name' | 'branchId' | 'networks' | 'timeZone'> &
	Partial<Pick<IWorkLocation, 'radiusMeters' | 'isActive'>> & {
		address?: Omit<IAddressBookCreateInput, 'ownerType' | 'ownerId'> | null;
	};

/** A kiosk, terminal or integration that may post check-ins. Its credential is stored as a hash and never answered. */
export interface IAttendanceDevice extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	kind: AttendanceDeviceKindEnum;
	locationId?: ID | null;
	/** The end of the credential, to tell devices apart. */
	secretLast4: string;
	lastSeenAt?: Date | null;
	/** The time up to which the device has reported everything. */
	completeThrough?: Date | null;
	clockOffsetMs: number;
	revokedAt?: Date | null;
}

export type IAttendanceDeviceInput = Pick<IAttendanceDevice, 'name' | 'kind' | 'locationId'>;

/** The credential of a device, answered once: when the device is registered and when its credential is rotated. */
export interface IAttendanceDeviceCredential {
	device: IAttendanceDevice;
	secret: string;
}

/** How one employee checks in. The personal PIN is a hash, and is never answered. */
export interface IEmployeeAttendanceProfile extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	defaultLocationId?: ID | null;
	hasPin: boolean;
	pinLockedUntil?: Date | null;
	/** The channels this employee may use; none stored means those of the organization. */
	channels?: CheckInChannelEnum[] | null;
}

// ------------------------------------------------------------------ check-ins

/** Coordinates as a browser or a phone answers them, at the moment of the check-in only. */
export interface ICheckInPosition {
	latitude: number;
	longitude: number;
	accuracyMeters?: number | null;
}

/**
 * One check-in. Raw coordinates are left out for everyone without `ATTENDANCE_LOCATION_VIEW`, and while no access
 * audit can record who read them.
 */
export interface ICheckIn extends IBasePerTenantAndOrganizationEntityModel, Partial<ICheckInPosition> {
	employeeId: ID;
	occurredAt: Date;
	/** The time the client stated, when it differs. */
	clientTime?: Date | null;
	receivedAt: Date;
	/** The attendance date, in the zone of the location. */
	localDate: string;
	direction: CheckInDirectionEnum;
	/** What an unspecified direction was read as. */
	resolvedDirection?: CheckInDirectionEnum | null;
	channel: CheckInChannelEnum;
	deviceId?: ID | null;
	/** The time log a check-in of the timer comes from. */
	timeLogId?: ID | null;
	locationId?: ID | null;
	distanceMeters?: number | null;
	inside?: boolean | null;
	networkMatch?: boolean | null;
	shiftAssignmentId?: ID | null;
	/** The check-in falls in no shift. */
	offShift: boolean;
	/** Left out of automatic attendance by a person. */
	excluded: boolean;
	/** Why the check-in was refused, excluded, corrected or could not be processed. */
	notes?: string[] | null;
	attendanceDayId?: ID | null;
	state: CheckInStateEnum;
	clockSkewMs?: number | null;
	/** The client's own id of the check-in, which makes a repeated upload harmless. */
	clientKey?: string | null;
}

/** What the employee sends; the employee, the channel and the server time come from the request. */
export interface ICheckInInput {
	direction?: CheckInDirectionEnum;
	position?: ICheckInPosition;
	clientTime?: Date;
	clientKey?: string;
	note?: string;
}

/** A check-in queued while the phone was offline. */
export interface IOfflineCheckInInput extends ICheckInInput {
	clientTime: Date;
	clientKey: string;
	/** The order the check-ins were made in. */
	sequence: number;
}

export interface IOfflineCheckInBatchInput {
	/** The phone's clock when it sends the batch, to measure its offset. */
	sentAt: Date;
	items: IOfflineCheckInInput[];
}

export interface IDeviceCheckInItem {
	identifiedBy: CheckInIdentifierEnum;
	/** The device id, employee number, badge code, employee id or phone code. */
	identifier: string;
	occurredAt: Date;
	direction?: CheckInDirectionEnum;
	position?: ICheckInPosition;
	/** Stored in the log, and left out of automatic attendance. */
	skipAttendance?: boolean;
	clientKey?: string;
}

export interface IDeviceCheckInBatchInput {
	/** The device's clock when it sends the batch, to measure its offset. */
	sentAt?: Date;
	/** The device has reported everything up to this time. */
	completeThrough?: Date;
	items: IDeviceCheckInItem[];
}

/** The answer to one item of a batch, in the order the items were sent. */
export interface ICheckInItemResult {
	index: number;
	result: CheckInResultEnum;
	checkInId?: ID;
	/** Why the item was refused. */
	code?: AttendanceErrorCode | string;
	message?: string;
}

export interface ICheckInBatchResult {
	accepted: number;
	duplicates: number;
	refused: number;
	items: ICheckInItemResult[];
}

/** All a kiosk shows about a check-in. */
export interface IKioskCheckInView {
	employeeName: string;
	direction: CheckInDirectionEnum;
	occurredAt: Date;
}

/** Where the signed-in employee stands. */
export interface IMyAttendanceStatus {
	state: PresenceStateEnum;
	/** When the state began; none before the first check-in of the day. */
	since?: Date | null;
	workedMinutesToday: number;
	lastCheckIn?: ICheckIn | null;
}

// ------------------------------------------------------------------ attendance days

/** One reason an attendance day came out as it did, with the figures behind it. */
export interface IAttendanceDayReason {
	code: AttendanceDayReasonEnum;
	/** The minutes the reason is about: late, worked, deducted or overtime. */
	minutes?: number;
	/** The threshold, grace or maximum the minutes were compared with. */
	limitMinutes?: number;
	/** The time of the check-in the reason is about. */
	at?: Date;
	checkInId?: ID;
}

/** What the marks of one day come to. */
export interface IAttendanceDayFigures {
	dayKind: AttendanceDayKindEnum;
	firstHalf: AttendanceHalfStatusEnum;
	secondHalf: AttendanceHalfStatusEnum;
	firstIn: Date | null;
	lastOut: Date | null;
	workedMinutes: number;
	breakMinutes: number;
	/** The working time the shift, or the organization's expected day, asks for. */
	expectedMinutes: number;
	lateMinutes: number;
	earlyMinutes: number;
	overtimeMinutes: number;
	/** The part of the worked time inside the night period. */
	nightMinutes: number;
	/** Work on a holiday or a rest day. */
	holidayWork: boolean;
	sources: AttendanceSourceEnum[];
	reasons: IAttendanceDayReason[];
}

/** One employee, one date, one shift: at most one attendance day. */
export interface IAttendanceDay extends IBasePerTenantAndOrganizationEntityModel, IAttendanceDayFigures {
	employeeId: ID;
	date: string;
	shiftAssignmentId?: ID | null;
	/** The version of the shift template the day was built with, kept when the template changes. */
	shiftTemplateVersionId?: ID | null;
	locationId?: ID | null;
	workMode: WorkModeEnum;
	origin: AttendanceDayOriginEnum;
	/** Marked by a person: an automatic run never overwrites it. */
	overridden: boolean;
	state: AttendanceDayStateEnum;
	timeOffRequestIds?: ID[] | null;
	attendanceRequestId?: ID | null;
	/** What locked the day, for example a pay period. */
	lockRef?: string | null;
	computedAt?: Date | null;
	version: number;
}

export interface IAttendanceMarkInput {
	/** Both halves when none is named. */
	half?: DayHalfEnum;
	status: AttendanceHalfStatusEnum;
	workMode?: WorkModeEnum;
	lateMinutes?: number;
	shiftAssignmentId?: ID;
	reason?: string;
}

/** Marks several dates of one employee. */
export interface IAttendanceMarkDaysInput extends IAttendanceMarkInput {
	employeeId: ID;
	dates: string[];
}

/** Marks one date of several employees; a preview writes nothing. */
export interface IAttendanceBulkMarkInput extends IAttendanceMarkInput {
	date: string;
	employeeIds: ID[];
	preview?: boolean;
}

export interface IAttendanceMarkResult {
	employeeId: ID;
	date: string;
	marked: boolean;
	attendanceDayId?: ID;
	/** Why the employee was not marked. */
	code?: AttendanceErrorCode | string;
	message?: string;
}

export interface IAttendanceBulkMarkResult {
	results: IAttendanceMarkResult[];
	/** The employees whose day was decided before. */
	alreadyMarkedEmployeeIds: ID[];
}

export interface IAttendancePeriodLockInput {
	range: IAttendanceDateRange;
	employeeIds?: ID[];
	reason?: string;
}

/** The days a run builds again. */
export interface IAttendanceRunInput {
	range: IAttendanceDateRange;
	employeeIds?: ID[];
}

// ------------------------------------------------------------------ exceptions

/** What the facts of an exception are about; which of them are set depends on its kind. */
export interface IAttendanceExceptionFacts {
	at?: Date;
	minutes?: number;
	limitMinutes?: number;
	checkInIds?: ID[];
	timeLogIds?: ID[];
	deviceId?: ID;
	distanceMeters?: number;
}

/** The fix an exception proposes, applied when it is accepted. */
export interface IAttendanceExceptionProposal {
	resolution: AttendanceExceptionResolutionEnum;
	/** The check-ins to add. */
	marks?: IAttendanceCorrectionMark[];
	/** What the proposal rests on, for example the stop of a timer. */
	basedOn?: { source: AttendanceSourceEnum; at?: Date };
}

export interface IAttendanceException extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	dayId?: ID | null;
	kind: AttendanceExceptionKindEnum;
	facts: IAttendanceExceptionFacts;
	proposal?: IAttendanceExceptionProposal | null;
	state: AttendanceExceptionStateEnum;
	stage: AttendanceExceptionStageEnum;
	/** When it goes to the approver. */
	escalateAt?: Date | null;
	resolvedById?: ID | null;
	resolution?: AttendanceExceptionResolutionEnum | null;
	inboxRef?: string | null;
}

export interface IAttendanceExceptionResolveInput {
	resolution: AttendanceExceptionResolutionEnum;
	/** The times to add, for `ADD_TIME`. */
	marks?: IAttendanceCorrectionMark[];
	/** Required to dismiss an exception. */
	reason?: string;
	preview?: boolean;
}

// ------------------------------------------------------------------ requests and corrections

/** A time an approved correction writes. */
export interface IAttendanceCorrectionMark {
	at: Date;
	direction: CheckInDirectionEnum;
}

export interface IAttendanceCorrections {
	marks?: IAttendanceCorrectionMark[];
	/** Check-ins that never happened. */
	voidCheckInIds?: ID[];
	/** The status to set, when no time explains it. */
	status?: { half?: DayHalfEnum; status: AttendanceHalfStatusEnum };
}

export interface IAttendanceRequest extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	employeeId: ID;
	kind: AttendanceRequestKindEnum;
	fromDate: string;
	toDate: string;
	/** The one date of the range that counts for half a day only. */
	halfDate?: string | null;
	halfPortion?: DayHalfEnum | null;
	/** The shift to assign on the dates that have none. */
	shiftTemplateId?: ID | null;
	includeHolidays: boolean;
	reason: string;
	corrections?: IAttendanceCorrections | null;
	fileIds?: ID[] | null;
	state: AttendanceRequestStateEnum;
	approverEmployeeId?: ID | null;
	approvalRef?: string | null;
	decidedById?: ID | null;
	decidedAt?: Date | null;
	/** The person who filed it, when that is not the employee. */
	filedById?: ID | null;
	version: number;
}

export type IAttendanceRequestInput = Pick<
	IAttendanceRequest,
	'employeeId' | 'kind' | 'fromDate' | 'toDate' | 'reason'
> &
	Partial<
		Pick<
			IAttendanceRequest,
			'halfDate' | 'halfPortion' | 'shiftTemplateId' | 'includeHolidays' | 'corrections' | 'fileIds'
		>
	>;

export interface IAttendanceRequestPreview {
	/** Days the request covers, a half day as 0.5. */
	days: number;
	/** Dates left out, and why. */
	skipped: Array<{ date: string; status: AttendanceHalfStatusEnum }>;
	refusals: Array<{ code: AttendanceErrorCode | string; message: string }>;
	warnings: string[];
	approverEmployeeId?: ID | null;
}

// ------------------------------------------------------------------ overtime

export interface IOvertimeType extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** Unique in the organization. */
	code: string;
	multiplierWorkday: DecimalString;
	multiplierRestDay: DecimalString;
	multiplierHoliday: DecimalString;
	multiplierNight: DecimalString;
	dailyMaxMinutes?: number | null;
	weeklyMaxMinutes?: number | null;
	rateBasis: OvertimeRateBasisEnum;
	/** The pay element of the basis `PAY_ELEMENT`. */
	payElementId?: ID | null;
	/** The hourly amount of the basis `FIXED`. */
	fixedRate?: DecimalString | null;
	currency?: CurrencyCode | null;
	requiresPreApproval: boolean;
	allowsTimeOff: boolean;
	isDefault: boolean;
}

/** Overtime asked for before it is worked. */
export interface IOvertimeRequest extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	date: string;
	minutes: number;
	reason: string;
	projectId?: ID | null;
	taskId?: ID | null;
	state: AttendanceRequestStateEnum;
	approvalRef?: string | null;
	approvedMinutes?: number | null;
	/** The approved minutes that were worked. */
	usedMinutes: number;
	version: number;
}

export type IOvertimeRequestInput = Pick<
	IOvertimeRequest,
	'employeeId' | 'date' | 'minutes' | 'reason' | 'projectId' | 'taskId'
>;

/** The approved overtime of one employee and pay period. */
export interface IOvertimeStatement extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	employeeId: ID;
	payPeriodRef?: string | null;
	periodStart: string;
	periodEnd: string;
	kind: OvertimeStatementKindEnum;
	/** The paid statement a correction corrects. */
	correctsId?: ID | null;
	state: OvertimeStatementStateEnum;
	/** An estimate: payroll computes the exact amount. */
	estimatedAmount?: DecimalString | null;
	currency?: CurrencyCode | null;
	approvalRef?: string | null;
	version: number;
	lines?: IOvertimeStatementLine[];
}

/** One line per date, type, day kind, multiplier and project of a statement. */
export interface IOvertimeStatementLine extends IBasePerTenantAndOrganizationEntityModel {
	statementId: ID;
	dayId: ID;
	date: string;
	overtimeTypeId: ID;
	dayKind: AttendanceDayKindEnum;
	minutes: number;
	/** The minutes above the daily maximum of the type, left out of `minutes`. */
	cappedMinutes: number;
	multiplier: DecimalString;
	projectId?: ID | null;
	settlement: OvertimeSettlementEnum;
	estimatedAmount?: DecimalString | null;
	/** Pays the line once, however often it is handed over. */
	factKey: string;
	payslipRef?: string | null;
	/** The claim day of compensatory time off the line was credited to. */
	compensatoryRef?: string | null;
}

export interface IOvertimeStatementBuildInput {
	periodStart: string;
	periodEnd: string;
	employeeIds?: ID[];
	payGroupId?: ID;
	preview?: boolean;
}

export interface IOvertimeStatementBuildResult {
	employeeId: ID;
	outcome: 'DRAFTED' | 'NOTHING_TO_STATE' | 'FAILED';
	statement?: IOvertimeStatement;
	code?: AttendanceErrorCode | string;
	message?: string;
}

// ------------------------------------------------------------------ presence

export interface IPresenceBoardEntry {
	employeeId: ID;
	employeeName: string;
	state: PresenceStateEnum;
	since?: Date | null;
	locationId?: ID | null;
	workMode?: WorkModeEnum | null;
	/** The states of the timer, beside the state of the check-ins. */
	isTrackingTime?: boolean;
	isAway?: boolean;
	lastSeenAt?: Date | null;
}

export interface IPresenceBoard {
	at: Date;
	locationId?: ID | null;
	teamId?: ID | null;
	entries: IPresenceBoardEntry[];
}

// ------------------------------------------------------------------ events

export const ATTENDANCE_EVENT_NAMES = {
	CHECK_IN_RECORDED: 'attendance.check_in.recorded',
	DAY_MARKED: 'attendance.day.marked',
	DAY_CHANGED: 'attendance.day.changed',
	DAY_LOCKED: 'attendance.day.locked',
	DAY_VOIDED: 'attendance.day.voided',
	EXCEPTION_RAISED: 'attendance.exception.raised',
	EXCEPTION_RESOLVED: 'attendance.exception.resolved',
	REQUEST_SUBMITTED: 'attendance.request.submitted',
	REQUEST_DECIDED: 'attendance.request.decided',
	REQUEST_CANCELLED: 'attendance.request.cancelled',
	CORRECTION_APPROVED: 'attendance.correction.approved',
	OVERTIME_STATEMENT_APPROVED: 'attendance.overtime_statement.approved',
	OVERTIME_STATEMENT_CANCELLED: 'attendance.overtime_statement.cancelled',
	OVERTIME_STATEMENT_CORRECTED: 'attendance.overtime_statement.corrected'
} as const;

export type AttendanceEventName = (typeof ATTENDANCE_EVENT_NAMES)[keyof typeof ATTENDANCE_EVENT_NAMES];

/** Says that somebody checked in and where, never the coordinates. */
export interface ICheckInRecordedEvent {
	checkInId: ID;
	employeeId: ID;
	occurredAt: string;
	localDate: string;
	direction: CheckInDirectionEnum;
	channel: CheckInChannelEnum;
	locationId: ID | null;
}

export interface IAttendanceDayEvent {
	attendanceDayId: ID;
	employeeId: ID;
	date: string;
	shiftAssignmentId: ID | null;
	state: AttendanceDayStateEnum;
	firstHalf: AttendanceHalfStatusEnum;
	secondHalf: AttendanceHalfStatusEnum;
	workedMinutes: number;
	overtimeMinutes: number;
}

export interface IAttendanceExceptionEvent {
	exceptionId: ID;
	employeeId: ID;
	attendanceDayId: ID | null;
	kind: AttendanceExceptionKindEnum;
	state: AttendanceExceptionStateEnum;
	resolution: AttendanceExceptionResolutionEnum | null;
}

export interface IAttendanceRequestEvent {
	requestId: ID;
	employeeId: ID;
	kind: AttendanceRequestKindEnum;
	state: AttendanceRequestStateEnum;
	fromDate: string;
	toDate: string;
}

/** A correction of a locked day: payroll settles the difference in a later period. */
export interface IAttendanceCorrectionApprovedEvent {
	requestId: ID;
	employeeId: ID;
	attendanceDayId: ID;
	date: string;
	before: Partial<IAttendanceDayFigures>;
	after: Partial<IAttendanceDayFigures>;
}

export interface IOvertimeStatementEvent {
	statementId: ID;
	employeeId: ID;
	kind: OvertimeStatementKindEnum;
	correctsId: ID | null;
	periodStart: string;
	periodEnd: string;
}

/** The payload of each event of attendance. */
export interface IAttendanceEventPayloads {
	[ATTENDANCE_EVENT_NAMES.CHECK_IN_RECORDED]: ICheckInRecordedEvent;
	[ATTENDANCE_EVENT_NAMES.DAY_MARKED]: IAttendanceDayEvent;
	[ATTENDANCE_EVENT_NAMES.DAY_CHANGED]: IAttendanceDayEvent;
	[ATTENDANCE_EVENT_NAMES.DAY_LOCKED]: IAttendanceDayEvent;
	[ATTENDANCE_EVENT_NAMES.DAY_VOIDED]: IAttendanceDayEvent;
	[ATTENDANCE_EVENT_NAMES.EXCEPTION_RAISED]: IAttendanceExceptionEvent;
	[ATTENDANCE_EVENT_NAMES.EXCEPTION_RESOLVED]: IAttendanceExceptionEvent;
	[ATTENDANCE_EVENT_NAMES.REQUEST_SUBMITTED]: IAttendanceRequestEvent;
	[ATTENDANCE_EVENT_NAMES.REQUEST_DECIDED]: IAttendanceRequestEvent;
	[ATTENDANCE_EVENT_NAMES.REQUEST_CANCELLED]: IAttendanceRequestEvent;
	[ATTENDANCE_EVENT_NAMES.CORRECTION_APPROVED]: IAttendanceCorrectionApprovedEvent;
	[ATTENDANCE_EVENT_NAMES.OVERTIME_STATEMENT_APPROVED]: IOvertimeStatementEvent;
	[ATTENDANCE_EVENT_NAMES.OVERTIME_STATEMENT_CANCELLED]: IOvertimeStatementEvent;
	[ATTENDANCE_EVENT_NAMES.OVERTIME_STATEMENT_CORRECTED]: IOvertimeStatementEvent;
}

// ------------------------------------------------------------------ ports other features provide

/** Injection token of {@link IAttendanceApprovals}; unbound, a core request approval asks the resolved approver. */
export const ATTENDANCE_APPROVALS = 'ATTENDANCE_APPROVALS';

export interface IAttendanceApprovalRequest {
	/** The record that waits for the decision, for example `attendance.request`. */
	recordType: 'attendance.request' | 'attendance.overtime_request' | 'attendance.overtime_statement';
	recordId: ID;
	title: string;
	requesterEmployeeId: ID;
	/** The facts the approval rules may test. */
	values: Record<string, unknown>;
}

export interface IAttendanceApprovals {
	/** @returns The approval that was opened, or null when the record needs none. */
	request(request: IAttendanceApprovalRequest, scope: IAttendanceScope): Promise<{ approvalRef: string } | null>;
	withdraw(approvalRef: string, scope: IAttendanceScope): Promise<void>;
}

/** Injection token of {@link IAttendanceCalendarSignals}; unbound, the core appointments answer. */
export const ATTENDANCE_CALENDAR_SIGNALS = 'ATTENDANCE_CALENDAR_SIGNALS';

/** An appointment that keeps the employee away from the office. */
export interface IAttendanceCalendarSignal {
	/** Names the event, and stays the same when it moves. */
	eventKey: string;
	employeeId: ID;
	startsAt: Date;
	endsAt: Date;
}

export interface IAttendanceCalendarSignals {
	/** The events of the employees marked as work away from the office that touch the range. */
	awayFromOffice(
		employeeIds: ID[],
		range: { from: Date; to: Date },
		scope: IAttendanceScope
	): Promise<IAttendanceCalendarSignal[]>;
}
