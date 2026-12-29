import { ActorTypeEnum, IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { IEmployee } from './employee.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IRule } from './rule.model';
import { IOfficialHoliday, ITimeOff, ITimeOffBalance, ITimeOffPolicy } from './time-off.model';

/**
 * Time-off policies: the ledger behind a leave balance, dated policy assignments and the rules that create them,
 * accrual schedules, holiday calendars, block periods and minimum staffing, encashment, compensatory claims and cover
 * proposals.
 *
 * The core time-off module stays the single store of policies, requests, balances and official holidays, so these
 * shapes only add what it lacks. They are read and written while `FEATURE_TIME_OFF_POLICIES` is on for the tenant;
 * with it off, requests and balances are counted by the core module alone.
 *
 * Calendar days travel as `YYYY-MM-DD` strings and times of day as `HH:mm`. Quantities are days or hours, whichever
 * the policy counts in, with at most two decimals; amounts of money are exact decimals.
 */

/** The tenant and organization a call works in. */
export interface ITimeOffScope {
	tenantId: ID;
	organizationId: ID;
}

/** The days from `from` to `to`, both included. */
export interface ITimeOffDayRange {
	from: string;
	to: string;
}

// ------------------------------------------------------------------ enums

/** What a policy counts its entitlement, balances and requests in. */
export enum TimeOffUnitEnum {
	DAYS = 'DAYS',
	HOURS = 'HOURS'
}

/** How much of a day is asked for, or is a holiday. */
export enum DayPortionEnum {
	FULL = 'FULL',
	FIRST_HALF = 'FIRST_HALF',
	SECOND_HALF = 'SECOND_HALF'
}

/** The year an entitlement is granted for. */
export enum EntitlementPeriodEnum {
	/** 1 January to 31 December. */
	CALENDAR_YEAR = 'CALENDAR_YEAR',
	/** The fiscal year of the organization. */
	FISCAL_YEAR = 'FISCAL_YEAR',
	/** From the day the employee started work to the day before its anniversary. */
	ANNIVERSARY_YEAR = 'ANNIVERSARY_YEAR'
}

/** Why a balance moved. */
export enum LedgerEntryKindEnum {
	/** What the balance held when its ledger began. */
	OPENING = 'OPENING',
	GRANT = 'GRANT',
	ACCRUAL = 'ACCRUAL',
	ADJUSTMENT = 'ADJUSTMENT',
	TAKEN = 'TAKEN',
	/** Taken time off given back: a withdrawn, denied or shortened request. */
	RETURNED = 'RETURNED',
	CARRIED_IN = 'CARRIED_IN',
	CARRIED_OUT = 'CARRIED_OUT',
	EXPIRY = 'EXPIRY',
	ENCASHMENT = 'ENCASHMENT',
	COMPENSATORY_EARNED = 'COMPENSATORY_EARNED'
}

/** What put a policy assignment in place. */
export enum TimeOffAssignmentSourceEnum {
	/** Set by a person, and never ended by a rule. */
	MANUAL = 'MANUAL',
	RULE = 'RULE',
	IMPORT = 'IMPORT'
}

/** The day of an accrual period its accrual is granted on. */
export enum AccrualDayEnum {
	PERIOD_START = 'PERIOD_START',
	PERIOD_END = 'PERIOD_END',
	/** The day of the month the employee started work on. */
	JOINING_DAY = 'JOINING_DAY'
}

/** The step a granted quantity is rounded to. */
export enum AccrualRoundingEnum {
	NONE = 'NONE',
	QUARTER = 'QUARTER',
	HALF = 'HALF',
	WHOLE = 'WHOLE'
}

export enum TimeOffAccrualLineStatusEnum {
	PLANNED = 'PLANNED',
	GRANTED = 'GRANTED',
	FAILED = 'FAILED',
	SKIPPED = 'SKIPPED',
	/** Granted before its due date by a person. */
	RELEASED = 'RELEASED'
}

/** What planned an accrual line. */
export enum TimeOffAccrualLineSourceEnum {
	SCHEDULE = 'SCHEDULE',
	RULE = 'RULE',
	MANUAL = 'MANUAL'
}

/** Whom a holiday calendar is assigned to, the least specific first. */
export enum CalendarTargetEnum {
	ORGANIZATION = 'ORGANIZATION',
	BRANCH = 'BRANCH',
	EMPLOYEE = 'EMPLOYEE'
}

/** The kind of a holiday in a calendar. */
export enum HolidayKindEnum {
	PUBLIC = 'PUBLIC',
	COMPANY = 'COMPANY',
	/** A working day unless the employee takes it through an optional-holiday policy. */
	OPTIONAL = 'OPTIONAL'
}

/** What a date is on a holiday calendar. */
export enum WorkingDayKindEnum {
	WORKING_DAY = 'WORKING_DAY',
	REST_DAY = 'REST_DAY',
	HOLIDAY = 'HOLIDAY',
	/** One half of the day is a holiday, the other is worked. */
	HALF_HOLIDAY = 'HALF_HOLIDAY'
}

/** Whether a rule about a request warns or refuses. */
export enum TimeOffEnforcementEnum {
	WARN = 'WARN',
	/** The manager of the team approves as well. */
	MANAGER_APPROVAL = 'MANAGER_APPROVAL',
	REFUSE = 'REFUSE'
}

/** How often employees are told about the coming holidays of their calendar. */
export enum HolidayDigestFrequencyEnum {
	NONE = 'NONE',
	WEEKLY = 'WEEKLY',
	MONTHLY = 'MONTHLY'
}

export enum EncashmentStatusEnum {
	DRAFT = 'DRAFT',
	CONFIRMED = 'CONFIRMED',
	PAID = 'PAID',
	CANCELLED = 'CANCELLED'
}

/** Where the daily amount of an encashment comes from. */
export enum EncashmentRateSourceEnum {
	PAYROLL = 'PAYROLL',
	/** The employee's pay rate times the standard hours of a day. */
	EMPLOYEE_RATE = 'EMPLOYEE_RATE',
	MANUAL = 'MANUAL'
}

export enum CompensatoryClaimStatusEnum {
	DRAFT = 'DRAFT',
	REQUESTED = 'REQUESTED',
	APPROVED = 'APPROVED',
	DENIED = 'DENIED'
}

/** Where the hours of a claimed work day come from. */
export enum CompensatoryClaimDaySourceEnum {
	CLAIM = 'CLAIM',
	TRACKED_TIME = 'TRACKED_TIME',
	ATTENDANCE = 'ATTENDANCE'
}

/** How a cover proposal takes effect once accepted. */
export enum TimeOffCoverModeEnum {
	/** The colleague is added to the task for the time off. */
	ADD_ASSIGNEE = 'ADD_ASSIGNEE',
	REASSIGN = 'REASSIGN'
}

export enum TimeOffCoverProposalStatusEnum {
	PROPOSED = 'PROPOSED',
	ACCEPTED = 'ACCEPTED',
	REJECTED = 'REJECTED'
}

/**
 * The stable codes a request is refused or warned with; the message beside a code may change, the code does not.
 */
export enum TimeOffErrorCode {
	/** The request ends before it starts, or one of its ends is not a date. */
	INVALID_RANGE = 'TIME_OFF_INVALID_RANGE',
	/** The request covers more days than one request is counted for. */
	RANGE_TOO_LONG = 'TIME_OFF_RANGE_TOO_LONG',
	/** A half day is asked for on a day that is a holiday. */
	HALF_DAY_ON_HOLIDAY = 'TIME_OFF_HALF_DAY_ON_HOLIDAY',
	OVERLAP = 'TIME_OFF_OVERLAP',
	INSUFFICIENT_BALANCE = 'TIME_OFF_INSUFFICIENT_BALANCE',
	NOT_ELIGIBLE = 'TIME_OFF_NOT_ELIGIBLE',
	CONSECUTIVE_LIMIT = 'TIME_OFF_CONSECUTIVE_LIMIT',
	BACKDATED = 'TIME_OFF_BACKDATED',
	BLOCKED = 'TIME_OFF_BLOCKED',
	PERIOD_CLOSED = 'TIME_OFF_PERIOD_CLOSED',
	NO_APPROVER = 'TIME_OFF_NO_APPROVER',
	/** Agent employees take no time off. */
	AGENT_EMPLOYEE = 'TIME_OFF_AGENT_EMPLOYEE'
}

// ------------------------------------------------------------------ ledger

/** How an amount came about, one line of the balance screen. */
export interface ITimeOffDerivationStep {
	/** What the step does, for example `prorate`, `round` or `cap`. */
	step: string;
	/** The quantity after the step. */
	amount: number;
	/** The figures the step used, for example the fraction of a period. */
	values?: Record<string, string | number>;
}

/** Why a grant, an accrual, a carry or an expiry has the amount it has. */
export interface ITimeOffDerivation {
	/** The policy rule that applied, for example `accrual.monthly`. */
	rule: string;
	period?: ITimeOffDayRange;
	/** The quantity the steps start from. */
	base: number;
	steps: ITimeOffDerivationStep[];
}

/**
 * One movement of a balance. Entries are only added: a correction is a new entry that names the one it reverses, and
 * the balance equals the sum of its entries.
 */
export interface ITimeOffLedgerEntry extends IBasePerTenantAndOrganizationEntityModel {
	balance?: ITimeOffBalance;
	balanceId: ID;
	/** The employee and the policy of the balance. */
	employeeId: ID;
	policyId: ID;
	kind: LedgerEntryKindEnum;
	/** Positive when the balance grows, negative when it shrinks. */
	amount: number;
	effectiveDate: string;
	/** The kind of record the movement comes from, for example `time_off_request`. */
	sourceType?: string | null;
	sourceId?: ID | null;
	derivation?: ITimeOffDerivation | null;
	/** The entry this one takes back. */
	reversalOfId?: ID | null;
	actorType: ActorTypeEnum;
	actorId?: ID | null;
	/** Writes the movement once, however often it is asked for. */
	idempotencyKey: string;
}

// ------------------------------------------------------------------ assignments

/** An employee under a policy from a day on. */
export interface ITimeOffPolicyAssignment extends IBasePerTenantAndOrganizationEntityModel {
	employee?: IEmployee;
	employeeId: ID;
	policy?: ITimeOffPolicy;
	policyId: ID;
	rule?: ITimeOffAssignmentRule | null;
	/** The rule that created it; none for a manual or an imported one. */
	ruleId?: ID | null;
	startDate: string;
	/** The last day; none while the assignment is open. */
	endDate?: string | null;
	/** The entitlement of this employee where it differs from the policy's. */
	entitlementOverride?: number | null;
	source: TimeOffAssignmentSourceEnum;
}

/** A policy an assignment rule gives, with the entitlement where it differs from the policy's. */
export interface ITimeOffAssignmentRulePolicy {
	policyId: ID;
	entitlementOverride?: number | null;
}

/** Gives policies to the employees its criteria match; the first matching rule by priority decides. */
export interface ITimeOffAssignmentRule extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** The lower one is asked first. */
	priority: number;
	policies: ITimeOffAssignmentRulePolicy[];
	effectiveFrom: string;
	/** The criteria, kept as rows of the platform's rules. */
	rules?: IRule[];
}

