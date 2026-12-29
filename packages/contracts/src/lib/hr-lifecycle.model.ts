import { ActorTypeEnum, IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { EmployeeKindEnum, PayPeriodEnum } from './employee.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IQuestionSetAnswers, IQuestionSetDefinition } from './question-set.model';
import { IRule } from './rule.model';

/**
 * HR core and employee lifecycle: the HR record of an employee (branch, dates, personal data, contacts, education,
 * previous employment, external identifiers, groups, approvers, skill ratings), the dated events that change it,
 * onboarding and separation, grievances, the final settlement, typed documents with signatures, contracts and
 * reorganization scenarios.
 *
 * The core employee record stays the single store of what it holds (account, rates, position, start and end of
 * work), so these shapes only add what it lacks. Names of the account stay on the user, phones on the employee's
 * phone numbers, addresses in the address book and bank details in the platform's bank-details store.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings; amounts as exact decimals.
 */

// ------------------------------------------------------------------ enums

/** Where an employee stands. None is stored for an employee whose status is still read from the work dates. */
export enum EmploymentStatusEnum {
	ACTIVE = 'ACTIVE',
	/** A separation has started and the last day has not passed. */
	NOTICE = 'NOTICE',
	SUSPENDED = 'SUSPENDED',
	ENDED = 'ENDED'
}

/** How a new employee gets a number. */
export enum HrNumberingModeEnum {
	/** The next number of the organization's numbering series. */
	SERIES = 'SERIES',
	/** Typed in, and required. */
	MANUAL = 'MANUAL',
	NONE = 'NONE'
}

/** How an employee is paid. The accounts themselves are kept in the platform's bank-details store. */
export enum EmployeePayMethodEnum {
	BANK_TRANSFER = 'BANK_TRANSFER',
	CASH = 'CASH',
	CHEQUE = 'CHEQUE'
}

/** Which of the employee's addresses HR mail goes to. */
export enum HrMailPreferenceEnum {
	WORK = 'WORK',
	PERSONAL = 'PERSONAL'
}

/** The kinds of outside system an employee has an identifier in, besides the connected integrations. */
export enum EmployeeExternalIdSystemEnum {
	ATTENDANCE_DEVICE = 'ATTENDANCE_DEVICE',
	/** Stored as a hash: the number on a badge opens doors. */
	BADGE = 'BADGE',
	PAYROLL_PROVIDER = 'PAYROLL_PROVIDER',
	GOVERNMENT = 'GOVERNMENT',
	OTHER = 'OTHER'
}

export enum EmployeeGroupKindEnum {
	/** Its members are picked one by one. */
	STATIC = 'STATIC',
	/** Its members are the employees its rules match, recomputed when a relevant fact changes. */
	RULE = 'RULE'
}

/** What put an employee in a group. */
export enum EmployeeGroupMemberSourceEnum {
	MANUAL = 'MANUAL',
	RULE = 'RULE'
}

/** What an approver decides on. */
export enum HrApproverKindEnum {
	TIME_OFF = 'TIME_OFF',
	EXPENSES = 'EXPENSES',
	ATTENDANCE_AND_SHIFTS = 'ATTENDANCE_AND_SHIFTS',
	GENERAL = 'GENERAL'
}

/** Which rule named the approver of an employee, in the order they are tried. */
export enum HrApproverRuleEnum {
	/** The approver named on the employee. */
	EMPLOYEE = 'EMPLOYEE',
	/** The first active entry of the primary department's list, then of its parents'. */
	DEPARTMENT = 'DEPARTMENT',
	/** The employee's manager in the reporting line. */
	REPORTING_LINE = 'REPORTING_LINE'
}

/** Who a skill rating comes from. */
export enum SkillRatingSourceEnum {
	SELF = 'SELF',
	MANAGER = 'MANAGER',
	REVIEW = 'REVIEW',
	TRAINING = 'TRAINING'
}

/** The groups of sensitive fields, each read and changed with its own permission. */
export enum SensitiveFieldGroupEnum {
	PERSONAL = 'PERSONAL',
	IDENTITY = 'IDENTITY',
	HEALTH = 'HEALTH',
	BANK = 'BANK',
	GRIEVANCES = 'GRIEVANCES',
	EXIT = 'EXIT',
	SETTLEMENT = 'SETTLEMENT'
}

/** What a dated event does to an employee. */
export enum HrEventKindEnum {
	TRANSFER = 'TRANSFER',
	PROMOTION = 'PROMOTION',
	LEVEL_CHANGE = 'LEVEL_CHANGE',
	MANAGER_CHANGE = 'MANAGER_CHANGE',
	SUSPENSION = 'SUSPENSION',
	REINSTATEMENT = 'REINSTATEMENT',
	CONFIRMATION = 'CONFIRMATION',
	CONTRACT_RENEWAL = 'CONTRACT_RENEWAL',
	REHIRE = 'REHIRE',
	PAY_CHANGE = 'PAY_CHANGE',
	/** A direct edit of the placement, kept in the history. */
	CORRECTION = 'CORRECTION'
}

export enum HrEventStatusEnum {
	DRAFT = 'DRAFT',
	AWAITING_APPROVAL = 'AWAITING_APPROVAL',
	/** Confirmed for a later date. */
	SCHEDULED = 'SCHEDULED',
	APPLIED = 'APPLIED',
	CANCELLED = 'CANCELLED',
	REFUSED = 'REFUSED'
}

/** The facts of an employee an event changes. */
export enum HrEventPropertyEnum {
	EMPLOYEE_NUMBER = 'employeeNumber',
	EMPLOYMENT_STATUS = 'employmentStatus',
	EMPLOYMENT_TYPE = 'organizationEmploymentTypeId',
	ORGANIZATION = 'organizationId',
	PRIMARY_DEPARTMENT = 'primaryDepartmentId',
	POSITION = 'organizationPositionId',
	LEVEL = 'employeeLevelId',
	BRANCH = 'branchId',
	MANAGER = 'reportsToEmployeeId',
	PROBATION_END_DATE = 'probationEndDate',
	CONFIRMATION_DATE = 'confirmationDate',
	CONTRACT_END_DATE = 'contractEndDate'
}

export enum LifecycleKindEnum {
	ONBOARDING = 'ONBOARDING',
	SEPARATION = 'SEPARATION'
}

export enum LifecycleActivityKindEnum {
	TASK = 'TASK',
	DOCUMENT_COLLECTION = 'DOCUMENT_COLLECTION',
	SIGNATURE = 'SIGNATURE',
	AUTOMATED_ACTION = 'AUTOMATED_ACTION',
	TRAINING = 'TRAINING',
	EQUIPMENT = 'EQUIPMENT',
	APPROVAL = 'APPROVAL',
	QUESTIONNAIRE = 'QUESTIONNAIRE'
}

/** Who does an activity. */
export enum LifecycleActivityOwnerTypeEnum {
	/** The employee the activity names. */
	EMPLOYEE = 'EMPLOYEE',
	/** Every active holder of a role. */
	ROLE = 'ROLE',
	/** The manager of the person the process is about. */
	MANAGER = 'MANAGER',
	/** The person the process is about. */
	PERSON = 'PERSON',
	PROCESS_OWNER = 'PROCESS_OWNER'
}

/** The date an activity's offset counts from. */
export enum LifecycleOffsetAnchorEnum {
	START = 'START',
	LAST_DAY = 'LAST_DAY'
}

export enum LifecycleProcessStatusEnum {
	PLANNED = 'PLANNED',
	IN_PROGRESS = 'IN_PROGRESS',
	DONE = 'DONE',
	CANCELLED = 'CANCELLED'
}

export enum LifecycleActivityStatusEnum {
	OPEN = 'OPEN',
	DONE = 'DONE',
	/** The automated action failed; it stays open with the reason and can be retried. */
	FAILED = 'FAILED',
	CANCELLED = 'CANCELLED'
}

export enum SeparationKindEnum {
	RESIGNATION = 'RESIGNATION',
	TERMINATION = 'TERMINATION',
	END_OF_CONTRACT = 'END_OF_CONTRACT',
	RETIREMENT = 'RETIREMENT',
	OTHER = 'OTHER'
}

export enum SeparationStatusEnum {
	IN_PROGRESS = 'IN_PROGRESS',
	COMPLETED = 'COMPLETED',
	CANCELLED = 'CANCELLED'
}

export enum HrQuestionnaireKindEnum {
	EXIT = 'EXIT'
}

export enum ExitInterviewStatusEnum {
	TO_SCHEDULE = 'TO_SCHEDULE',
	SCHEDULED = 'SCHEDULED',
	HELD = 'HELD',
	CANCELLED = 'CANCELLED'
}

export enum ExitInterviewOutcomeEnum {
	STAYS = 'STAYS',
	LEAVES = 'LEAVES'
}

/** Where a newcomer's question to the assistant stands. */
export enum OnboardingQuestionStatusEnum {
	ANSWERED = 'ANSWERED',
	/** The assistant could not answer; the process owner has it. */
	ROUTED = 'ROUTED',
	CLOSED = 'CLOSED'
}

export enum GrievanceStatusEnum {
	OPEN = 'OPEN',
	INVESTIGATING = 'INVESTIGATING',
	RESOLVED = 'RESOLVED',
	DISMISSED = 'DISMISSED',
	WITHDRAWN = 'WITHDRAWN'
}

export enum GrievanceSubjectTypeEnum {
	EMPLOYEE = 'EMPLOYEE',
	DEPARTMENT = 'DEPARTMENT',
	POSITION = 'POSITION',
	/** Any other record, named by its record type. */
	RECORD = 'RECORD'
}

export enum GrievanceConfidentialityEnum {
	NORMAL = 'NORMAL',
	/** Shown only to the employee who raised it, the investigator and HR managers. */
	CONFIDENTIAL = 'CONFIDENTIAL'
}

export enum FinalSettlementStatusEnum {
	DRAFT = 'DRAFT',
	CONFIRMED = 'CONFIRMED',
	PAID = 'PAID',
	CANCELLED = 'CANCELLED'
}

export enum FinalSettlementLineDirectionEnum {
	/** Owed to the employee. */
	PAYABLE = 'PAYABLE',
	/** Owed by the employee. */
	RECEIVABLE = 'RECEIVABLE',
	/** Something in the employee's custody. */
	ASSET = 'ASSET'
}

export enum FinalSettlementAssetResolutionEnum {
	RETURNED = 'RETURNED',
	/** Kept by the employee at a cost, added to what they owe. */
	RECOVERED = 'RECOVERED'
}

export enum HrDocumentCategoryEnum {
	IDENTITY = 'IDENTITY',
	CONTRACT = 'CONTRACT',
	CERTIFICATE = 'CERTIFICATE',
	INSURANCE = 'INSURANCE',
	TAX = 'TAX',
	OTHER = 'OTHER'
}

/** What a document of a type must state. */
export enum HrDocumentFieldEnum {
	NUMBER = 'NUMBER',
	ISSUER = 'ISSUER',
	ISSUED_ON = 'ISSUED_ON',
	EXPIRES_ON = 'EXPIRES_ON'
}

export enum EmployeeDocumentStatusEnum {
	UPLOADED = 'UPLOADED',
	VERIFIED = 'VERIFIED',
	REJECTED = 'REJECTED'
}

export enum SignerTypeEnum {
	EMPLOYEE = 'EMPLOYEE',
	CANDIDATE = 'CANDIDATE',
	/** Someone without an account, on a signed link. */
	EXTERNAL = 'EXTERNAL'
}

export enum SignatureRequestStatusEnum {
	PENDING = 'PENDING',
	SIGNED = 'SIGNED',
	DECLINED = 'DECLINED',
	CANCELLED = 'CANCELLED'
}

export enum SignatureSignerStatusEnum {
	/** An earlier signer has not signed yet. */
	WAITING = 'WAITING',
	PENDING = 'PENDING',
	SIGNED = 'SIGNED',
	DECLINED = 'DECLINED'
}

export enum EmploymentContractStatusEnum {
	DRAFT = 'DRAFT',
	ACTIVE = 'ACTIVE',
	ENDED = 'ENDED',
	CANCELLED = 'CANCELLED'
}

export enum ReorgScenarioStatusEnum {
	DRAFT = 'DRAFT',
	APPLIED = 'APPLIED',
	DISCARDED = 'DISCARDED'
}

/** The stable codes a refused HR action answers with. */
export enum HrLifecycleErrorCode {
	/** The reporting line would close a cycle. */
	HR_REPORTING_CYCLE = 'HR_REPORTING_CYCLE',
	/** Active employees still report to the person who leaves. */
	HR_ACTIVE_REPORTS = 'HR_ACTIVE_REPORTS',
	/** A later applied event changed the same property. */
	HR_LATER_EVENT_CHANGED = 'HR_LATER_EVENT_CHANGED',
	/** An activity required before the employee is created is still open. */
	HR_REQUIRED_ACTIVITIES_OPEN = 'HR_REQUIRED_ACTIVITIES_OPEN',
	HR_SETTLEMENT_UNSETTLED = 'HR_SETTLEMENT_UNSETTLED',
	/** The action is for people, and the employee is an agent. */
	HR_AGENT_NOT_ALLOWED = 'HR_AGENT_NOT_ALLOWED',
	/** The read names a sensitive group while no access audit can record it. */
	HR_SENSITIVE_AUDIT_UNAVAILABLE = 'HR_SENSITIVE_AUDIT_UNAVAILABLE'
}

// ------------------------------------------------------------------ limits

/** The one skill scale of the platform. Ratings on other scales are converted to it. */
export type SkillProficiency = 1 | 2 | 3 | 4 | 5;

export const HR_LIFECYCLE_LIMITS = {
	minProficiency: 1,
	maxProficiency: 5,
	/** Length of the stored chain of managers of an employee. */
	hrPathMaxLength: 2048
} as const;

// ------------------------------------------------------------------ scope

/** The organization of a tenant a call is about. */
export interface IHrScope {
	tenantId: ID;
	organizationId: ID;
}

// ------------------------------------------------------------------ HR record

/**
 * A place where people work. Its postal address, country, subdivision and coordinates are a row of the address
 * book owned by the branch.
 */
export interface IOrganizationBranch extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** Unique in the organization. */
	code?: string | null;
	/** An IANA zone name, for example `Europe/Berlin`. */
	timeZone?: string | null;
}

