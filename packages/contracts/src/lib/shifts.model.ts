import { AttendanceHalfStatusEnum } from './attendance.model';
import { ActorTypeEnum, IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';

/**
 * Shifts: the templates of a working day and their versions, repeating patterns, the assignments of employees,
 * requests for another shift, open shifts and trades, the working-time rules they are checked against, the people
 * needed per location, skill and time, and proposed rosters.
 *
 * Availability slots and weekly availability keep their own records and are read from there.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings, times of a day as `HH:mm` and instants as `Date`; durations are whole
 * minutes; amounts are exact decimals.
 */

// ------------------------------------------------------------------ enums

/** How the check-ins of a shift are put in pairs. */
export enum ShiftPairingEnum {
	/** The first is an in, the second an out, and so on, whatever their direction says. */
	ALTERNATE = 'ALTERNATE',
	/** An in goes with the out that follows it. */
	BY_DIRECTION = 'BY_DIRECTION'
}

/** What the pairs of a shift are summed to. */
export enum ShiftSummingEnum {
	/** From the start of the first pair to the end of the last one, less the breaks. */
	FIRST_LAST = 'FIRST_LAST',
	/** Each pair on its own: the time between two pairs is a break. */
	PAIRS = 'PAIRS'
}

export enum ShiftAssignmentStatusEnum {
	ACTIVE = 'ACTIVE',
	INACTIVE = 'INACTIVE'
}

/** What created an assignment. */
export enum ShiftAssignmentSourceEnum {
	MANUAL = 'MANUAL',
	PATTERN = 'PATTERN',
	REQUEST = 'REQUEST',
	OPEN_SHIFT = 'OPEN_SHIFT',
	TRADE = 'TRADE',
	PROPOSAL = 'PROPOSAL',
	IMPORT = 'IMPORT',
	/** An approved remote or off-site request that named a shift. */
	ATTENDANCE_REQUEST = 'ATTENDANCE_REQUEST'
}

/** Whether employees see an assignment. */
export enum ShiftPublishStateEnum {
	DRAFT = 'DRAFT',
	PUBLISHED = 'PUBLISHED'
}

export enum ShiftPatternAssignmentStateEnum {
	ACTIVE = 'ACTIVE',
	ENDED = 'ENDED'
}

export enum ShiftRequestStateEnum {
	DRAFT = 'DRAFT',
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	CANCELLED = 'CANCELLED'
}

/** How an open shift finds its people. */
export enum OpenShiftPickModeEnum {
	FIRST_COME = 'FIRST_COME',
	MANAGER_PICKS = 'MANAGER_PICKS'
}

export enum OpenShiftStateEnum {
	OPEN = 'OPEN',
	FILLED = 'FILLED',
	CLOSED = 'CLOSED',
	CANCELLED = 'CANCELLED'
}

export enum ShiftTradeKindEnum {
	/** Somebody takes an open shift. */
	PICKUP = 'PICKUP',
	/** Somebody gives a shift away. */
	OFFER = 'OFFER',
	/** Two people exchange their shifts. */
	SWAP = 'SWAP'
}

export enum ShiftTradeStateEnum {
	PROPOSED = 'PROPOSED',
	/** The colleague agreed. */
	ACCEPTED = 'ACCEPTED',
	/** The manager decides. */
	PENDING_APPROVAL = 'PENDING_APPROVAL',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	WITHDRAWN = 'WITHDRAWN',
	EXPIRED = 'EXPIRED'
}

export enum WorkingTimeRuleKindEnum {
	MAX_DAILY_HOURS = 'MAX_DAILY_HOURS',
	/** Averaged over the reference weeks of the rule, when it names some. */
	MAX_WEEKLY_HOURS = 'MAX_WEEKLY_HOURS',
	MIN_REST_BETWEEN_SHIFTS = 'MIN_REST_BETWEEN_SHIFTS',
	MAX_CONSECUTIVE_DAYS = 'MAX_CONSECUTIVE_DAYS',
	MAX_NIGHT_SHIFTS_PER_WEEK = 'MAX_NIGHT_SHIFTS_PER_WEEK',
	MIN_WEEKLY_REST = 'MIN_WEEKLY_REST',
	/** The weekly limit of each employee. */
	CONTRACTED_WEEKLY_HOURS = 'CONTRACTED_WEEKLY_HOURS'
}

/** Whom a working-time rule holds for. */
export enum WorkingTimeRuleScopeEnum {
	ORGANIZATION = 'ORGANIZATION',
	BRANCH = 'BRANCH',
	GROUP = 'GROUP'
}

export enum WorkingTimeRuleEnforcementEnum {
	WARN = 'WARN',
	/** Refused, unless a publisher of rosters overrides it with a reason. */
	BLOCK = 'BLOCK'
}

/** Where a coverage target comes from. */
export enum CoverageTargetSourceEnum {
	MANUAL = 'MANUAL',
	/** An accepted forecast. */
	FORECAST = 'FORECAST'
}

export enum RosterProposalStateEnum {
	READY = 'READY',
	PARTLY_ACCEPTED = 'PARTLY_ACCEPTED',
	ACCEPTED = 'ACCEPTED',
	DISCARDED = 'DISCARDED'
}

export enum RosterProposalRowStateEnum {
	PROPOSED = 'PROPOSED',
	ACCEPTED = 'ACCEPTED',
	DISCARDED = 'DISCARDED'
}

export enum RosterActionKindEnum {
	INSERT = 'INSERT',
	MOVE = 'MOVE',
	SWAP = 'SWAP',
	COPY = 'COPY',
	/** Ends a longer assignment at a date and continues it as another one. */
	SPLIT = 'SPLIT',
	EDIT = 'EDIT',
	DELETE = 'DELETE'
}

/** The stable codes a refused shift action answers with. */
export enum ShiftErrorCode {
	/** A shift that starts and ends at the same time, lasts a day or more with its windows, or is all break. */
	SHIFT_TEMPLATE_INVALID = 'SHIFT_TEMPLATE_INVALID',
	SHIFT_OVERLAP = 'SHIFT_OVERLAP',
	/** A blocking working-time rule. */
	SHIFT_RULE_BLOCKED = 'SHIFT_RULE_BLOCKED',
	/** Check-ins or attendance days are linked to the assignment: it can be ended, not deleted. */
	SHIFT_LINKED_ATTENDANCE = 'SHIFT_LINKED_ATTENDANCE'
}

// ------------------------------------------------------------------ limits

export const SHIFT_LIMITS = {
	/** Weeks a pattern repeats over. */
	minPatternWeeks: 1,
	maxPatternWeeks: 8,
	/** A shift with its check-in and check-out windows stays below a day. */
	maxShiftMinutes: 24 * 60,
	/** Draft actions of a planner that can be undone. */
	undoDepth: 20,
	/** The length of a slot of coverage and demand. */
	coverageSlotMinutes: 30,
	/** The weeks nights, weekends and holidays are balanced over. */
	fairnessWeeks: 8
} as const;

// ------------------------------------------------------------------ scope

/** The organization of a tenant a call is about. */
export interface IShiftsScope {
	tenantId: ID;
	organizationId: ID;
}

/** The calendar days from `from` to `to`, both included. */
export interface IShiftDateRange {
	from: string;
	to: string;
}

// ------------------------------------------------------------------ settings

/** The shift rules of an organization. */
export interface IShiftSettings {
	/** How many weeks ahead assignments are created from patterns. */
	patternHorizonWeeks: number;
	/** The labor cost a trade may add, in the organization's currency, and still be approved on its own. */
	autoApproveCostLimit: DecimalString;
	/** That limit for the locations that have one of their own. */
	autoApproveCostLimitByLocation: Record<ID, DecimalString>;
}

// ------------------------------------------------------------------ templates

/** How a shift is read against the check-ins of a day. */
export interface IShiftRules {
	unpaidBreakMinutes: number;
	/** How late somebody may come, and how early leave, before it is recorded. */
	lateGraceMinutes: number;
	earlyGraceMinutes: number;
	pairing: ShiftPairingEnum;
	summing: ShiftSummingEnum;
	/** None is the organization's threshold; 0 asks for no minimum. */
	fullDayMinutes?: number | null;
	halfDayMinutes?: number | null;
	overtimeAllowed: boolean;
	/** The night period, `HH:mm`; an end before the start is on the next day. */
	nightStart?: string | null;
	nightEnd?: string | null;
	/** Off: work on a holiday or a rest day is left for a person to look at. */
	holidayProcessing: boolean;
}

/** A named working day. Its times and rules are in its versions. */
export interface IShiftTemplate extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** Unique in the organization. */
	code: string;
	color?: string | null;
	/** Used for the employees and dates no assignment covers. */
	isDefault: boolean;
	isActive: boolean;
	versions?: IShiftTemplateVersion[];
}