// ------------------------------------------------------------------ accrual

/** One accrual of a balance, planned or granted. */
export interface ITimeOffAccrualLine extends IBasePerTenantAndOrganizationEntityModel {
	balance?: ITimeOffBalance;
	balanceId: ID;
	/** The employee and the policy of the balance. */
	employeeId: ID;
	policyId: ID;
	periodFrom: string;
	periodTo: string;
	/** The day the accrual is granted on. */
	dueDate: string;
	amount: number;
	status: TimeOffAccrualLineStatusEnum;
	source: TimeOffAccrualLineSourceEnum;
	failureReason?: string | null;
	/** The ledger entry that granted it. */
	ledgerEntryId?: ID | null;
	/** The scheduled pass that granted or failed it. */
	jobExecutionId?: ID | null;
	/** The run on demand that granted or failed it. */
	operationId?: ID | null;
}

// ------------------------------------------------------------------ holiday calendars

export interface IHolidayCalendar extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** ISO 3166-1 alpha-2. */
	countryCode?: string | null;
	subdivisionCode?: string | null;
	/** `0` for Sunday to `6` for Saturday. */
	weeklyRestDays: number[];
	color?: string | null;
	/** The calendar of the organization where no assignment names one. */
	isDefault: boolean;
	/** The holiday source and list the calendar was imported from. */
	sourceKey?: string | null;
	days?: IHolidayCalendarDay[];
}