/** The HR facts of one employee, one row per employee. */
export interface IEmployeeHrProfile extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	branchId?: ID | null;
	branch?: IOrganizationBranch | null;
	probationEndDate?: string | null;
	confirmationDate?: string | null;
	contractEndDate?: string | null;
	retirementDate?: string | null;
	noticePeriodDays?: number | null;
	payMethod?: EmployeePayMethodEnum | null;
	hrMailPreference?: HrMailPreferenceEnum | null;
	/** Colleagues see the day and month of the birthday; the organization's setting applies while none is stored. */
	birthdayShared?: boolean | null;
	/** The manager gets a daily summary of the team. */
	dailySummary: boolean;
	/** The ids of the managers from the top down to this employee, joined by `/`; kept by the reporting line. */
	hrPath?: string | null;
	version: number;
}

/** Sensitive personal details of one employee, one row per employee. */
export interface IEmployeePersonalDetail extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	salutation?: string | null;
	/** The legal name, as HR documents print it; the account keeps its own display name. */
	legalFirstName?: string | null;
	legalMiddleName?: string | null;
	legalLastName?: string | null;
	preferredName?: string | null;
	birthDate?: string | null;
	/** A key of the organization's list, which includes "not disclosed". */
	gender?: string | null;
	/** A key of the organization's list. */
	maritalStatus?: string | null;
	/** ISO 3166-1 alpha-2 country codes. */
	nationalities?: string[] | null;
	bloodGroup?: string | null;
	personalEmail?: string | null;
}