/** The times and rules of a template from a date on. Days built earlier keep the version they were built with. */
export interface IShiftTemplateVersion extends IBasePerTenantAndOrganizationEntityModel, IShiftRules {
	templateId: ID;
	effectiveFrom: string;
	/** `HH:mm`; an end before the start is on the next day. */
	startTime: string;
	endTime: string;
	/** How long before the start, and after the end, a check-in belongs to the shift. */
	earlyWindowMinutes: number;
	lateWindowMinutes: number;
	/** Check-ins must say whether they are in or out, those of the timer excepted. */
	directionRequired: boolean;
	overtimeTypeId?: ID | null;
	requiredSkillIds?: ID[] | null;
	locationId?: ID | null;
	holidayCalendarId?: ID | null;
}

type ShiftTemplateVersionFields = Omit<
	IShiftTemplateVersion,
	keyof IBasePerTenantAndOrganizationEntityModel | 'templateId'
>;

/** What a new version states; a member left out keeps the value of the version before it, or its default. */
export type IShiftTemplateVersionInput = Pick<ShiftTemplateVersionFields, 'effectiveFrom' | 'startTime' | 'endTime'> &
	Partial<ShiftTemplateVersionFields>;

export type IShiftTemplateInput = Pick<IShiftTemplate, 'name' | 'code'> &
	Partial<Pick<IShiftTemplate, 'color' | 'isDefault' | 'isActive'>> & {
		/** The first version of a new template. */
		version?: IShiftTemplateVersionInput;
	};