/** An official holiday in a calendar. */
export interface IHolidayCalendarDay extends IBasePerTenantAndOrganizationEntityModel {
	calendarId: ID;
	officialHoliday?: IOfficialHoliday;
	officialHolidayId: ID;
	kind: HolidayKindEnum;
	isHalfDay: boolean;
	/** The half that is off; none for a whole day. */
	halfDayPortion?: DayPortionEnum | null;
}

export interface IHolidayCalendarAssignment extends IBasePerTenantAndOrganizationEntityModel {
	calendarId: ID;
	targetType: CalendarTargetEnum;
	/** The organization, branch or employee the calendar applies to. */
	targetId: ID;
	/** It applies until the next assignment of the same target. */
	effectiveFrom: string;
}

/** What one day is for an employee, a branch or the organization. */
export interface IWorkingCalendarDay {
	date: string;
	kind: WorkingDayKindEnum;
	/** The half that is a holiday, on a half holiday. */
	holidayPortion?: DayPortionEnum | null;
	/** How much of a working day the day is: 1, 0.5 or 0. */
	workingDay: number;
	/** The calendar that decided it; none where the organization has no calendar and today's rule applies. */
	calendarId: ID | null;
}

// ------------------------------------------------------------------ block periods and minimum staffing

/** Dates on which time off needs one of the allowed approvers. */
export interface ITimeOffBlockPeriod extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	reason?: string | null;
	startDate: string;
	endDate: string;
	/** Only these days of the week, `0` for Sunday to `6` for Saturday; every day when empty. */
	weekdays?: number[] | null;
	/** Only requests of these policies; of every policy when empty. */
	policyIds?: ID[] | null;
	allowedApproverIds?: ID[] | null;
}