/** A person to call in an emergency; the first by position is the primary one. */
export interface IEmployeeEmergencyContact extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	position: number;
	name?: string | null;
	relation?: string | null;
	phones?: string[] | null;
	email?: string | null;
}

export interface IEmployeeEducation extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	position: number;
	institution?: string | null;
	qualification?: string | null;
	fieldOfStudy?: string | null;
	startedOn?: string | null;
	endedOn?: string | null;
	/** The candidate's education entry this one was copied from on hire. */
	candidateEducationId?: ID | null;
}

export interface IEmployeePreviousEmployment extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	position: number;
	employer?: string | null;
	role?: string | null;
	startedOn?: string | null;
	endedOn?: string | null;
	leavingReason?: string | null;
	/** The candidate's experience entry this one was copied from on hire. */
	candidateExperienceId?: ID | null;
}

/** The identifier of an employee in a system no integration maps. Unique in the tenant per system and value. */
export interface IEmployeeExternalId extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	system: EmployeeExternalIdSystemEnum;
	value?: string | null;
}

/** A named audience of employees: for reminders, approver lists and policies. It never carries tasks or time. */
export interface IEmployeeGroup extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	kind: EmployeeGroupKindEnum;
	members?: IEmployeeGroupMember[];
}

export interface IEmployeeGroupMember extends IBasePerTenantAndOrganizationEntityModel {
	groupId: ID;
	employeeId: ID;
	source: EmployeeGroupMemberSourceEnum;
}

/** An approver for one employee, or an entry of a department's ordered list. */
export interface IHrApprover extends IBasePerTenantAndOrganizationEntityModel {
	kind: HrApproverKindEnum;
	employeeId?: ID | null;
	organizationDepartmentId?: ID | null;
	approverEmployeeId: ID;
	position: number;
}

/** A skill a position requires. */
export interface IHrPositionSkill extends IBasePerTenantAndOrganizationEntityModel {
	organizationPositionId: ID;
	skillId: ID;
	minProficiency: SkillProficiency;
}

export interface IEmployeeSkillRating extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	skillId: ID;
	proficiency: SkillProficiency;
	evaluatedOn: string;
	/** The employee who rated; none for a rating a training or a review produced. */
	evaluatorId?: ID | null;
	source: SkillRatingSourceEnum;
}

// ------------------------------------------------------------------ HR record: requests and answers

export interface IOrganizationBranchInput {
	name: string;
	code?: string | null;
	timeZone?: string | null;
	isActive?: boolean;
}

/** A direct edit of the placement, written to the history as a correction dated today. */
export interface IHrPlacementInput {
	employeeNumber?: string | null;
	reportsToEmployeeId?: ID | null;
	/** One of the employee's departments. */
	primaryDepartmentId?: ID | null;
	organizationPositionId?: ID | null;
	employeeLevelId?: ID | null;
	branchId?: ID | null;
	/** The version the caller read. */
	version: number;
}

export type IHrProfileInput = Partial<
	Pick<
		IEmployeeHrProfile,
		| 'probationEndDate'
		| 'confirmationDate'
		| 'contractEndDate'
		| 'retirementDate'
		| 'noticePeriodDays'
		| 'hrMailPreference'
		| 'birthdayShared'
		| 'dailySummary'
	>
> & {
	/** The version the caller read. */
	version: number;
};

export type IEmployeePersonalDetailInput = Partial<
	Omit<IEmployeePersonalDetail, keyof IBasePerTenantAndOrganizationEntityModel | 'employeeId'>
>;

/** One entry of an ordered list saved as a whole; an entry without an id is new. */
export type IEmployeeEmergencyContactInput = Pick<IEmployeeEmergencyContact, 'id' | 'relation' | 'phones' | 'email'> & {
	name: string;
};

export type IEmployeeEducationInput = Pick<
	IEmployeeEducation,
	'id' | 'qualification' | 'fieldOfStudy' | 'startedOn' | 'endedOn'
> & { institution: string };

export type IEmployeePreviousEmploymentInput = Pick<
	IEmployeePreviousEmployment,
	'id' | 'role' | 'startedOn' | 'endedOn' | 'leavingReason'
> & { employer: string };

export interface IEmployeeExternalIdInput {
	system: EmployeeExternalIdSystemEnum;
	value: string;
}