/** The shifts an employee likes. They are wishes, never limits: availability is kept elsewhere. */
export interface IShiftPreferences {
	templateIds?: ID[];
	locationIds?: ID[];
}

export interface IEmployeeShiftProfile extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	/** Used for the dates no assignment covers, before the default template of the organization. */
	defaultTemplateId?: ID | null;
	preferences?: IShiftPreferences | null;
}

// ------------------------------------------------------------------ patterns and assignments

/** One day of a pattern: a template, or none for a day of rest. */
export interface IShiftPatternDay {
	/** From 1, the first week. */
	week: number;
	/** ISO weekday, 1 is Monday. */
	weekday: number;
	templateId: ID | null;
}

export interface IShiftPattern extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	weeks: number;
	days: IShiftPatternDay[];
}

/** An employee who follows a pattern from a date on. */
export interface IShiftPatternAssignment extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	patternId: ID;
	startDate: string;
	endDate?: string | null;
	/** The week of the pattern the start date is in. */
	startWeek: number;
	/** The last date assignments were generated for. */
	generatedThrough?: string | null;
	state: ShiftPatternAssignmentStateEnum;
}

/** Who works which template, where, from when to when. */
export interface IShiftAssignment extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	templateId: ID;
	template?: IShiftTemplate;
	startDate: string;
	/** None is an open end. */
	endDate?: string | null;
	status: ShiftAssignmentStatusEnum;
	locationId?: ID | null;
	overtimeTypeId?: ID | null;
	source: ShiftAssignmentSourceEnum;
	sourceRef?: string | null;
	publishState: ShiftPublishStateEnum;
	publishedAt?: Date | null;
	version: number;
}