/** How many people of a team or a department are present on a working day. */
export interface ITimeOffCoverageRule extends IBasePerTenantAndOrganizationEntityModel {
	organizationTeamId?: ID | null;
	organizationDepartmentId?: ID | null;
	minimumCount?: number | null;
	/** The share of the members, from 0 to 1. */
	minimumShare?: number | null;
	enforcement: TimeOffEnforcementEnum;
}

// ------------------------------------------------------------------ encashment

/** Days of a balance turned into pay. */
export interface ITimeOffEncashment extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	employeeId: ID;
	policyId: ID;
	balanceId: ID;
	days: number;
	dailyAmount: DecimalString;
	amount: DecimalString;
	currency: CurrencyCode;
	rateSource: EncashmentRateSourceEnum;
	status: EncashmentStatusEnum;
	/** Drafted at the end of an entitlement period rather than by a person. */
	isAutomatic: boolean;
	payoutRef?: string | null;
	ledgerEntryId?: ID | null;
	version: number;
}

// ------------------------------------------------------------------ compensatory time off

/** Work on rest days and holidays turned into time off. */
export interface ICompensatoryClaim extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	policyId: ID;
	trackedHours: number;
	hoursClaimed: number;
	daysGranted?: number | null;
	status: CompensatoryClaimStatusEnum;
	/** Drafted from tracked time rather than by the employee. */
	isProposed: boolean;
	approvalRequestId?: ID | null;
	ledgerEntryId?: ID | null;
	expiresOn?: string | null;
	version: number;
	days?: ICompensatoryClaimDay[];
}

/** A work day of a claim. A day is credited at most once, whatever the source. */
export interface ICompensatoryClaimDay extends IBasePerTenantAndOrganizationEntityModel {
	claimId: ID;
	employeeId: ID;
	workDate: string;
	hours: number;
	source: CompensatoryClaimDaySourceEnum;
	/** The record of the source the hours come from. */
	sourceKey?: string | null;
}

// ------------------------------------------------------------------ cover

/** A colleague proposed to cover a task during a time off. */
export interface ITimeOffCoverProposal extends IBasePerTenantAndOrganizationEntityModel {
	timeOffRequest?: ITimeOff;
	timeOffRequestId: ID;
	taskId: ID;
	proposedEmployeeId: ID;
	/** Why this colleague: skills held, planned load and membership. */
	reasons?: JsonData | null;
	handoverNote?: string | null;
	mode: TimeOffCoverModeEnum;
	status: TimeOffCoverProposalStatusEnum;
	decidedById?: ID | null;
	/** The day a colleague added for the time off is removed again. */
	revertAt?: string | null;
}

// ------------------------------------------------------------------ requests and their preview