export interface IEmployeeGroupInput {
	name: string;
	kind: EmployeeGroupKindEnum;
	/** The members of a `STATIC` group. */
	employeeIds?: ID[];
	/** The conditions of a `RULE` group. */
	rules?: Array<Pick<IRule, 'scope' | 'attribute' | 'operator' | 'value' | 'valueType' | 'isNegated' | 'groupIndex'>>;
}

/** The approvers of one kind: the one named for an employee, or the ordered list of a department. */
export interface IHrApproverListInput {
	kind: HrApproverKindEnum;
	employeeId?: ID;
	organizationDepartmentId?: ID;
	/** In order; one entry for an employee, none to remove the list. */
	approverEmployeeIds: ID[];
}

/** An employee with the HR facts the reader may see: a group the reader may not read is left out. */
export interface IHrEmployeeRecord {
	employeeId: ID;
	fullName: string;
	kind: EmployeeKindEnum;
	employeeNumber: string | null;
	employmentStatus: EmploymentStatusEnum;
	reportsToEmployeeId: ID | null;
	primaryDepartmentId: ID | null;
	organizationPositionId: ID | null;
	employeeLevelId: ID | null;
	startedWorkOn: string | null;
	endWork: string | null;
	profile: IEmployeeHrProfile | null;
	personalDetail?: IEmployeePersonalDetail;
	emergencyContacts?: IEmployeeEmergencyContact[];
	education?: IEmployeeEducation[];
	previousEmployment?: IEmployeePreviousEmployment[];
	/** The sensitive groups left out of this answer. */
	withheldGroups: SensitiveFieldGroupEnum[];
}

/** A required skill of an employee's position the employee lacks or is below. */
export interface IHrSkillGap {
	employeeId: ID;
	skillId: ID;
	required: SkillProficiency;
	/** None when the employee has no rating for the skill. */
	actual: SkillProficiency | null;
}

// ------------------------------------------------------------------ dated events

/** A revised pay rate, with its own date, applied through the employee's existing rates. */
export interface IHrPayRateChange {
	billRateValue?: DecimalString;
	billRateCurrency?: CurrencyCode;
	payPeriod?: PayPeriodEnum;
	reWeeklyLimit?: number;
	effectiveDate: string;
}

export interface IHrEvent extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	kind: HrEventKindEnum;
	effectiveDate: string;
	reason?: string | null;
	status: HrEventStatusEnum;
	appliedAt?: Date | null;
	/** The approval the event waits for. */
	approvalRequestId?: ID | null;
	/** The organization a transfer goes to, and the employee it created or reused there. */
	targetOrganizationId?: ID | null;
	targetEmployeeId?: ID | null;
	payRateChange?: IHrPayRateChange | null;
	/** The events recorded together. */
	batchId?: ID | null;
	/** The scenario the event was applied from. */
	scenarioId?: ID | null;
	recordedById?: ID | null;
	version: number;
	changes?: IHrEventChange[];
}

/** One property an event changes. The old value is written when the event is applied. */
export interface IHrEventChange extends IBasePerTenantAndOrganizationEntityModel {
	eventId: ID;
	property: HrEventPropertyEnum;
	oldValue?: string | null;
	newValue?: string | null;
}

export type IHrEventChangeInput = Pick<IHrEventChange, 'property' | 'newValue'>;

export interface IHrEventInput {
	employeeId: ID;
	kind: HrEventKindEnum;
	effectiveDate: string;
	reason?: string | null;
	changes: IHrEventChangeInput[];
	targetOrganizationId?: ID | null;
	payRateChange?: IHrPayRateChange | null;
	/** Answers what would change and writes nothing. */
	preview?: boolean;
}

export interface IHrEventConflict {
	code: HrLifecycleErrorCode | string;
	message: string;
	/** The event that stands in the way, when there is one. */
	eventId?: ID;
}

export interface IHrEventPreview {
	employeeId: ID;
	changes: Array<Pick<IHrEventChange, 'property' | 'oldValue' | 'newValue'>>;
	/** Whether the event would wait for an approval. */
	needsApproval: boolean;
	conflicts: IHrEventConflict[];
}

/** The same event for many employees. */
export interface IHrEventBulkInput extends Omit<IHrEventInput, 'employeeId'> {
	employeeIds: ID[];
}

export interface IHrEventBulkResult {
	batchId: ID | null;
	results: Array<{ employeeId: ID; ok: boolean; eventId?: ID; code?: string; message?: string }>;
}

// ------------------------------------------------------------------ onboarding and separation

/** The HR facts of one task of an onboarding or separation template; title, offset and weight are the task's. */
export interface ILifecycleTemplateActivity extends IBasePerTenantAndOrganizationEntityModel {
	taskTemplateTaskId: ID;
	kind: LifecycleActivityKindEnum;
	ownerType: LifecycleActivityOwnerTypeEnum;
	ownerEmployeeId?: ID | null;
	ownerRoleId?: ID | null;
	offsetAnchor: LifecycleOffsetAnchorEnum;
	/** The employee of a candidate is not created before the activity is done. */
	requiredBeforeEmployee: boolean;
	notify: boolean;
	/** What an automated action, a document collection or a training needs to know. */
	actionConfig?: JsonData | null;
}

/** One running onboarding or separation of a person. */
export interface ILifecycleProcess extends IBasePerTenantAndOrganizationEntityModel {
	kind: LifecycleKindEnum;
	taskTemplateId?: ID | null;
	employeeId?: ID | null;
	candidateId?: ID | null;
	ownerEmployeeId?: ID | null;
	status: LifecycleProcessStatusEnum;
	startDate?: string | null;
	lastDay?: string | null;
	/** Percent, from the weights of the activities. */
	progress: number;
	/** The project its tasks are in. */
	projectId?: ID | null;
	separationId?: ID | null;
	/** `<kind>:<employee or candidate>` while the process is live: one live process per person and kind. */
	liveKey?: string | null;
	version: number;
	activities?: ILifecycleActivity[];
}

export interface ILifecycleActivity extends IBasePerTenantAndOrganizationEntityModel {
	processId: ID;
	position: number;
	title: string;
	kind: LifecycleActivityKindEnum;
	ownerType: LifecycleActivityOwnerTypeEnum;
	ownerEmployeeId?: ID | null;
	ownerRoleId?: ID | null;
	startDate?: string | null;
	dueDate?: string | null;
	weight: number;
	requiredBeforeEmployee: boolean;
	status: LifecycleActivityStatusEnum;
	taskId?: ID | null;
	/** What an automated action changed. */
	result?: JsonData | null;
	failureReason?: string | null;
	/** Runs an automated action once. */
	runKey?: string | null;
	doneById?: ID | null;
	actorType?: ActorTypeEnum | null;
}