export type IShiftAssignmentInput = Pick<
	IShiftAssignment,
	'employeeId' | 'templateId' | 'startDate' | 'endDate' | 'locationId' | 'overtimeTypeId'
> &
	Partial<Pick<IShiftAssignment, 'status'>>;

/** Assigns a template, or a pattern, to several employees; a preview writes nothing. */
export interface IShiftBulkAssignInput extends IShiftDateRange {
	employeeIds: ID[];
	templateId?: ID;
	patternId?: ID;
	startWeek?: number;
	locationId?: ID;
	preview?: boolean;
}

export interface IShiftBulkResult {
	employeeId: ID;
	assigned: boolean;
	assignmentIds: ID[];
	violations: IWorkingTimeViolation[];
	/** Why nothing was assigned. */
	code?: ShiftErrorCode | string;
	message?: string;
}

/** The shift of an employee on a date, with its actual start and end. */
export interface IResolvedShift extends IShiftRules {
	employeeId: ID;
	/** The date the shift starts on, in its zone. */
	date: string;
	templateId: ID;
	templateVersionId: ID;
	templateName: string;
	/** None when the shift comes from a default template. */
	assignmentId: ID | null;
	startsAt: Date;
	endsAt: Date;
	/** From when to when a check-in belongs to the shift. */
	windowStartsAt: Date;
	windowEndsAt: Date;
	/** The IANA zone the times of the template are read in. */
	timeZone: string;
	locationId: ID | null;
	overtimeTypeId: ID | null;
	directionRequired: boolean;
}

/** An employee who asks for another template for some dates. */
export interface IShiftRequest extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	employeeId: ID;
	templateId: ID;
	fromDate: string;
	toDate: string;
	reason?: string | null;
	state: ShiftRequestStateEnum;
	approverEmployeeId?: ID | null;
	approvalRef?: string | null;
	createdAssignmentIds?: ID[] | null;
	version: number;
}

export type IShiftRequestInput = Pick<IShiftRequest, 'employeeId' | 'templateId' | 'fromDate' | 'toDate' | 'reason'>;

// ------------------------------------------------------------------ open shifts and trades

export interface IOpenShift extends IBasePerTenantAndOrganizationEntityModel {
	templateId: ID;
	date: string;
	locationId?: ID | null;
	requiredSkillIds?: ID[] | null;
	headcount: number;
	filled: number;
	/** Only the members of the group are asked. */
	eligibleGroupId?: ID | null;
	closesAt?: Date | null;
	pickMode: OpenShiftPickModeEnum;
	state: OpenShiftStateEnum;
	version: number;
}

export type IOpenShiftInput = Pick<
	IOpenShift,
	'templateId' | 'date' | 'locationId' | 'requiredSkillIds' | 'headcount' | 'eligibleGroupId' | 'closesAt'
> &
	Partial<Pick<IOpenShift, 'pickMode'>>;

/** What was checked before a trade was offered or approved. */
export interface IShiftTradeChecks {
	holdsSkills: boolean;
	isAvailable: boolean;
	hasNoTimeOff: boolean;
	hasNoOverlap: boolean;
	violations: IWorkingTimeViolation[];
	/** What the trade adds; a trade that adds nothing is approved on its own. */
	addedOvertimeMinutes: number;
	addedCost?: DecimalString | null;
	currency?: CurrencyCode | null;
}

export interface IShiftTrade extends IBasePerTenantAndOrganizationEntityModel {
	kind: ShiftTradeKindEnum;
	openShiftId?: ID | null;
	fromAssignmentId?: ID | null;
	toAssignmentId?: ID | null;
	fromEmployeeId?: ID | null;
	toEmployeeId?: ID | null;
	/** The colleagues an offer is made to; none offers it to everyone who may take it. */
	targetEmployeeIds?: ID[] | null;
	state: ShiftTradeStateEnum;
	checks?: IShiftTradeChecks | null;
	approvalRef?: string | null;
	decidedById?: ID | null;
}

export interface IShiftTradeInput {
	kind: ShiftTradeKindEnum;
	openShiftId?: ID;
	fromAssignmentId?: ID;
	toAssignmentId?: ID;
	targetEmployeeIds?: ID[];
	preview?: boolean;
}