/** What an employee asks for. */
export interface ITimeOffRequestDraft {
	/** The request, when it exists already. */
	id?: ID;
	policyId: ID;
	employeeIds: ID[];
	start: Date | string;
	end: Date | string;
	/** How much of the first day; the whole of it unless given. */
	startPortion?: DayPortionEnum | null;
	/** How much of the last day; the whole of it unless given. */
	endPortion?: DayPortionEnum | null;
	/** `HOURS` when `start` and `end` carry times of day rather than whole days. */
	durationUnit?: TimeOffUnitEnum | null;
	/** The entry was filed as a holiday. */
	isHoliday?: boolean;
}

/** One day of a request and what it takes. */
export interface ITimeOffCountedDay extends IWorkingCalendarDay {
	/** How much of the day is asked for. A request for hours names the whole day and counts its hours. */
	portion: DayPortionEnum;
	/** Working hours of the day the request covers. */
	hours: number;
	/** What the day takes, in the unit of the policy. The rounded days add up to the total. */
	amount: number;
}

/** What a request takes from one entitlement period. */
export interface ITimeOffPeriodCharge {
	periodStart: string;
	periodEnd: string;
	/** The year the balance of the period is kept under: the one it starts in. */
	year: number;
	amount: number;
}

export interface ITimeOffDuration {
	unit: TimeOffUnitEnum;
	/** The sum of the periods. */
	total: number;
	periods: ITimeOffPeriodCharge[];
	days: ITimeOffCountedDay[];
}

/** A rule a request breaks. */
export interface ITimeOffRequestIssue {
	code: TimeOffErrorCode;
	message: string;
	/** The day it is about, where there is one. */
	date?: string;
	/** The figures behind it, such as the shortfall. */
	values?: Record<string, string | number>;
}

/** Something a request collides with: a task due, a sprint, a deadline, an appointment or a colleague off. */
export interface ITimeOffCollision {
	recordType: string;
	recordId: ID;
	title: string;
	date?: string | null;
}

/** What a balance holds after a request, per entitlement period. */
export interface ITimeOffBalancePreview extends ITimeOffPeriodCharge {
	/** None while the employee has no balance for the period. */
	balanceId: ID | null;
	/** Remaining less pending and less the days offered for encashment. */
	available: number;
	availableAfter: number;
	/** What the balance holds on the first day of the request, planned accruals and expiries included. */
	projected?: number;
}

/** What a request would do, before anything is saved. */
export interface ITimeOffRequestPreview {
	employeeId: ID;
	duration: ITimeOffDuration;
	balances: ITimeOffBalancePreview[];
	approverEmployeeId: ID | null;
	refusals: ITimeOffRequestIssue[];
	warnings: ITimeOffRequestIssue[];
	collisions: ITimeOffCollision[];
}

/** A balance as the balance screen shows it. */
export interface ITimeOffBalanceView {
	balanceId: ID;
	employeeId: ID;
	policyId: ID;
	unit: TimeOffUnitEnum;
	periodStart: string;
	periodEnd: string;
	granted: number;
	carriedForward: number;
	taken: number;
	pending: number;
	expired: number;
	encashed: number;
	carriedOut: number;
	remaining: number;
	available: number;
	carriedExpiresOn: string | null;
}

// ------------------------------------------------------------------ hooks of the core time-off module

/**
 * The database transaction the core module runs in: the entity manager of the ORM the installation uses. Everything a
 * hook reads and writes goes through it, so a refusal or an error rolls back the whole decision.
 */
export type TimeOffTransaction = unknown;

/** Injection token of {@link ITimeOffChargeCalculator}; unbound, the core module counts working days per year. */
export const TIME_OFF_CHARGE_CALCULATOR = 'TIME_OFF_CHARGE_CALCULATOR';

/** What one employee's balance of one entitlement period is charged with. */
export interface ITimeOffEmployeeCharge extends ITimeOffPeriodCharge {
	employeeId: ID;
}

export interface ITimeOffChargeCalculator {
	/** @returns What the request takes per employee and period, or null to leave the count to the core module. */
	charge(
		request: ITimeOffRequestDraft,
		scope: ITimeOffScope,
		transaction: TimeOffTransaction
	): Promise<ITimeOffEmployeeCharge[] | null>;
}