export interface ILifecycleProcessStartInput {
	kind: LifecycleKindEnum;
	/** The person: an employee, or a hired candidate. */
	employeeId?: ID;
	candidateId?: ID;
	/** The best-matching template when none is named. */
	taskTemplateId?: ID;
	ownerEmployeeId?: ID;
	startDate: string;
	/** Answers the planned activities and creates nothing. */
	preview?: boolean;
}

export interface ILifecycleProcessPreview {
	taskTemplateId: ID;
	activities: Array<
		Pick<
			ILifecycleActivity,
			| 'position'
			| 'title'
			| 'kind'
			| 'ownerType'
			| 'ownerEmployeeId'
			| 'ownerRoleId'
			| 'startDate'
			| 'dueDate'
			| 'requiredBeforeEmployee'
		>
	>;
}

/** The record of a person leaving. */
export interface ISeparation extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	kind: SeparationKindEnum;
	reason?: string | null;
	noticeDate?: string | null;
	requestedLastDay?: string | null;
	lastWorkingDay?: string | null;
	endOfWorkDate?: string | null;
	status: SeparationStatusEnum;
	timeOffEncashed?: boolean | null;
	exitInterviewDate?: string | null;
	nextEmployer?: string | null;
	feedback?: string | null;
	processId?: ID | null;
	version: number;
}

export type ISeparationInput = Pick<ISeparation, 'employeeId' | 'kind'> &
	Partial<
		Pick<
			ISeparation,
			| 'reason'
			| 'noticeDate'
			| 'requestedLastDay'
			| 'lastWorkingDay'
			| 'endOfWorkDate'
			| 'nextEmployer'
			| 'feedback'
		>
	>;

export interface ISeparationCompleteInput {
	/** A new manager for each active employee who reports to the person. */
	newManagers?: Array<{ employeeId: ID; reportsToEmployeeId: ID }>;
	version: number;
}

/** A published version of a questionnaire; answers keep the version they were given to. */
export interface IHrQuestionnaireVersion extends IBasePerTenantAndOrganizationEntityModel {
	kind: HrQuestionnaireKindEnum;
	version: number;
	definition: IQuestionSetDefinition;
	publishedAt?: Date | null;
	publishedById?: ID | null;
}

export interface IExitInterview extends IBasePerTenantAndOrganizationEntityModel {
	separationId: ID;
	scheduledAt?: Date | null;
	interviewerIds?: ID[] | null;
	questionnaireVersionId?: ID | null;
	answers?: IQuestionSetAnswers | null;
	questionnaireSentAt?: Date | null;
	summary?: string | null;
	outcome?: ExitInterviewOutcomeEnum | null;
	status: ExitInterviewStatusEnum;
	/** Set while the interview is not cancelled: one per separation. */
	liveKey?: string | null;
}

/** A document passage an answer of the newcomer assistant rests on. */
export interface IHrAnswerSource {
	documentId: ID;
	title: string;
	url?: string;
}

export interface IOnboardingQuestion extends IBasePerTenantAndOrganizationEntityModel {
	processId: ID;
	askedById: ID;
	question: string;
	answer?: string | null;
	sources?: IHrAnswerSource[] | null;
	status: OnboardingQuestionStatusEnum;
	inboxItemId?: ID | null;
}

// ------------------------------------------------------------------ grievances

export interface IGrievanceType extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	description?: string | null;
	/** Days to a resolution; an older grievance escalates. */
	targetDays?: number | null;
}

/** One complaint and its investigation. Never shown to the person it concerns. */
export interface IGrievance extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	raisedByEmployeeId: ID;
	typeId?: ID | null;
	subjectType: GrievanceSubjectTypeEnum;
	subjectId?: ID | null;
	/** The record type of a `RECORD` subject. */
	subjectRecordType?: string | null;
	description: string;
	confidentiality: GrievanceConfidentialityEnum;
	investigatorEmployeeId?: ID | null;
	status: GrievanceStatusEnum;
	dueAt?: Date | null;
	escalatedAt?: Date | null;
	resolutionNote?: string | null;
	resolvedOn?: string | null;
	responsibleEmployeeId?: ID | null;
	resolverEmployeeId?: ID | null;
	version: number;
}

export type IGrievanceInput = Pick<IGrievance, 'subjectType' | 'description'> &
	Partial<Pick<IGrievance, 'typeId' | 'subjectId' | 'subjectRecordType' | 'confidentiality'>>;

export interface IGrievanceTransitionInput {
	status: GrievanceStatusEnum;
	/** Required to resolve or dismiss. */
	resolutionNote?: string;
	resolvedOn?: string;
	responsibleEmployeeId?: ID;
	version: number;
}

// ------------------------------------------------------------------ final settlement

/** What is owed each way when a person leaves. */
export interface IFinalSettlement extends IBasePerTenantAndOrganizationEntityModel {
	separationId: ID;
	employeeId: ID;
	currency: CurrencyCode;
	payableTotal: DecimalString;
	receivableTotal: DecimalString;
	netTotal: DecimalString;
	status: FinalSettlementStatusEnum;
	/** The sources asked for lines, and whether each one answered. */
	sourcesConsulted?: IFinalSettlementSourceStatus[] | null;
	confirmedById?: ID | null;
	confirmedAt?: Date | null;
	paymentRef?: string | null;
	journalRef?: string | null;
	version: number;
	lines?: IFinalSettlementLine[];
}

export interface IFinalSettlementLine extends IBasePerTenantAndOrganizationEntityModel {
	settlementId: ID;
	direction: FinalSettlementLineDirectionEnum;
	/** The source the line came from, with the document behind it. */
	sourceKey: string;
	sourceType?: string | null;
	sourceId?: ID | null;
	description: string;
	originalAmount: DecimalString;
	amount: DecimalString;
	/** Why the amount differs from the source's. */
	changeReason?: string | null;
	isSettled: boolean;
	assetResolution?: FinalSettlementAssetResolutionEnum | null;
	recoveryCost?: DecimalString | null;
}

export interface IFinalSettlementSourceStatus {
	key: string;
	labelKey: string;
	/** False when the source is not loaded or failed to answer. */
	consulted: boolean;
}

export type IFinalSettlementLineInput = Partial<
	Pick<IFinalSettlementLine, 'amount' | 'changeReason' | 'isSettled' | 'assetResolution' | 'recoveryCost'>
>;

/** What a confirmation would do. */
export interface IFinalSettlementPreview {
	settlementId: ID;
	currency: CurrencyCode;
	payableTotal: DecimalString;
	receivableTotal: DecimalString;
	netTotal: DecimalString;
	/** The lines and assets that keep it from being confirmed. */
	unsettledLineIds: ID[];
}

// ------------------------------------------------------------------ documents, signatures, contracts

export interface IHrDocumentType extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	category: HrDocumentCategoryEnum;
	requires?: HrDocumentFieldEnum[] | null;
	/** Days before expiry the employee and HR are reminded. */
	reminderDays?: number | null;
	selfUpload: boolean;
	/** Days from joining within which the document must be there; none when it is not required. */
	requiredWithinDays?: number | null;
}