// ------------------------------------------------------------------ working-time rules

export interface IWorkingTimeRule extends IBasePerTenantAndOrganizationEntityModel {
	scope: WorkingTimeRuleScopeEnum;
	/** The branch or the group of the scope. */
	scopeId?: ID | null;
	kind: WorkingTimeRuleKindEnum;
	/** Hours, days or shifts, as the kind counts; none on weekly hours reads each employee's weekly limit. */
	value?: number | null;
	referenceWeeks?: number | null;
	enforcement: WorkingTimeRuleEnforcementEnum;
}

/** A rule a change would break, with its numbers. */
export interface IWorkingTimeViolation {
	ruleId?: ID;
	kind: WorkingTimeRuleKindEnum;
	enforcement: WorkingTimeRuleEnforcementEnum;
	employeeId: ID;
	/** The date, or the first date of the week, the violation is about. */
	date: string;
	limit: number;
	actual: number;
}

export interface IShiftRuleOverride extends IBasePerTenantAndOrganizationEntityModel {
	assignmentId: ID;
	ruleId: ID;
	reason: string;
	overriddenById: ID;
}

/** A change to check before it is made. */
export interface IShiftRulesCheckInput {
	add?: IShiftAssignmentInput[];
	/** Assignments the change takes away. */
	removeAssignmentIds?: ID[];
}

export interface IShiftRulesCheckResult {
	allowed: boolean;
	violations: IWorkingTimeViolation[];
}

// ------------------------------------------------------------------ roster

export interface IRosterCellAssignment extends Pick<
	IShiftAssignment,
	'id' | 'templateId' | 'locationId' | 'publishState' | 'version'
> {
	startsAt: Date;
	endsAt: Date;
	templateName: string;
	color?: string | null;
}

export interface IRosterCell {
	date: string;
	assignments: IRosterCellAssignment[];
	/** Approved or pending time off, a holiday or a day of rest. */
	dayOff?: { status: AttendanceHalfStatusEnum; pending: boolean; label?: string } | null;
	/** The times the employee said they can work. */
	available?: Array<{ from: string; to: string }>;
}

export interface IRosterRow {
	employeeId: ID;
	employeeName: string;
	cells: IRosterCell[];
}

export interface IRosterCoverage {
	date: string;
	locationId: ID;
	skillId?: ID | null;
	target: number;
	assigned: number;
	/** Left out for people who may not see pay. */
	cost?: DecimalString;
	currency?: CurrencyCode;
}

export interface IRosterView extends IShiftDateRange {
	rows: IRosterRow[];
	openShifts: IOpenShift[];
	coverage: IRosterCoverage[];
}

export interface IRosterActionInput {
	action: RosterActionKindEnum;
	assignmentId?: ID;
	/** The version the planner saw; a newer one is a conflict. */
	version?: number;
	/** The other shift of a swap. */
	otherAssignmentId?: ID;
	otherVersion?: number;
	/** The cell of the shift on the roster, of a longer assignment too. */
	from?: { employeeId: ID; date: string };
	to?: { employeeId: ID; date: string };
	templateId?: ID;
	openShiftId?: ID;
	/** Why a blocking rule is overridden. */
	overrideReason?: string;
}

/** An action of a planner with the action that undoes it. */
export interface IRosterAction extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	action: RosterActionKindEnum;
	payload: IRosterActionInput;
	inverse: IRosterActionInput[];
	undoneAt?: Date | null;
}

export interface IRosterActionResult {
	assignments: IShiftAssignment[];
	violations: IWorkingTimeViolation[];
}

export interface IRosterPublishInput extends IShiftDateRange {
	locationIds?: ID[];
	employeeIds?: ID[];
	preview?: boolean;
}

export interface IRosterPublishResult {
	published: number;
	/** The people whose own shifts changed; nobody else is told. */
	notifiedEmployeeIds: ID[];
	violations: IWorkingTimeViolation[];
}

// ------------------------------------------------------------------ coverage, demand and proposals