/** Injection token of {@link ITimeOffLedgerWriter}; unbound, a balance moves without a ledger. */
export const TIME_OFF_LEDGER_WRITER = 'TIME_OFF_LEDGER_WRITER';

/** A movement of a balance the core module makes. */
export type ITimeOffBalanceMove = Omit<ITimeOffLedgerEntry, keyof IBasePerTenantAndOrganizationEntityModel | 'balance'>;

export interface ITimeOffLedgerWriter {
	/** @returns False when the ledger is off for the tenant and nothing was written. */
	write(moves: ITimeOffBalanceMove[], scope: ITimeOffScope, transaction: TimeOffTransaction): Promise<boolean>;
}

/** Injection token of {@link ITimeOffRequestRules}; unbound, the core module checks a request as it always has. */
export const TIME_OFF_REQUEST_RULES = 'TIME_OFF_REQUEST_RULES';

/** What happens to the request the rules are asked about. */
export type TimeOffRequestAction = 'create' | 'update' | 'approve' | 'deny' | 'withdraw';

/** What the rules say about a request. The core module refuses it when there is a refusal, and saves the rest. */
export interface ITimeOffRequestVerdict {
	refusals: ITimeOffRequestIssue[];
	warnings: ITimeOffRequestIssue[];
	collisions?: ITimeOffCollision[];
}

export interface ITimeOffRequestRules {
	/** @returns The verdict, or null when the rules are off for the tenant. */
	check(
		request: ITimeOffRequestDraft,
		action: TimeOffRequestAction,
		scope: ITimeOffScope,
		transaction: TimeOffTransaction
	): Promise<ITimeOffRequestVerdict | null>;
}

// ------------------------------------------------------------------ ports this feature provides

/** Whose calendar is asked for: the employee, else the branch, else the organization of the scope. */
export interface ITimeOffCalendarSubject {
	employeeId?: ID;
	branchId?: ID;
}

/** Injection token of {@link ITimeOffWorkingCalendar}. */
export const TIME_OFF_WORKING_CALENDAR = 'TIME_OFF_WORKING_CALENDAR';

export interface ITimeOffWorkingCalendar {
	days(
		subject: ITimeOffCalendarSubject,
		range: ITimeOffDayRange,
		scope: ITimeOffScope
	): Promise<IWorkingCalendarDay[]>;
	/** A half holiday counts as half a working day. */
	countWorkingDays(subject: ITimeOffCalendarSubject, range: ITimeOffDayRange, scope: ITimeOffScope): Promise<number>;
}

/** Injection token of {@link ITimeOffPayrollFeed}. */
export const TIME_OFF_PAYROLL_FEED = 'TIME_OFF_PAYROLL_FEED';

/** Approved time off that changes the pay of an employee in a pay period. */
export interface ITimeOffPayrollFeedRow {
	timeOffRequestId: ID;
	employeeId: ID;
	policyId: ID;
	unit: TimeOffUnitEnum;
	/** What of the request falls in the period. */
	quantity: number;
	/** The part of the pay that is kept: 0 for unpaid time off. */
	payFraction: number;
	range: ITimeOffDayRange;
}

export interface ITimeOffPayrollFeed {
	/** The approved unpaid and partly paid time off between the dates; of every employee unless some are named. */
	rows(range: ITimeOffDayRange, scope: ITimeOffScope, employeeIds?: ID[]): Promise<ITimeOffPayrollFeedRow[]>;
}

/** Injection token of {@link ITimeOffAvailability}. */
export const TIME_OFF_AVAILABILITY = 'TIME_OFF_AVAILABILITY';

/** A day an employee is off. It never says why. */
export interface ITimeOffAbsence {
	employeeId: ID;
	date: string;
	portion: DayPortionEnum;
	/** Asked for and not decided yet. */
	pending: boolean;
}

export interface ITimeOffAvailability {
	absences(employeeIds: ID[], range: ITimeOffDayRange, scope: ITimeOffScope): Promise<ITimeOffAbsence[]>;
}

/** Injection token of {@link ITimeOffCompensatoryIntake}. */
export const TIME_OFF_COMPENSATORY_INTAKE = 'TIME_OFF_COMPENSATORY_INTAKE';

/** Overtime an employee takes as time off. */
export interface ITimeOffCompensatoryCredit {
	employeeId: ID;
	workDate: string;
	hours: number;
	/** The record of the source the hours come from. */
	sourceKey: string;
}