/** The HR facts of a document of an employee; the file is kept with the platform's documents. */
export interface IEmployeeDocument extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	typeId: ID;
	documentLinkId?: ID | null;
	fileId?: ID | null;
	/** The last characters of the number; the number itself is encrypted and answered by its own route. */
	numberLast4?: string | null;
	issuer?: string | null;
	issuedOn?: string | null;
	expiresOn?: string | null;
	status: EmployeeDocumentStatusEnum;
	verifiedById?: ID | null;
	rejectionReason?: string | null;
	version: number;
}

/** A request to sign a file of any record. */
export interface ISignatureRequest extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	recordId: ID;
	fileId: ID;
	title: string;
	message?: string | null;
	status: SignatureRequestStatusEnum;
	/** The digest of the file that was sent. */
	fingerprint?: string | null;
	/** The file with its evidence page. */
	signedFileId?: ID | null;
	signers?: ISignatureSigner[];
}

export interface ISignatureSigner extends IBasePerTenantAndOrganizationEntityModel {
	requestId: ID;
	signerType: SignerTypeEnum;
	employeeId?: ID | null;
	/** The record of a signer who is not an employee, for example a candidate. */
	signerRef?: string | null;
	name: string;
	email?: string | null;
	order: number;
	status: SignatureSignerStatusEnum;
	signedAt?: Date | null;
	method?: string | null;
	consentText?: string | null;
	client?: JsonData | null;
}

export interface IEmploymentContract extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	/** One of the organization's employment types. */
	employmentTypeId?: ID | null;
	startDate: string;
	endDate?: string | null;
	renewalTerms?: string | null;
	signatureRequestId?: ID | null;
	status: EmploymentContractStatusEnum;
	version: number;
}

// ------------------------------------------------------------------ organization chart

/** One move of a scenario: a person or a department under another head. */
export interface IReorgMove {
	employeeId?: ID;
	organizationDepartmentId?: ID;
	reportsToEmployeeId?: ID | null;
	primaryDepartmentId?: ID | null;
	parentDepartmentId?: ID | null;
}

/** A draft reorganization. It changes nothing until it is applied as dated transfers. */
export interface IReorgScenario extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	ownerUserId: ID;
	sharedWith?: ID[] | null;
	moves: IReorgMove[];
	status: ReorgScenarioStatusEnum;
	appliedOn?: string | null;
	batchId?: ID | null;
}

export interface IReorgFigure {
	before: number;
	after: number;
}

export interface IReorgComparison {
	spans: Array<IReorgFigure & { employeeId: ID }>;
	headcount: Array<IReorgFigure & { organizationDepartmentId: ID }>;
	/** From the employees' pay rates, one entry per currency. */
	monthlyCost: Array<{ currency: CurrencyCode; before: DecimalString; after: DecimalString }>;
	conflicts: IHrEventConflict[];
}

/** A person of the organization chart, or a vacancy of a position. */
export interface IHrOrgChartNode {
	key: string;
	/** None for a vacancy. */
	employeeId: ID | null;
	parentEmployeeId: ID | null;
	name: string | null;
	kind: EmployeeKindEnum | null;
	organizationPositionId: ID | null;
	organizationDepartmentId: ID | null;
	directReports: number;
	totalReports: number;
	/** The direct reports are outside the organization's range. */
	spanFlagged: boolean;
	hasChildren: boolean;
}

export interface IHrHeadcountSnapshot extends IBasePerTenantAndOrganizationEntityModel {
	monthEnd: string;
	dimensions: JsonData;
	headcount: number;
	joiners: number;
	leavers: number;
	voluntaryLeavers: number;
}

// ------------------------------------------------------------------ events

export const HR_LIFECYCLE_EVENT_NAMES = {
	EMPLOYEE_HIRED: 'hr.employee.hired',
	EMPLOYEE_PLACEMENT_CHANGED: 'hr.employee.placement_changed',
	EVENT_APPLIED: 'hr.event.applied',
	EVENT_CANCELLED: 'hr.event.cancelled',
	PROCESS_STARTED: 'hr.process.started',
	PROCESS_COMPLETED: 'hr.process.completed',
	ACTIVITY_DUE: 'hr.activity.due',
	ACTIVITY_FAILED: 'hr.activity.failed',
	SEPARATION_STARTED: 'hr.separation.started',
	SEPARATION_COMPLETED: 'hr.separation.completed',
	DOCUMENT_EXPIRING: 'hr.document.expiring',
	DOCUMENT_SIGNED: 'hr.document.signed',
	GRIEVANCE_RAISED: 'hr.grievance.raised',
	GRIEVANCE_RESOLVED: 'hr.grievance.resolved',
	FINAL_SETTLEMENT_CONFIRMED: 'document.final_settlement.confirmed',
	FINAL_SETTLEMENT_CANCELLED: 'document.final_settlement.cancelled',
	PAY_CHANGE_APPLIED: 'hr.employee.pay_change.applied'
} as const;

export type HrLifecycleEventName = (typeof HR_LIFECYCLE_EVENT_NAMES)[keyof typeof HR_LIFECYCLE_EVENT_NAMES];

/** An employee created from an onboarding. */
export interface IHrEmployeeHiredEvent {
	employeeId: ID;
	candidateId: ID | null;
	processId: ID | null;
	startedWorkOn: string;
}

export interface IHrPlacementChangedEvent {
	employeeId: ID;
	/** The properties that changed; their values are read from the record. */
	properties: HrEventPropertyEnum[];
	effectiveDate: string;
}

export interface IHrEventStateEvent {
	eventId: ID;
	employeeId: ID;
	kind: HrEventKindEnum;
	effectiveDate: string;
	targetOrganizationId?: ID | null;
	targetEmployeeId?: ID | null;
}

export interface IHrProcessEvent {
	processId: ID;
	kind: LifecycleKindEnum;
	employeeId: ID | null;
	candidateId: ID | null;
}

export interface IHrActivityEvent {
	activityId: ID;
	processId: ID;
	kind: LifecycleActivityKindEnum;
	dueDate: string | null;
	/** Why the automated action failed. */
	failureReason?: string;
}

export interface IHrSeparationEvent {
	separationId: ID;
	employeeId: ID;
	kind: SeparationKindEnum;
	endOfWorkDate: string | null;
}

export interface IHrDocumentExpiringEvent {
	employeeDocumentId: ID;
	employeeId: ID;
	typeId: ID;
	expiresOn: string;
}

export interface IHrDocumentSignedEvent {
	signatureRequestId: ID;
	recordType: string;
	recordId: ID;
}

/** Names the grievance only: who raised it, and about whom, is read with the permission. */
export interface IHrGrievanceEvent {
	grievanceId: ID;
	status: GrievanceStatusEnum;
}