/** How many people a location needs in one slot of a weekday or a date. */
export interface ICoverageTarget extends IBasePerTenantAndOrganizationEntityModel {
	locationId: ID;
	skillId?: ID | null;
	/** ISO weekday, 1 is Monday; none for a target of one date. */
	weekday?: number | null;
	date?: string | null;
	slotStart: string;
	slotEnd: string;
	headcount: DecimalString;
	source: CoverageTargetSourceEnum;
}

export type ICoverageTargetInput = Pick<
	ICoverageTarget,
	'locationId' | 'skillId' | 'weekday' | 'date' | 'slotStart' | 'slotEnd' | 'headcount'
>;

export interface IDemandForecast extends IBasePerTenantAndOrganizationEntityModel {
	locationId: ID;
	fromDate: string;
	toDate: string;
	/** The run of the forecast, with its state and progress. */
	operationId?: ID | null;
	/** The keys of the sources that answered. */
	sources: string[];
	slots?: IDemandForecastSlot[];
}

export interface IDemandForecastSlot {
	date: string;
	slotStart: string;
	skillId?: ID | null;
	headcount: DecimalString;
	/** From 0 to 1. */
	confidence: DecimalString;
	contributions: Array<{ source: string; headcount: DecimalString }>;
}

/** What a proposed roster comes to. */
export interface IRosterProposalMetrics {
	/** The share of the targets that is covered, from 0 to 1. */
	coverage: DecimalString;
	overtimeMinutes: number;
	cost?: DecimalString;
	currency?: CurrencyCode;
	/** The widest distance from the average of nights, weekends and holidays per person. */
	fairnessSpread: DecimalString;
	/** The slots nobody was found for. */
	gaps: Array<{ date: string; locationId: ID; skillId?: ID | null; slotStart: string; missing: number }>;
}

export interface IRosterProposal extends IBasePerTenantAndOrganizationEntityModel {
	fromDate: string;
	toDate: string;
	locationIds: ID[];
	operationId?: ID | null;
	state: RosterProposalStateEnum;
	metrics?: IRosterProposalMetrics | null;
	/** The same seed over the same facts gives the same proposal. */
	seed: number;
	requestedById?: ID | null;
	actorType?: ActorTypeEnum;
	rows?: IRosterProposalRow[];
}

/** Why this person for this shift. */
export interface IRosterProposalExplanation {
	/** The demand the row fills. */
	fills: { locationId: ID; skillId?: ID | null; date: string };
	/** What spoke for the person, as message keys with their figures. */
	reasons: Array<{ key: string; values?: Record<string, string | number> }>;
	rulesChecked: WorkingTimeRuleKindEnum[];
}

export interface IRosterProposalRow extends IBasePerTenantAndOrganizationEntityModel {
	proposalId: ID;
	employeeId: ID;
	date: string;
	templateId: ID;
	locationId?: ID | null;
	explanation?: IRosterProposalExplanation | null;
	/** The next best people, best first. */
	alternatives?: ID[] | null;
	cost?: DecimalString | null;
	state: RosterProposalRowStateEnum;
}

export interface IRosterProposalInput extends IShiftDateRange {
	locationIds: ID[];
	seed?: number;
}

/** Takes over a whole proposal, or the rows named by id, employee or date. */
export interface IRosterProposalAcceptInput {
	rowIds?: ID[];
	employeeIds?: ID[];
	dates?: string[];
}

// ------------------------------------------------------------------ events

export const SHIFTS_EVENT_NAMES = {
	ASSIGNMENT_PUBLISHED: 'shifts.assignment.published',
	ASSIGNMENT_CHANGED: 'shifts.assignment.changed',
	ASSIGNMENT_REMOVED: 'shifts.assignment.removed',
	ROSTER_PUBLISHED: 'shifts.roster.published',
	OPEN_SHIFT_PUBLISHED: 'shifts.open_shift.published',
	OPEN_SHIFT_FILLED: 'shifts.open_shift.filled',
	TRADE_PROPOSED: 'shifts.trade.proposed',
	TRADE_DECIDED: 'shifts.trade.decided',
	REQUEST_DECIDED: 'shifts.request.decided',
	PROPOSAL_READY: 'shifts.proposal.ready'
} as const;