export interface ITimeOffCompensatoryIntake {
	/** @returns The ledger entry, or null when the work day was credited before. */
	credit(credit: ITimeOffCompensatoryCredit, scope: ITimeOffScope): Promise<{ ledgerEntryId: ID } | null>;
}

// ------------------------------------------------------------------ ports other features provide

/** Injection token of {@link ITimeOffApprovals}; unbound, the core request approval asks the resolved approver. */
export const TIME_OFF_APPROVALS = 'TIME_OFF_APPROVALS';

export interface ITimeOffApprovalRequest {
	/** The record that waits for the decision, for example `time_off.compensatory_claim`. */
	recordType: string;
	recordId: ID;
	title: string;
	requesterEmployeeId?: ID;
	values: Record<string, unknown>;
}

export interface ITimeOffApprovals {
	/** @returns The approval that was opened, or null when none is needed for the record. */
	request(request: ITimeOffApprovalRequest, scope: ITimeOffScope): Promise<{ approvalRequestId: ID } | null>;
	withdraw(approvalRequestId: ID, scope: ITimeOffScope): Promise<void>;
}

/** Injection token of {@link ITimeOffPayPeriodLock}; unbound, no pay period is locked. */
export const TIME_OFF_PAY_PERIOD_LOCK = 'TIME_OFF_PAY_PERIOD_LOCK';

export interface ITimeOffPayPeriodLock {
	/** @returns The first closed pay period the range touches, where the organization locks them; null otherwise. */
	lockedPeriod(
		employeeId: ID,
		range: ITimeOffDayRange,
		scope: ITimeOffScope
	): Promise<(ITimeOffDayRange & { name: string }) | null>;
}

/** Injection token of {@link ITimeOffDailyRate}; unbound, the pay rate of the employee times the standard hours. */
export const TIME_OFF_DAILY_RATE = 'TIME_OFF_DAILY_RATE';

export interface ITimeOffDailyRateAnswer {
	amount: DecimalString;
	currency: CurrencyCode;
}

export interface ITimeOffDailyRate {
	/** @returns The value of one day of the employee on the date, or null when payroll knows none. */
	dailyRate(employeeId: ID, on: string, scope: ITimeOffScope): Promise<ITimeOffDailyRateAnswer | null>;
}

/** Injection token of {@link ITimeOffAttendance}; unbound, the standard hours of the organization apply. */
export const TIME_OFF_ATTENDANCE = 'TIME_OFF_ATTENDANCE';

/** Hours of work of a day. An end at or before its start falls on the next day. */
export interface IWorkingHoursWindow {
	from: string;
	to: string;
}

export interface ITimeOffAttendance {
	/** The days between the dates the employee is marked present on. */
	presentDays(employeeId: ID, range: ITimeOffDayRange, scope: ITimeOffScope): Promise<string[]>;
	/** The shift hours of the employee by day; a day without a shift is left out. */
	shiftHours(
		employeeId: ID,
		range: ITimeOffDayRange,
		scope: ITimeOffScope
	): Promise<Record<string, IWorkingHoursWindow[]>>;
}

/** Injection token of {@link ITimeOffHolidaySource}; several features may bind one. */
export const TIME_OFF_HOLIDAY_SOURCE = 'TIME_OFF_HOLIDAY_SOURCE';

/** A holiday a source offers for import. */
export interface ITimeOffSourcedHoliday {
	name: string;
	date: string;
	endDate?: string | null;
	kind: HolidayKindEnum;
	/** The half that is off; none for a whole day. */
	halfDayPortion?: DayPortionEnum | null;
	countryCode?: string | null;
	subdivisionCode?: string | null;
}

export interface ITimeOffHolidaySource {
	key: string;
	labelKey: string;
	/** The countries the source has holidays of; any country when empty. */
	countryCodes: string[];
	holidays(
		query: { countryCode: string; subdivisionCode?: string | null; years: number[] },
		scope: ITimeOffScope
	): Promise<ITimeOffSourcedHoliday[]>;
}

// ------------------------------------------------------------------ events