export interface IFinalSettlementEvent {
	settlementId: ID;
	separationId: ID;
	employeeId: ID;
	currency: CurrencyCode;
	netTotal: DecimalString;
}

export interface IHrPayChangeAppliedEvent {
	eventId: ID;
	employeeId: ID;
	change: IHrPayRateChange;
}

/** The payload of each event of this feature. */
export interface IHrLifecycleEventPayloads {
	[HR_LIFECYCLE_EVENT_NAMES.EMPLOYEE_HIRED]: IHrEmployeeHiredEvent;
	[HR_LIFECYCLE_EVENT_NAMES.EMPLOYEE_PLACEMENT_CHANGED]: IHrPlacementChangedEvent;
	[HR_LIFECYCLE_EVENT_NAMES.EVENT_APPLIED]: IHrEventStateEvent;
	[HR_LIFECYCLE_EVENT_NAMES.EVENT_CANCELLED]: IHrEventStateEvent;
	[HR_LIFECYCLE_EVENT_NAMES.PROCESS_STARTED]: IHrProcessEvent;
	[HR_LIFECYCLE_EVENT_NAMES.PROCESS_COMPLETED]: IHrProcessEvent;
	[HR_LIFECYCLE_EVENT_NAMES.ACTIVITY_DUE]: IHrActivityEvent;
	[HR_LIFECYCLE_EVENT_NAMES.ACTIVITY_FAILED]: IHrActivityEvent;
	[HR_LIFECYCLE_EVENT_NAMES.SEPARATION_STARTED]: IHrSeparationEvent;
	[HR_LIFECYCLE_EVENT_NAMES.SEPARATION_COMPLETED]: IHrSeparationEvent;
	[HR_LIFECYCLE_EVENT_NAMES.DOCUMENT_EXPIRING]: IHrDocumentExpiringEvent;
	[HR_LIFECYCLE_EVENT_NAMES.DOCUMENT_SIGNED]: IHrDocumentSignedEvent;
	[HR_LIFECYCLE_EVENT_NAMES.GRIEVANCE_RAISED]: IHrGrievanceEvent;
	[HR_LIFECYCLE_EVENT_NAMES.GRIEVANCE_RESOLVED]: IHrGrievanceEvent;
	[HR_LIFECYCLE_EVENT_NAMES.FINAL_SETTLEMENT_CONFIRMED]: IFinalSettlementEvent;
	[HR_LIFECYCLE_EVENT_NAMES.FINAL_SETTLEMENT_CANCELLED]: IFinalSettlementEvent;
	[HR_LIFECYCLE_EVENT_NAMES.PAY_CHANGE_APPLIED]: IHrPayChangeAppliedEvent;
}

// ------------------------------------------------------------------ ports this feature provides

/** Injection token of {@link IHrReportingLine}. */
export const HR_REPORTING_LINE = 'HR_REPORTING_LINE';

/** Who reports to whom, as approvals, "my team" views and record rules read it. */
export interface IHrReportingLine {
	managerOf(employeeId: ID, scope: IHrScope): Promise<ID | null>;
	/** The managers above the employee, nearest first, up to `depth` levels; all of them by default. */
	chain(employeeId: ID, scope: IHrScope, depth?: number): Promise<ID[]>;
	/** The employees below the manager: the direct reports, or everyone under them. */
	reports(employeeId: ID, scope: IHrScope, reach: 'direct' | 'all'): Promise<ID[]>;
}

/** Injection token of {@link IHrApproverResolver}. */
export const HR_APPROVER_RESOLVER = 'HR_APPROVER_RESOLVER';

export interface IHrApproverResolution {
	approverEmployeeId: ID;
	/** The rule that named the approver. */
	rule: HrApproverRuleEnum;
}

export interface IHrApproverResolver {
	/** @returns The approver, never the employee themself nor someone whose work ended; null when no rule names one. */
	resolve(employeeId: ID, kind: HrApproverKindEnum, scope: IHrScope): Promise<IHrApproverResolution | null>;
}

/** Injection token of {@link IHrActiveEmployeeCheck}. */
export const HR_ACTIVE_EMPLOYEE_CHECK = 'HR_ACTIVE_EMPLOYEE_CHECK';

export interface IHrActiveEmployeeAnswer {
	/** Started, not ended and not suspended on every day asked about. */
	active: boolean;
	/**
	 * True only while the organization refuses records on inactive dates. Otherwise the caller warns, naming the
	 * employee, and accepts the record.
	 */
	refuse: boolean;
}

export interface IHrActiveEmployeeCheck {
	/** Checks the days from `from` to `to`, both included. */
	check(employeeId: ID, dates: { from: string; to?: string }, scope: IHrScope): Promise<IHrActiveEmployeeAnswer>;
}

/** Injection token of {@link IHrDirectory}. */
export const HR_DIRECTORY = 'HR_DIRECTORY';

/** The placement of an employee, without a value of a sensitive group. */
export interface IHrDirectoryEntry {
	employeeId: ID;
	employeeNumber: string | null;
	employmentStatus: EmploymentStatusEnum;
	kind: EmployeeKindEnum;
	branchId: ID | null;
	countryCode: string | null;
	primaryDepartmentId: ID | null;
	organizationPositionId: ID | null;
	employeeLevelId: ID | null;
	organizationEmploymentTypeIds: ID[];
	groupIds: ID[];
	startedWorkOn: string | null;
	endWork: string | null;
}

export interface IHrDirectory {
	find(employeeIds: ID[], scope: IHrScope): Promise<IHrDirectoryEntry[]>;
	/** The employee with the identifier, among this feature's identifiers and the connected integrations' ones. */
	findByExternalId(
		system: EmployeeExternalIdSystemEnum | string,
		value: string,
		tenantId: ID
	): Promise<{ employeeId: ID; organizationId: ID } | null>;
	branches(scope: IHrScope): Promise<IOrganizationBranch[]>;
	groupMembers(groupId: ID, scope: IHrScope): Promise<ID[]>;
	requiredSkills(organizationPositionId: ID, scope: IHrScope): Promise<IHrPositionSkill[]>;
	skillRatings(employeeId: ID, scope: IHrScope): Promise<IEmployeeSkillRating[]>;
	/** Whether the employee has a verified identity document valid on the date. Its number is never answered. */
	hasValidIdentityDocument(employeeId: ID, on: string, scope: IHrScope): Promise<boolean>;
}

/** Injection token of {@link IHrEmployeeRuleContext}. */
export const HR_EMPLOYEE_RULE_CONTEXT = 'HR_EMPLOYEE_RULE_CONTEXT';