export type ShiftsEventName = (typeof SHIFTS_EVENT_NAMES)[keyof typeof SHIFTS_EVENT_NAMES];

export interface IShiftAssignmentEvent {
	assignmentId: ID;
	employeeId: ID;
	templateId: ID;
	startDate: string;
	endDate: string | null;
	locationId: ID | null;
}

export interface IRosterPublishedEvent extends IShiftDateRange {
	assignmentIds: ID[];
	employeeIds: ID[];
}

export interface IOpenShiftEvent {
	openShiftId: ID;
	templateId: ID;
	date: string;
	locationId: ID | null;
	headcount: number;
	filled: number;
}

export interface IShiftTradeEvent {
	tradeId: ID;
	kind: ShiftTradeKindEnum;
	state: ShiftTradeStateEnum;
	fromEmployeeId: ID | null;
	toEmployeeId: ID | null;
	openShiftId: ID | null;
}

export interface IShiftRequestDecidedEvent {
	requestId: ID;
	employeeId: ID;
	state: ShiftRequestStateEnum;
	fromDate: string;
	toDate: string;
}

export interface IRosterProposalReadyEvent extends IShiftDateRange {
	proposalId: ID;
	locationIds: ID[];
	requestedById: ID | null;
}

/** The payload of each event of shifts. */
export interface IShiftsEventPayloads {
	[SHIFTS_EVENT_NAMES.ASSIGNMENT_PUBLISHED]: IShiftAssignmentEvent;
	[SHIFTS_EVENT_NAMES.ASSIGNMENT_CHANGED]: IShiftAssignmentEvent;
	[SHIFTS_EVENT_NAMES.ASSIGNMENT_REMOVED]: IShiftAssignmentEvent;
	[SHIFTS_EVENT_NAMES.ROSTER_PUBLISHED]: IRosterPublishedEvent;
	[SHIFTS_EVENT_NAMES.OPEN_SHIFT_PUBLISHED]: IOpenShiftEvent;
	[SHIFTS_EVENT_NAMES.OPEN_SHIFT_FILLED]: IOpenShiftEvent;
	[SHIFTS_EVENT_NAMES.TRADE_PROPOSED]: IShiftTradeEvent;
	[SHIFTS_EVENT_NAMES.TRADE_DECIDED]: IShiftTradeEvent;
	[SHIFTS_EVENT_NAMES.REQUEST_DECIDED]: IShiftRequestDecidedEvent;
	[SHIFTS_EVENT_NAMES.PROPOSAL_READY]: IRosterProposalReadyEvent;
}

// ------------------------------------------------------------------ ports shifts provides

/** Injection token of {@link IShiftsSchedule}; unbound, the organization's expected day applies. */
export const SHIFTS_SCHEDULE = 'SHIFTS_SCHEDULE';

/** Who works when, as attendance, calendars and capacity read it. Drafts are never answered. */
export interface IShiftsSchedule {
	/** The shift an instant falls in, its windows included, or null; between two shifts, the one that starts nearest. */
	resolveAt(employeeId: ID, at: Date, scope: IShiftsScope): Promise<IResolvedShift | null>;
	/** The shifts that start in the range, by employee and start. */
	resolveRange(employeeIds: ID[], range: IShiftDateRange, scope: IShiftsScope): Promise<IResolvedShift[]>;
}

/** Injection token of {@link IShiftsCoverage}; unbound, time off counts the minimum of a team or a department. */
export const SHIFTS_COVERAGE = 'SHIFTS_COVERAGE';

/** The coverage of one slot if an employee were away. */
export interface IShiftsCoverageHeadcount {
	date: string;
	locationId: ID;
	skillId: ID | null;
	slotStart: string;
	slotEnd: string;
	target: DecimalString;
	/** The people left without the employee. */
	headcount: number;
}