export const TIME_OFF_EVENT_NAMES = {
	REQUEST_SUBMITTED: 'time_off.request.submitted',
	REQUEST_APPROVED: 'time_off.request.approved',
	REQUEST_DENIED: 'time_off.request.denied',
	REQUEST_WITHDRAWN: 'time_off.request.withdrawn',
	REQUEST_SHORTENED: 'time_off.request.shortened',
	BALANCE_CHANGED: 'time_off.balance.changed',
	ACCRUAL_RUN_COMPLETED: 'time_off.accrual.run_completed',
	ENCASHMENT_CONFIRMED: 'document.time_off_encashment.confirmed',
	ENCASHMENT_CANCELLED: 'document.time_off_encashment.cancelled',
	COMPENSATORY_GRANTED: 'time_off.compensatory.granted',
	CALENDAR_CHANGED: 'time_off.calendar.changed'
} as const;

export type TimeOffEventName = (typeof TIME_OFF_EVENT_NAMES)[keyof typeof TIME_OFF_EVENT_NAMES];

/** What the events of a request say about one of its employees. */
export interface ITimeOffRequestEventEmployee {
	employeeId: ID;
	/** The days that take something, with their portions. */
	days: Array<Pick<ITimeOffCountedDay, 'date' | 'portion' | 'amount'>>;
	periods: ITimeOffPeriodCharge[];
}

/** Never the reason of a request nor its attachment: they are read with the permission. */
export interface ITimeOffRequestEvent {
	timeOffRequestId: ID;
	policyId: ID;
	unit: TimeOffUnitEnum;
	/** The part of the pay that is kept: 1 for paid time off, 0 for unpaid. */
	payFraction: number;
	employees: ITimeOffRequestEventEmployee[];
}

export interface ITimeOffBalanceChangedEvent {
	balanceId: ID;
	employeeId: ID;
	policyId: ID;
	ledgerEntryId: ID;
	kind: LedgerEntryKindEnum;
	amount: number;
}

export interface ITimeOffAccrualRunCompletedEvent {
	/** Which pass ended. */
	run: 'accrual' | 'period-roll' | 'expiry';
	/** The scheduled pass, or the run on demand. */
	jobExecutionId: ID | null;
	operationId: ID | null;
	granted: number;
	skipped: number;
	failed: number;
}

export interface ITimeOffEncashmentEvent {
	encashmentId: ID;
	employeeId: ID;
	policyId: ID;
	days: number;
	amount: DecimalString;
	currency: CurrencyCode;
}

export interface ITimeOffCompensatoryGrantedEvent {
	/** None when attendance credited the work day without a claim. */
	claimId: ID | null;
	employeeId: ID;
	policyId: ID;
	ledgerEntryId: ID;
	daysGranted: number;
	expiresOn: string | null;
}

export interface ITimeOffCalendarChangedEvent {
	calendarId: ID;
	/** The first and last day whose kind may have changed. */
	range: ITimeOffDayRange;
}

/** The payload of each event of this feature. */
export interface ITimeOffEventPayloads {
	[TIME_OFF_EVENT_NAMES.REQUEST_SUBMITTED]: ITimeOffRequestEvent;
	[TIME_OFF_EVENT_NAMES.REQUEST_APPROVED]: ITimeOffRequestEvent;
	[TIME_OFF_EVENT_NAMES.REQUEST_DENIED]: ITimeOffRequestEvent;
	[TIME_OFF_EVENT_NAMES.REQUEST_WITHDRAWN]: ITimeOffRequestEvent;
	[TIME_OFF_EVENT_NAMES.REQUEST_SHORTENED]: ITimeOffRequestEvent;
	[TIME_OFF_EVENT_NAMES.BALANCE_CHANGED]: ITimeOffBalanceChangedEvent;
	[TIME_OFF_EVENT_NAMES.ACCRUAL_RUN_COMPLETED]: ITimeOffAccrualRunCompletedEvent;
	[TIME_OFF_EVENT_NAMES.ENCASHMENT_CONFIRMED]: ITimeOffEncashmentEvent;
	[TIME_OFF_EVENT_NAMES.ENCASHMENT_CANCELLED]: ITimeOffEncashmentEvent;
	[TIME_OFF_EVENT_NAMES.COMPENSATORY_GRANTED]: ITimeOffCompensatoryGrantedEvent;
	[TIME_OFF_EVENT_NAMES.CALENDAR_CHANGED]: ITimeOffCalendarChangedEvent;
}