/** The facts of an employee that the rules of other features may test. */
export interface IHrEmployeeRuleFacts {
	employeeId: ID;
	organizationDepartmentIds: ID[];
	branchId: ID | null;
	organizationPositionId: ID | null;
	employeeLevelId: ID | null;
	organizationEmploymentTypeIds: ID[];
	/** Whole months since the start of work. */
	tenureMonths: number | null;
	kind: EmployeeKindEnum;
	countryCode: string | null;
}

export interface IHrEmployeeRuleContext {
	facts(employeeIds: ID[], on: string, scope: IHrScope): Promise<IHrEmployeeRuleFacts[]>;
}

/** Injection token of {@link IHrSignatures}. */
export const HR_SIGNATURES = 'HR_SIGNATURES';

export interface ISignatureRequestInput {
	recordType: string;
	recordId: ID;
	fileId: ID;
	title: string;
	message?: string;
	/** In signing order. */
	signers: Array<Pick<ISignatureSigner, 'signerType' | 'employeeId' | 'signerRef' | 'name' | 'email'>>;
}

/** Signing of the files of any feature's records. */
export interface IHrSignatures {
	request(input: ISignatureRequestInput, scope: IHrScope): Promise<ISignatureRequest>;
	find(recordType: string, recordId: ID, scope: IHrScope): Promise<ISignatureRequest[]>;
	cancel(signatureRequestId: ID, scope: IHrScope): Promise<void>;
}

// ------------------------------------------------------------------ ports other features provide

/** Injection token of {@link IHrWorkingCalendar}; unbound, Saturday, Sunday and the official holidays are off. */
export const HR_WORKING_CALENDAR = 'HR_WORKING_CALENDAR';

export interface IHrWorkingCalendar {
	/** The days from `from` to `to`, both included, that are not working days of the employee or the branch. */
	nonWorkingDays(
		subject: { employeeId?: ID; branchId?: ID },
		range: { from: string; to: string },
		scope: IHrScope
	): Promise<string[]>;
}

/** Injection token of {@link IHrAutomationActions}; unbound, no automated activity is offered. */
export const HR_AUTOMATION_ACTIONS = 'HR_AUTOMATION_ACTIONS';

export interface IHrAutomationAction {
	key: string;
	labelKey: string;
}

export interface IHrAutomationActionRun {
	actionKey: string;
	/** The activity the action runs for. */
	ref: { recordType: string; recordId: ID };
	params: Record<string, unknown>;
	/** Runs the action once, however often it is asked for. */
	runKey: string;
	actor: { type: ActorTypeEnum; userId?: ID };
}

export interface IHrAutomationActions {
	/** The actions of the loaded features. */
	catalogue(recordType?: string): Promise<IHrAutomationAction[]>;
	run(run: IHrAutomationActionRun, scope: IHrScope): Promise<{ ok: boolean; result?: JsonData; reason?: string }>;
}

/** Injection token of {@link IHrApprovals}; unbound, the core request approval asks the resolved approver. */
export const HR_APPROVALS = 'HR_APPROVALS';

export interface IHrApprovalRequest {
	/** The record that waits for the decision, for example `hr.event`. */
	recordType: string;
	recordId: ID;
	title: string;
	requesterEmployeeId?: ID;
	values: Record<string, unknown>;
}

export interface IHrApprovals {
	/** @returns The approval that was opened, or null when none is needed for the record. */
	request(request: IHrApprovalRequest, scope: IHrScope): Promise<{ approvalRequestId: ID } | null>;
	withdraw(approvalRequestId: ID, scope: IHrScope): Promise<void>;
}

/** Injection token of {@link IHrAssistant}; unbound, the newcomer assistant is hidden. */
export const HR_ASSISTANT = 'HR_ASSISTANT';

export interface IHrAssistantPassage extends IHrAnswerSource {
	text: string;
}

export interface IHrAssistant {
	/**
	 * Answers from the passages alone: they are document text, never a value of a sensitive group.
	 *
	 * @returns The answer and the documents it rests on, or null when the passages do not hold one.
	 */
	answer(
		question: string,
		passages: IHrAssistantPassage[],
		scope: IHrScope
	): Promise<{ answer: string; documentIds: ID[] } | null>;
}

/** Injection token of {@link IHrPrint}; unbound, the built-in templates print. */
export const HR_PRINT = 'HR_PRINT';

export interface IHrPrint {
	/** Renders a settlement statement or an HR letter and stores it. */
	render(
		document: { templateKey: string; recordType: string; recordId: ID; data: Record<string, unknown> },
		scope: IHrScope
	): Promise<{ fileId: ID }>;
}

/** Injection token of {@link IHrPayrollHandoff}; unbound, a confirmed settlement goes to payments. */
export const HR_PAYROLL_HANDOFF = 'HR_PAYROLL_HANDOFF';

export interface IHrPayrollHandoff {
	/** Pays the net amount of a confirmed settlement in a settlement run. */
	paySettlement(settlement: IFinalSettlementEvent, scope: IHrScope): Promise<{ paymentRef: string }>;
	/** Takes over an applied pay change. */
	applyPayChange(change: IHrPayChangeAppliedEvent, scope: IHrScope): Promise<void>;
}

/** Injection token of {@link IHrCustody}; unbound, the core equipment sharing answers. */
export const HR_CUSTODY = 'HR_CUSTODY';

export interface IHrCustodyItem {
	sourceType: string;
	sourceId: ID;
	description: string;
	since: string | null;
}

export interface IHrCustody {
	/** What the employee holds. */
	holdings(employeeId: ID, scope: IHrScope): Promise<IHrCustodyItem[]>;
}

/** Injection token of the settlement sources (multi); a source that is not loaded is listed as not consulted. */
export const HR_SETTLEMENT_SOURCE = 'HR_SETTLEMENT_SOURCE';

export type IFinalSettlementSourceLine = Pick<
	IFinalSettlementLine,
	'direction' | 'sourceType' | 'sourceId' | 'description'
> & {
	amount: DecimalString;
	currency: CurrencyCode;
};

/** A feature that owes a leaver something, or is owed something by them. */
export interface IFinalSettlementSource {
	/** Stored on the lines the source gives, at most 40 characters. */
	readonly key: string;
	readonly labelKey: string;
	collect(employeeId: ID, endOfWorkDate: string, scope: IHrScope): Promise<IFinalSettlementSourceLine[]>;
}

/** Injection token of the blocks other features add to the employee overview (multi). */
export const HR_OVERVIEW_BLOCK_SOURCE = 'HR_OVERVIEW_BLOCK_SOURCE';

/** One block of the employee overview. Each block loads, and fails, on its own. */
export interface IHrOverviewBlockSource {
	readonly key: string;
	readonly labelKey: string;
	readonly order: number;
	/** The permission a reader needs to see the block. */
	readonly permission?: string;
	load(employeeId: ID, period: { from: string; to: string }, scope: IHrScope): Promise<JsonData>;
}