export interface IShiftsCoverage {
	/**
	 * The slots the employee is rostered in and the people left in each without them.
	 *
	 * @returns No slot for an employee without a shift in the range.
	 */
	headcountAfter(employeeId: ID, range: IShiftDateRange, scope: IShiftsScope): Promise<IShiftsCoverageHeadcount[]>;
}

// ------------------------------------------------------------------ ports other features provide

/** Injection token of {@link IShiftsAttendanceActuals}; unbound, the roster shows no actuals. */
export const SHIFTS_ATTENDANCE_ACTUALS = 'SHIFTS_ATTENDANCE_ACTUALS';

/** What came of a shift. */
export interface IShiftActual {
	employeeId: ID;
	date: string;
	assignmentId: ID | null;
	firstHalf: AttendanceHalfStatusEnum;
	secondHalf: AttendanceHalfStatusEnum;
	workedMinutes: number;
	overtimeMinutes: number;
}

export interface IShiftsAttendanceActuals {
	actuals(employeeIds: ID[], range: IShiftDateRange, scope: IShiftsScope): Promise<IShiftActual[]>;
	/** The last date a check-in or an attendance day is linked to, by assignment; an unlinked one is left out. */
	lastLinkedDates(assignmentIds: ID[], scope: IShiftsScope): Promise<Record<ID, string>>;
	/** The first date still to be decided for any of the employees, or null. */
	firstPendingDate(employeeIds: ID[], scope: IShiftsScope): Promise<string | null>;
}

/** Injection token of {@link IShiftsLocations}; unbound, the branches of the organization are the locations. */
export const SHIFTS_LOCATIONS = 'SHIFTS_LOCATIONS';

export interface IShiftsLocation {
	id: ID;
	name: string;
	timeZone: string | null;
	branchId: ID | null;
}

export interface IShiftsLocations {
	/** The active locations of the organization, by name. */
	list(scope: IShiftsScope): Promise<IShiftsLocation[]>;
}

/** Injection token of {@link IShiftsApprovals}; unbound, a core request approval asks the resolved approver. */
export const SHIFTS_APPROVALS = 'SHIFTS_APPROVALS';

export interface IShiftsApprovalRequest {
	/** The record that waits for the decision. */
	recordType: 'shifts.request' | 'shifts.trade';
	recordId: ID;
	title: string;
	requesterEmployeeId: ID;
	/** The facts the approval rules may test. */
	values: Record<string, unknown>;
}

export interface IShiftsApprovals {
	/** @returns The approval that was opened, or null when the record needs none. */
	request(request: IShiftsApprovalRequest, scope: IShiftsScope): Promise<{ approvalRef: string } | null>;
	withdraw(approvalRef: string, scope: IShiftsScope): Promise<void>;
}

/** Injection token of {@link IShiftsLabourCost}; unbound, the employee's pay rate over the standard hours. */
export const SHIFTS_LABOUR_COST = 'SHIFTS_LABOUR_COST';

/** What an hour of an employee costs on a date. */
export interface IShiftsHourlyCost {
	employeeId: ID;
	hourlyCost: DecimalString;
	currency: CurrencyCode;
}

export interface IShiftsLabourCost {
	/** An employee without a known cost is left out. */
	hourlyCosts(employeeIds: ID[], on: string, scope: IShiftsScope): Promise<IShiftsHourlyCost[]>;
}

/** Injection token of the demand sources (multi): each feature that knows how many people its work will need. */
export const SHIFTS_DEMAND_SOURCE = 'SHIFTS_DEMAND_SOURCE';

/** The work a feature expects in one slot of a location. */
export interface IShiftsDemandSignal {
	locationId: ID;
	skillId: ID | null;
	date: string;
	slotStart: string;
	/** The people the work needs, as a decimal: half a person is `0.5`. */
	headcount: DecimalString;
	/** From 0 to 1. */
	confidence: DecimalString;
}

export interface IShiftsDemandSource {
	/** Named in the forecast as the source of its share. */
	readonly key: string;
	readonly labelKey: string;
	demand(locationIds: ID[], range: IShiftDateRange, scope: IShiftsScope): Promise<IShiftsDemandSignal[]>;
}
