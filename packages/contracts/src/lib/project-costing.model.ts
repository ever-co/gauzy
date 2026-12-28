import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IEmployee, IEmployeeLevel } from './employee.model';
import { IExpenseCategory } from './expense-category.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IOrganizationContact } from './organization-contact.model';
import { IOrganizationDepartment } from './organization-department.model';
import { IOrganizationProjectModule } from './organization-project-module.model';
import { IOrganizationProject } from './organization-projects.model';
import { ProjectBillingEnum } from './organization.model';
import { IRecurrenceRule, RecurrenceHolidayPolicy } from './recurrence.model';
import { ITask } from './task.model';
import { TaskPriorityEnum } from './task-priority.model';
import { ITaskTemplate, ITaskTemplateInstantiation, TaskTemplateDependencyKindEnum } from './task-template.model';
import { ITimeLog, ITimesheet } from './timesheet.model';

/**
 * Project costing and billing: what a project costs, what it is budgeted at, how far along it is and what it bills.
 *
 * Everything here stands beside the existing projects, tasks, time logs and timesheets, by their ids: none of them
 * is copied, and none of their fields changes meaning. Amounts and rates are decimal strings, hours are decimal
 * strings, durations read from the timer are whole seconds, days are `YYYY-MM-DD` and months `YYYY-MM`.
 *
 * The ports are shapes only: the plugin keeps the token of each, and the shapes of the time tracking and task guards
 * stay with the core code that calls them.
 */

// ------------------------------------------------------------------ permissions, settings and errors

/** The permissions project costing adds. The existing project, task, timer and timesheet permissions stay as they are. */
export const PROJECT_COSTING_PERMISSIONS = {
	PROJECT_COSTING_SETTINGS_EDIT: 'PROJECT_COSTING_SETTINGS_EDIT',
	PROJECT_TYPES_EDIT: 'PROJECT_TYPES_EDIT',
	PROJECT_TEMPLATES_EDIT: 'PROJECT_TEMPLATES_EDIT',
	PROJECT_ACTIVITY_TYPES_EDIT: 'PROJECT_ACTIVITY_TYPES_EDIT',
	PROJECT_RATES_VIEW: 'PROJECT_RATES_VIEW',
	PROJECT_RATES_EDIT: 'PROJECT_RATES_EDIT',
	PROJECT_COSTS_VIEW: 'PROJECT_COSTS_VIEW',
	PROJECT_BILLING_HOURS_EDIT: 'PROJECT_BILLING_HOURS_EDIT',
	PROJECT_TIMESHEETS_REOPEN: 'PROJECT_TIMESHEETS_REOPEN',
	PROJECT_BUDGETS_VIEW: 'PROJECT_BUDGETS_VIEW',
	PROJECT_BUDGETS_EDIT: 'PROJECT_BUDGETS_EDIT',
	PROJECT_BUDGETS_APPROVE: 'PROJECT_BUDGETS_APPROVE',
	PROJECT_BILLING_PLAN_EDIT: 'PROJECT_BILLING_PLAN_EDIT',
	PROJECT_ALLOCATIONS_VIEW: 'PROJECT_ALLOCATIONS_VIEW',
	PROJECT_ALLOCATIONS_EDIT: 'PROJECT_ALLOCATIONS_EDIT',
	PROJECT_UPDATES_MANAGE: 'PROJECT_UPDATES_MANAGE',
	PROJECT_COSTING_REPORTS_VIEW: 'PROJECT_COSTING_REPORTS_VIEW'
} as const;

export type ProjectCostingPermission = (typeof PROJECT_COSTING_PERMISSIONS)[keyof typeof PROJECT_COSTING_PERMISSIONS];

/** The settings of an organization's project costing, in the platform settings store. */
export const PROJECT_COSTING_SETTING_KEYS = {
	COST_RATE_ORDER: 'projectCosting.costRateOrder',
	BILL_RATE_MODE: 'projectCosting.billRateMode',
	LOCK_APPROVED_TIME: 'projectCosting.lockApprovedTime',
	REFUSE_SELF_APPROVAL: 'projectCosting.refuseSelfApproval',
	DEPENDENCY_ENFORCEMENT: 'projectCosting.dependencyEnforcement',
	CLOSED_TASK_TIME: 'projectCosting.closedTaskTime',
	RESCHEDULING: 'projectCosting.rescheduling',
	MARGIN_REVENUE_BASIS: 'projectCosting.marginRevenueBasis',
	HEALTH_AT_RISK_PERCENT: 'projectCosting.healthAtRiskPercent',
	HEALTH_OVER_PERCENT: 'projectCosting.healthOverPercent',
	MIRROR_BUDGET: 'projectCosting.mirrorBudget',
	BUDGET_SOURCE: 'projectCosting.budgetSource',
	PROJECT_CODE_SERIES_KEY: 'projectCosting.projectCodeSeriesKey',
	BUDGET_THRESHOLDS: 'projectCosting.budgetThresholds',
	EVIDENCE_ACTIVITY_LEVEL: 'projectCosting.evidenceActivityLevel',
	EVIDENCE_SCREENSHOTS: 'projectCosting.evidenceScreenshots',
	SUBMISSION_REMINDER_DAYS: 'projectCosting.submissionReminderDays'
} as const;

/** The reasons project costing refuses a request, beside the platform's own codes. */
export enum ProjectCostingErrorCode {
	PROJECT_TEMPLATE_INACTIVE = 'PROJECT_TEMPLATE_INACTIVE',
	PROJECT_OPEN_TASKS = 'PROJECT_OPEN_TASKS',
	TASK_DEPENDENCY_CYCLE = 'TASK_DEPENDENCY_CYCLE',
	TASK_PREDECESSOR_OPEN = 'TASK_PREDECESSOR_OPEN',
	TASK_PARENT_DONE = 'TASK_PARENT_DONE',
	TASK_CLOSED_NO_TIME = 'TASK_CLOSED_NO_TIME',
	TIMESHEET_LOCKED = 'TIMESHEET_LOCKED',
	TIMESHEET_SELF_APPROVAL = 'TIMESHEET_SELF_APPROVAL',
	BUDGET_APPROVED_IMMUTABLE = 'BUDGET_APPROVED_IMMUTABLE',
	BILLING_PLAN_OVER_100 = 'BILLING_PLAN_OVER_100',
	RATE_NOT_FOUND = 'RATE_NOT_FOUND'
}

/** A place a log's cost rate may come from; the organization orders them, and the first that answers wins. */
export enum ProjectCostRateStep {
	/** The card of the employee with the log's activity type. */
	EMPLOYEE_ACTIVITY_CARD = 'EMPLOYEE_ACTIVITY_CARD',
	/** The card of the employee, whatever the activity type. */
	EMPLOYEE_CARD = 'EMPLOYEE_CARD',
	/** The card of the employee's level with the log's activity type. */
	LEVEL_ACTIVITY_CARD = 'LEVEL_ACTIVITY_CARD',
	/** The default cost rate of the activity type. */
	ACTIVITY_DEFAULT = 'ACTIVITY_DEFAULT',
	/** The cost per hour payroll computes for the employee. */
	PAYROLL = 'PAYROLL',
	/** The pay rate stored on the log when it was tracked. */
	LOG_PAY_RATE = 'LOG_PAY_RATE'
}

/** Which bill rate a new log takes. */
export enum ProjectBillRateMode {
	/** The rates the platform resolves today; a card fills in only where they find none. */
	EXISTING_FIRST = 'EXISTING_FIRST',
	/** The rate of the activity type and client cards first. */
	ACTIVITY_FIRST = 'ACTIVITY_FIRST'
}

/** What happens when a task moves on while a task it depends on is open. */
export enum ProjectDependencyEnforcement {
	OFF = 'OFF',
	WARN = 'WARN',
	BLOCK = 'BLOCK'
}

/** What happens when time is started or entered on a completed or cancelled task. */
export enum ProjectClosedTaskTime {
	ALLOW = 'ALLOW',
	WARN = 'WARN',
	REFUSE = 'REFUSE'
}

/** Whether a moved task moves its successors at once, or proposes it. */
export enum ProjectReschedulingMode {
	AUTOMATIC = 'AUTOMATIC',
	PROPOSED = 'PROPOSED'
}

/** The revenue a project's margin is computed from. */
export enum ProjectRevenueBasis {
	BILLED = 'BILLED',
	RECOGNIZED = 'RECOGNIZED',
	BILLED_PLUS_BILLABLE = 'BILLED_PLUS_BILLABLE'
}

/** Which budget governs a project: its own, or the accounting budget kept on the project. */
export enum ProjectBudgetSource {
	PROJECT = 'PROJECT',
	ACCOUNTING = 'ACCOUNTING'
}

// ------------------------------------------------------------------ project types and profiles

/** How a project's progress is read. */
export enum ProjectProgressMethod {
	/** Typed, 0 to 100. */
	MANUAL = 'MANUAL',
	/** The share of tasks that are done or cancelled. */
	TASK_COUNT = 'TASK_COUNT',
	/** The average progress of the tasks. */
	TASK_AVERAGE = 'TASK_AVERAGE',
	/** The average progress of the tasks, each counted by its weight. */
	WEIGHTED = 'WEIGHTED',
	/** The hours tracked against the hours tracked plus the estimate still open. */
	EFFORT = 'EFFORT'
}

/** Where a project's contract value comes from. */
export enum ProjectContractSource {
	TYPED = 'TYPED',
	/** The sales orders linked to the project. */
	ORDERS = 'ORDERS'
}

export enum ProjectHealth {
	ON_TRACK = 'ON_TRACK',
	AT_RISK = 'AT_RISK',
	OFF_TRACK = 'OFF_TRACK'
}

/** A kind of project: what new projects of it start with, and what lists and reports group by. */
export interface IProjectType extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique among the organization's types that are not deleted. */
	name: string;
	description?: string | null;
	/** The template a new project of the type starts from. */
	defaultTemplateId?: ID | null;
	defaultTemplate?: ITaskTemplate | null;
	/** None: new projects start with the manual method. */
	defaultProgressMethod?: ProjectProgressMethod | null;
	defaultBillingMethod?: ProjectBillingEnum | null;
}

export type IProjectTypeCreateInput = Pick<IProjectType, 'name'> &
	Partial<
		Pick<
			IProjectType,
			| 'description'
			| 'defaultTemplateId'
			| 'defaultProgressMethod'
			| 'defaultBillingMethod'
			| 'isActive'
			| 'organizationId'
			| 'tenantId'
		>
	>;

export type IProjectTypeUpdateInput = Partial<IProjectTypeCreateInput>;

/** One reason behind a project's health, with the figure it was judged on. */
export interface IProjectHealthReason {
	/** The rule that found it, for example a budget line about to run out. */
	code: string;
	health: ProjectHealth;
	/** The figure the rule read, and the one it was compared with. */
	value?: DecimalString;
	limit?: DecimalString;
	/** The budget line, task or milestone it is about. */
	recordId?: ID;
}

/**
 * What project costing knows of a project, one row per project. The project itself keeps its name, dates, status,
 * billing method, single budget and members; a project without a profile has none of these facts yet.
 */
export interface IProjectProfile extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	organizationProject?: IOrganizationProject;
	projectTypeId?: ID | null;
	projectType?: IProjectType | null;
	priority?: TaskPriorityEnum | null;
	departmentId?: ID | null;
	department?: IOrganizationDepartment | null;
	contractValue?: DecimalString | null;
	contractCurrency?: CurrencyCode | null;
	contractSource: ProjectContractSource;
	progressMethod: ProjectProgressMethod;
	/** With the manual method: the progress typed, 0 to 100. */
	manualProgress?: DecimalString | null;
	/** 0 to 100, by the method. */
	progress: DecimalString;
	/** When the first time was tracked. */
	actualStart?: Date | null;
	/** When the last time was tracked, once the project is completed. */
	actualEnd?: Date | null;
	trackedSeconds: number;
	/** On timesheets that were approved. */
	approvedSeconds: number;
	billableSeconds: number;
	/** On an invoice. */
	billedSeconds: number;
	/** The activity type of time tracked on the project without one. */
	defaultActivityTypeId?: ID | null;
	currentBaselineId?: ID | null;
	/** None until it was judged. */
	health?: ProjectHealth | null;
	healthReasons?: IProjectHealthReason[] | null;
	/** Raised on every save, so that a save made on an older one is told so. */
	version: number;
}

/** A sales order the project carries out; several orders may stand behind one project. */
export interface IProjectSalesOrderLink extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	organizationProject?: IOrganizationProject;
	salesOrderId: ID;
}

/** A person of the client who follows a project. */
export interface IProjectStakeholder extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	organizationProject?: IOrganizationProject;
	/** The person's contact; their company is the one the contact buys for. */
	organizationContactId: ID;
	organizationContact?: IOrganizationContact;
	canSeeTime: boolean;
	canSeeFiles: boolean;
	receivesUpdates: boolean;
	/** When the welcome email went out; it goes out once. */
	welcomedAt?: Date | null;
	revokedAt?: Date | null;
}

// ------------------------------------------------------------------ project templates

/** Where a project template comes from. */
export enum ProjectTemplateSource {
	MANUAL = 'MANUAL',
	/** Saved from an existing project. */
	PROJECT = 'PROJECT',
	/** Drafted by the assistant and saved by a user. */
	ASSISTANT = 'ASSISTANT'
}

export interface IProjectTemplateModule {
	/** Unique within the template; its tasks name it by this key. */
	key: string;
	name: string;
	description?: string;
}

export interface IProjectTemplateMemberRole {
	roleId: ID;
	/** How many people of the role the project needs. */
	count?: number;
	isManager?: boolean;
}

export interface IProjectTemplateBudgetLine {
	kind: ProjectBudgetLineKind;
	description?: string;
	workActivityTypeId?: ID;
	employeeLevelId?: ID;
	moduleKey?: string;
	expenseCategoryId?: ID;
	hours?: DecimalString;
	amount?: DecimalString;
}

export interface IProjectTemplateBillingEntry {
	description: string;
	trigger: ProjectBillingTrigger;
	/** With a task trigger: the template task, by key. */
	taskKey?: string;
	/** With a module trigger: the template module, by key. */
	moduleKey?: string;
	/** With a date trigger: working days from the start of the project. */
	offsetDays?: number;
	/** Out of 100, of the contract value. */
	percent?: DecimalString;
	amount?: DecimalString;
	needsAcceptance?: boolean;
}

/** What a project template holds beside its core tasks and dependencies. */
export interface IProjectTemplateDetail extends IBasePerTenantAndOrganizationEntityModel {
	taskTemplateId: ID;
	taskTemplate?: ITaskTemplate;
	projectTypeId?: ID | null;
	modules?: IProjectTemplateModule[];
	memberRoles?: IProjectTemplateMemberRole[];
	/** The project whose task statuses a new project copies. */
	statusSourceProjectId?: ID | null;
	budgetLines?: IProjectTemplateBudgetLine[];
	billingEntries?: IProjectTemplateBillingEntry[];
	source: ProjectTemplateSource;
}

// ------------------------------------------------------------------ task planning

export enum TaskProgressSource {
	MANUAL = 'MANUAL',
	/** From the task's status and its children. */
	DERIVED = 'DERIVED'
}

/** What planning knows of a task, one row per task; the task keeps its status, dates and estimate. */
export interface ITaskPlan extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	task?: ITask;
	/** None: the default of its issue type. */
	weight?: DecimalString | null;
	/** 0 to 100. */
	progress?: DecimalString | null;
	progressSource: TaskProgressSource;
	isMilestone: boolean;
	completedById?: ID | null;
	completedAt?: Date | null;
	/** Working days. */
	durationDays?: number | null;
	rescheduledAt?: Date | null;
	version: number;
}

/** What the tasks of an issue type start with. */
export interface IIssueTypeDefault extends IBasePerTenantAndOrganizationEntityModel {
	issueTypeId: ID;
	weight?: DecimalString | null;
	workActivityTypeId?: ID | null;
}

/** How an existing "blocks" link ties its two tasks, and with how many working days between them. */
export interface ITaskDependency extends IBasePerTenantAndOrganizationEntityModel {
	taskLinkedIssueId: ID;
	predecessorTaskId: ID;
	successorTaskId: ID;
	kind: TaskTemplateDependencyKindEnum;
	/** Working days; negative for an overlap. */
	lagDays: number;
}

export enum TaskRecurrenceMode {
	/** On the days of the rule. */
	SCHEDULE = 'SCHEDULE',
	/** Counted from the day the previous occurrence was completed. */
	ON_COMPLETION = 'ON_COMPLETION'
}

/** Makes a new task from a pattern task on each occurrence of a rule. */
export interface ITaskRecurrence extends IRecurrenceRule, IBasePerTenantAndOrganizationEntityModel {
	/** The pattern: each occurrence copies its fields. */
	taskId: ID;
	mode: TaskRecurrenceMode;
	timeZone: string;
	holidayPolicy: RecurrenceHolidayPolicy;
	/** The next occurrence, `YYYY-MM-DD`; none once the rule has ended. */
	nextOn?: string | null;
	/** The task the last occurrence made. */
	lastTaskId?: ID | null;
}

/** The task dates, estimates and budget of a project as they were on one day, kept to compare with. */
export interface IProjectBaseline extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	name: string;
	takenAt: Date;
	takenById?: ID | null;
	budgetVersionId?: ID | null;
	tasks?: IProjectBaselineTask[];
}

export interface IProjectBaselineTask extends IBasePerTenantAndOrganizationEntityModel {
	baselineId: ID;
	taskId: ID;
	startDate?: Date | null;
	dueDate?: Date | null;
	/** Seconds, as the task states its estimate. */
	estimate?: number | null;
	weight?: DecimalString | null;
	plannedValue?: DecimalString | null;
}

// ------------------------------------------------------------------ activity types, rates and the cost of time

/**
 * What kind of work time is spent on (design, review, travel). Named apart from the applications and sites the timer
 * records as activities.
 */
export interface IWorkActivityType extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique among the organization's activity types that are not deleted. */
	name: string;
	code?: string | null;
	/** Whether time of the type is billable unless the log says otherwise. */
	isBillable: boolean;
	/** Whether time of the type counts as productive in utilization. */
	isProductive: boolean;
	/** Per hour, in `currency`; none when the type sets no cost. */
	costRate?: DecimalString | null;
	/** Per hour, in `currency`; none when the type sets no price. */
	billRate?: DecimalString | null;
	currency?: CurrencyCode | null;
	/** The type of time nothing else decides. */
	isDefault: boolean;
}

export type IWorkActivityTypeCreateInput = Pick<IWorkActivityType, 'name'> &
	Partial<
		Pick<
			IWorkActivityType,
			| 'code'
			| 'isBillable'
			| 'isProductive'
			| 'costRate'
			| 'billRate'
			| 'currency'
			| 'isDefault'
			| 'isActive'
			| 'organizationId'
			| 'tenantId'
		>
	>;

export type IWorkActivityTypeUpdateInput = Partial<IWorkActivityTypeCreateInput>;

/** Who and what a rate card is for: each part left out matches anyone, or anything. */
export interface IRateCardScope {
	employeeId?: ID | null;
	employeeLevelId?: ID | null;
	workActivityTypeId?: ID | null;
	organizationProjectId?: ID | null;
	organizationContactId?: ID | null;
}

/** Rates per hour from a day on, for an employee, a level, an activity type, a project, a client, or a mix of them. */
export interface IRateCard extends IRateCardScope, IBasePerTenantAndOrganizationEntityModel {
	employee?: IEmployee | null;
	employeeLevel?: IEmployeeLevel | null;
	workActivityType?: IWorkActivityType | null;
	organizationProject?: IOrganizationProject | null;
	organizationContact?: IOrganizationContact | null;
	costRate?: DecimalString | null;
	billRate?: DecimalString | null;
	/** What the employee is paid per hour on the project; payroll reads it. */
	payRate?: DecimalString | null;
	currency: CurrencyCode;
	/** The first day the card applies, `YYYY-MM-DD`; it applies until a newer card of the same scope does. */
	effectiveFrom: string;
	note?: string | null;
	/** The scope as one text, so that one scope has one card per day. */
	scopeKey: string;
}

export type IRateCardCreateInput = IRateCardScope &
	Pick<IRateCard, 'currency' | 'effectiveFrom'> &
	Partial<Pick<IRateCard, 'costRate' | 'billRate' | 'payRate' | 'note' | 'organizationId' | 'tenantId'>>;

export type IRateCardUpdateInput = Partial<IRateCardCreateInput>;

/** How a log came to its activity type. */
export enum TimeActivitySource {
	/** Chosen in a client that offers it, or changed later. */
	CHOSEN = 'CHOSEN',
	/** From the issue type of the log's task. */
	ISSUE_TYPE = 'ISSUE_TYPE',
	PROJECT = 'PROJECT',
	EMPLOYEE = 'EMPLOYEE',
	ORGANIZATION = 'ORGANIZATION'
}

/** What the cost rate of a log was taken from. */
export enum TimeCostSource {
	/** A rate card. */
	CARD = 'CARD',
	/** The default of the activity type. */
	ACTIVITY = 'ACTIVITY',
	/** The cost per hour payroll computes. */
	PAYROLL = 'PAYROLL',
	/** The pay rate stored on the log. */
	PAY_RATE = 'PAY_RATE',
	/** Nothing priced it: the log costs nothing until a rate is added. */
	NONE = 'NONE'
}

/** What a bill rate that replaces the log's own was taken from. */
export enum TimeBillSource {
	CARD = 'CARD',
	ACTIVITY = 'ACTIVITY'
}

/** Where a log stands in the approval of its timesheet. */
export enum TimeCostApprovalState {
	/** Its timesheet was not submitted. */
	OPEN = 'OPEN',
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	DENIED = 'DENIED'
}

/**
 * What a time log cost, one row per log: only what the log does not store. The rates the log is billed at stay on the
 * log; `billRateOverride` is set only where they hold none, or where the organization puts activity rates first.
 */
export interface ITimeLogCost extends IBasePerTenantAndOrganizationEntityModel {
	timeLogId: ID;
	timeLog?: ITimeLog;
	employeeId?: ID | null;
	employee?: IEmployee | null;
	organizationProjectId?: ID | null;
	organizationProject?: IOrganizationProject | null;
	taskId?: ID | null;
	task?: ITask | null;
	timesheetId?: ID | null;
	timesheet?: ITimesheet | null;
	/** The day the log started, in the organization's time zone. */
	logDate: string;
	workActivityTypeId?: ID | null;
	workActivityType?: IWorkActivityType | null;
	activitySource?: TimeActivitySource | null;
	seconds: number;
	/** The seconds to bill, where they differ from the seconds worked. */
	billingSeconds?: number | null;
	/** Why they differ. */
	billingReason?: string | null;
	/** Per hour, in `costCurrency`. */
	costRate: DecimalString;
	costCurrency: CurrencyCode;
	/** From `costCurrency` to the organization's currency, on the day of the log. */
	costRateToOrg: DecimalString;
	/** In the organization's currency. */
	costAmount: DecimalString;
	costSource: TimeCostSource;
	/** With the card source. */
	rateCardId?: ID | null;
	rateCard?: IRateCard | null;
	billRateOverride?: DecimalString | null;
	billSource?: TimeBillSource | null;
	/** What approved overtime of the day multiplies the cost by. */
	overtimeMultiplier?: DecimalString | null;
	approvalState: TimeCostApprovalState;
	/** When the cost was last computed again, after it was first. */
	recostedAt?: Date | null;
	/** Raised each time the cost changes. */
	version: number;
}

/** One rule the rate of a log was looked up with, and what it answered. */
export interface IRateExplanationStep {
	step: ProjectCostRateStep;
	/** Whether this step gave the rate. */
	matched: boolean;
	rate?: DecimalString;
	currency?: CurrencyCode;
	rateCardId?: ID;
}

/** Why a log costs and bills what it does. */
export interface IRateExplanation {
	/** None when a day, an employee and a project were asked about instead of a log. */
	timeLogId?: ID;
	/** `YYYY-MM-DD`. */
	date: string;
	workActivityTypeId?: ID | null;
	activitySource?: TimeActivitySource | null;
	/** In the order they were tried. */
	steps: IRateExplanationStep[];
	cost: {
		rate: DecimalString;
		currency: CurrencyCode;
		source: TimeCostSource;
		rateToOrg: DecimalString;
		overtimeMultiplier?: DecimalString;
		/** Per hour, in the organization's currency. */
		rateInOrgCurrency: DecimalString;
	};
	bill: {
		rate: DecimalString;
		currency: CurrencyCode;
		/** None: the rate stored on the log. */
		source?: TimeBillSource | null;
	};
}

// ------------------------------------------------------------------ timesheet approval by project

export enum TimesheetPortionState {
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	DENIED = 'DENIED'
}

/** Whether the existing timesheet status action decided a portion in place of its approvers. */
export enum TimesheetPortionOverride {
	NONE = 'NONE',
	STATUS_ROUTE = 'STATUS_ROUTE'
}

/** What a decision does to a portion. */
export enum TimesheetPortionDecision {
	APPROVE = 'APPROVE',
	DENY = 'DENY'
}

/** The part of a submitted timesheet that belongs to one project, decided by that project's approvers. */
export interface ITimesheetPortion extends IBasePerTenantAndOrganizationEntityModel {
	timesheetId: ID;
	timesheet?: ITimesheet;
	/** None: the time tracked without a project. */
	organizationProjectId?: ID | null;
	organizationProject?: IOrganizationProject | null;
	/** The project id, or `PROJECT_KEY_NONE` for the time without a project. */
	projectKey: string;
	seconds: number;
	state: TimesheetPortionState;
	/** The approval it was sent to. */
	approvalRef?: string | null;
	approverUserIds?: ID[] | null;
	decidedById?: ID | null;
	decidedAt?: Date | null;
	comment?: string | null;
	overrideBy: TimesheetPortionOverride;
	/** Raised on every decision, so that one of two concurrent decisions is told so. */
	version: number;
}

/** The `projectKey` of the time tracked without a project. */
export const PROJECT_KEY_NONE = '-';

export interface ITimesheetPortionDecisionInput {
	decision: TimesheetPortionDecision;
	comment?: string;
	/** What was wrong with single logs. */
	logComments?: { timeLogId: ID; comment: string }[];
	version: number;
}

// ------------------------------------------------------------------ project budgets

export enum ProjectBudgetVersionState {
	DRAFT = 'DRAFT',
	SUBMITTED = 'SUBMITTED',
	/** Never changed again; a change is a new version. */
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	/** Replaced by a version approved after it. */
	SUPERSEDED = 'SUPERSEDED'
}

export enum ProjectBudgetLineKind {
	LABOR = 'LABOR',
	EXPENSE = 'EXPENSE',
	PURCHASE = 'PURCHASE',
	MATERIAL = 'MATERIAL',
	OTHER = 'OTHER',
	REVENUE = 'REVENUE'
}

/** The budget of a project: its versions, and which one is being worked on and which one counts. */
export interface IProjectBudget extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	organizationProject?: IOrganizationProject;
	/** The latest version. */
	currentVersionId?: ID | null;
	/** The version the project is measured against; none until one was approved. */
	approvedVersionId?: ID | null;
	versions?: IProjectBudgetVersion[];
}

export interface IProjectBudgetVersion extends IBasePerTenantAndOrganizationEntityModel {
	budgetId: ID;
	budget?: IProjectBudget;
	/** Its number in the budget, from 1. */
	version: number;
	state: ProjectBudgetVersionState;
	/** Why the budget was revised. */
	reason?: string | null;
	/** The approval it was sent to. */
	approvalRef?: string | null;
	submittedAt?: Date | null;
	approvedAt?: Date | null;
	approvedById?: ID | null;
	/** The lines of every kind but revenue. */
	totalCost: DecimalString;
	totalRevenue: DecimalString;
	totalHours: DecimalString;
	currency: CurrencyCode;
	lines?: IProjectBudgetLine[];
}

/** The part of a line planned for one month. */
export interface IProjectBudgetSpread {
	/** `YYYY-MM`. */
	month: string;
	hours?: DecimalString;
	amount?: DecimalString;
}

export interface IProjectBudgetLine extends IBasePerTenantAndOrganizationEntityModel {
	versionId: ID;
	version?: IProjectBudgetVersion;
	/** The same from version to version, so that a revision is compared line by line. */
	lineKey: string;
	kind: ProjectBudgetLineKind;
	workActivityTypeId?: ID | null;
	workActivityType?: IWorkActivityType | null;
	employeeLevelId?: ID | null;
	employeeLevel?: IEmployeeLevel | null;
	moduleId?: ID | null;
	module?: IOrganizationProjectModule | null;
	expenseCategoryId?: ID | null;
	expenseCategory?: IExpenseCategory | null;
	description?: string | null;
	hours?: DecimalString | null;
	amount?: DecimalString | null;
	/** None: the line is not spread over months. */
	spread?: IProjectBudgetSpread[] | null;
	/** The thresholds a notice went out for, in percent, so that each is told once. */
	notifiedThresholds?: number[] | null;
}

/** What became of one line between two versions; a side is absent for a line added or removed. */
export interface IProjectBudgetLineDiff {
	lineKey: string;
	before?: Pick<IProjectBudgetLine, 'kind' | 'description' | 'hours' | 'amount'>;
	after?: Pick<IProjectBudgetLine, 'kind' | 'description' | 'hours' | 'amount'>;
}

/** What is left of a project's budget, per kind of line. */
export interface IProjectBudgetAvailability {
	kind: ProjectBudgetLineKind;
	currency: CurrencyCode;
	budgeted: DecimalString;
	actual: DecimalString;
	committed: DecimalString;
	/** Budgeted less actual less committed; negative once the budget is passed. */
	remaining: DecimalString;
}

// ------------------------------------------------------------------ figures and forecast

/** What a figure of a project counts. */
export enum ProjectFigureSourceKind {
	/** The hours tracked, at their cost rates. */
	LABOR_ESTIMATED = 'LABOR_ESTIMATED',
	/** What payroll allocated to the project for closed periods. */
	LABOR_ACTUAL = 'LABOR_ACTUAL',
	EXPENSE = 'EXPENSE',
	PURCHASE_BILLED = 'PURCHASE_BILLED',
	/** Ordered and not billed yet. */
	PURCHASE_COMMITTED = 'PURCHASE_COMMITTED',
	MATERIAL = 'MATERIAL',
	/** Other costs posted in the ledger. */
	LEDGER_OTHER = 'LEDGER_OTHER',
	REVENUE_BILLED = 'REVENUE_BILLED',
	BILLABLE_TIME = 'BILLABLE_TIME',
	BILLABLE_EXPENSE = 'BILLABLE_EXPENSE',
	BILLABLE_ENTRY = 'BILLABLE_ENTRY',
	REVENUE_RECOGNIZED = 'REVENUE_RECOGNIZED'
}

/** What one record adds to one figure. Never changed: a correction adds the difference as the next revision. */
export interface IProjectFigureSource extends IBasePerTenantAndOrganizationEntityModel {
	figureKey: string;
	sourceType: string;
	sourceId: ID;
	sourceLineId?: ID | null;
	/** The line id, or `*` for a record without lines. */
	sourceLineKey: string;
	/** 1 for the first contribution of the record to the figure. */
	revision: number;
	/** In the organization's currency. */
	amount: DecimalString;
	hours: DecimalString;
	/** `YYYY-MM-DD`. */
	asOf: string;
}

/** The sum of one kind of figure for a project, a module or a task, in one month. */
export interface IProjectFigure extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	taskId?: ID | null;
	moduleId?: ID | null;
	/** `YYYY-MM`. */
	month: string;
	source: ProjectFigureSourceKind;
	amount: DecimalString;
	hours: DecimalString;
	figureKey: string;
}

/** What a project is heading to, computed from its figures, open tasks and budget. */
export interface IProjectForecast extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	asOf: Date;
	actualCost: DecimalString;
	remainingCost: DecimalString;
	forecastCost: DecimalString;
	forecastRevenue: DecimalString;
	forecastMargin: DecimalString;
	budgetCost?: DecimalString | null;
	/** The day the budget is expected to run out, `YYYY-MM-DD`. */
	breachOn?: string | null;
	plannedValue?: DecimalString | null;
	earnedValue?: DecimalString | null;
	/** Earned value over actual cost. */
	cpi?: DecimalString | null;
	/** Earned value over planned value. */
	spi?: DecimalString | null;
	/** What moves the forecast most, largest first. */
	drivers?: IProjectForecastDriver[];
}

export interface IProjectForecastDriver {
	kind: ProjectFigureSourceKind;
	/** The task, person, supplier or item it is about. */
	recordId?: ID;
	label?: string;
	amount: DecimalString;
}

// ------------------------------------------------------------------ billing plan and retainers

/** What makes a billing plan entry due. */
export enum ProjectBillingTrigger {
	/** A milestone task is done. */
	TASK = 'TASK',
	/** A module is completed. */
	MODULE = 'MODULE',
	DATE = 'DATE'
}

export enum ProjectBillingEntryState {
	PLANNED = 'PLANNED',
	REACHED = 'REACHED',
	ACCEPTED = 'ACCEPTED',
	/** Offered to whoever prepares the invoices. */
	OFFERED = 'OFFERED',
	INVOICED = 'INVOICED',
	WITHDRAWN = 'WITHDRAWN'
}

/** One amount of a fixed-fee or milestone project, billed when its trigger comes true. */
export interface IProjectBillingPlanEntry extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	/** Its place in the plan, from 1. */
	sequence: number;
	description: string;
	trigger: ProjectBillingTrigger;
	taskId?: ID | null;
	moduleId?: ID | null;
	/** `YYYY-MM-DD`. */
	dueOn?: string | null;
	amount?: DecimalString | null;
	/** Out of 100, of the contract value. */
	percent?: DecimalString | null;
	currency: CurrencyCode;
	needsAcceptance: boolean;
	state: ProjectBillingEntryState;
	reachedAt?: Date | null;
	acceptedAt?: Date | null;
	acceptedByUserId?: ID | null;
	/** The stakeholder who accepted it. */
	acceptedByContactId?: ID | null;
	/** What is billing it now, so that two drafts never bill one entry. */
	billingClaimRef?: string | null;
	invoiceId?: ID | null;
	version: number;
}

export enum ProjectRetainerKind {
	HOURS = 'HOURS',
	AMOUNT = 'AMOUNT'
}

export enum ProjectRetainerPeriodUnit {
	MONTH = 'MONTH',
	QUARTER = 'QUARTER'
}

/** What happens to approved time beyond the allowance. */
export enum ProjectRetainerOverage {
	BILL_AT_RATE = 'BILL_AT_RATE',
	HOLD = 'HOLD'
}

/** Hours or an amount a client buys per period, drawn down by approved time. */
export interface IProjectRetainer extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	kind: ProjectRetainerKind;
	periodUnit: ProjectRetainerPeriodUnit;
	/** Hours, or an amount in the project's currency, by the kind. */
	allowance: DecimalString;
	/** Whether what a period leaves is added to the next. */
	rollover: boolean;
	overage: ProjectRetainerOverage;
	/** The share used at which a top-up is proposed. */
	topUpThresholdPercent?: DecimalString | null;
	/** `YYYY-MM-DD`. */
	startsOn: string;
	/** `YYYY-MM-DD`. */
	endsOn?: string | null;
}

export enum ProjectRetainerPeriodState {
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

export interface IProjectRetainerPeriod extends IBasePerTenantAndOrganizationEntityModel {
	retainerId: ID;
	/** `YYYY-MM-DD`. */
	periodStart: string;
	allowance: DecimalString;
	carriedIn: DecimalString;
	used: DecimalString;
	state: ProjectRetainerPeriodState;
}

// ------------------------------------------------------------------ allocations and capacity

export enum ProjectAllocationStatus {
	TENTATIVE = 'TENTATIVE',
	CONFIRMED = 'CONFIRMED'
}

/** A person, or a role nobody fills yet, planned on a project for one week. */
export interface IProjectAllocation extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	employeeId?: ID | null;
	/** With no employee: the position to fill. */
	positionId?: ID | null;
	/** The first day of the week, `YYYY-MM-DD`. */
	weekStart: string;
	hours?: DecimalString | null;
	/** Out of 100, of the person's capacity. */
	percent?: DecimalString | null;
	status: ProjectAllocationStatus;
	note?: string | null;
}

/** The share of capacity a person, or the people of a level, are expected to spend on billable and productive work. */
export interface ICapacityTarget extends IBasePerTenantAndOrganizationEntityModel {
	employeeId?: ID | null;
	employeeLevelId?: ID | null;
	/** Out of 100. */
	billablePercent?: DecimalString | null;
	/** Out of 100. */
	productivePercent?: DecimalString | null;
	/** `YYYY-MM-DD`. */
	effectiveFrom: string;
}

/** A person's week: how much they can work, and what the time went to. */
export interface ICapacityFigure extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	/** The first day of the week, `YYYY-MM-DD`. */
	weekStart: string;
	capacitySeconds: number;
	timeOffSeconds: number;
	unavailableSeconds: number;
	allocatedSeconds: number;
	plannedSeconds: number;
	trackedSeconds: number;
	billableSeconds: number;
	productiveSeconds: number;
}

// ------------------------------------------------------------------ project updates

export enum ProjectUpdateState {
	/** The answers are being gathered. */
	COLLECTING = 'COLLECTING',
	DRAFT = 'DRAFT',
	PUBLISHED = 'PUBLISHED'
}

export enum ProjectUpdateDraftSource {
	MANUAL = 'MANUAL',
	ASSISTANT = 'ASSISTANT'
}

export enum ProjectUpdateAnswerChannel {
	APP = 'APP',
	EMAIL = 'EMAIL'
}

/** Asks a project's members how it goes, on a rhythm. */
export interface IProjectUpdateCollection extends IRecurrenceRule, IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	timeZone: string;
	/** `HH:mm`: answers are asked for from here. */
	windowStart: string;
	/** `HH:mm`: the digest goes out after it. */
	windowEnd: string;
	question: string;
	/** Who is asked: every member of the project when left out. */
	askEmployeeIds?: ID[];
	/** Who gets the digest: the project's managers when left out. */
	digestUserIds?: ID[];
	nextRunAt?: Date | null;
}

export interface IProjectUpdateAnswer extends IBasePerTenantAndOrganizationEntityModel {
	updateId: ID;
	employeeId: ID;
	answer: string;
	channel: ProjectUpdateAnswerChannel;
	answeredAt: Date;
}

/** The figures of a project on the day an update was published. */
export interface IProjectUpdateSnapshot {
	progress: DecimalString;
	/** Out of 100. */
	budgetUsedPercent?: DecimalString;
	forecastCost?: DecimalString;
	nextMilestone?: { taskId: ID; title: string; dueOn?: string };
}

/** One round of a project's updates. */
export interface IProjectUpdate extends IBasePerTenantAndOrganizationEntityModel {
	organizationProjectId: ID;
	roundAt: Date;
	state: ProjectUpdateState;
	health?: ProjectHealth | null;
	summary?: string | null;
	snapshot?: IProjectUpdateSnapshot | null;
	draftSource: ProjectUpdateDraftSource;
	/** The records a drafted summary was written from. */
	citations?: { entity: string; entityId: ID; label?: string }[];
	publishedAt?: Date | null;
	publishedById?: ID | null;
	answers?: IProjectUpdateAnswer[];
}

// ------------------------------------------------------------------ previews

/** The project a template would make: nothing is created before it is confirmed. */
export interface IProjectFromTemplatePreview {
	name: string;
	projectTypeId?: ID | null;
	/** The dated tasks and their links. */
	plan: ITaskTemplateInstantiation;
	modules: IProjectTemplateModule[];
	budgetLines: IProjectTemplateBudgetLine[];
	billingEntries: IProjectTemplateBillingEntry[];
}

/** One task a change of dates moves, or cannot move. */
export interface ITaskRescheduleMove {
	taskId: ID;
	title: string;
	/** `YYYY-MM-DD`. */
	startFrom?: string | null;
	startTo?: string | null;
	dueFrom?: string | null;
	dueTo?: string | null;
	/** Already started, so it is reported and not moved. */
	isStarted: boolean;
	/** The predecessor whose dates push it. */
	becauseOfTaskId: ID;
}

export interface IProjectReschedulePreview {
	organizationProjectId: ID;
	/** Predecessors before their successors. */
	moves: ITaskRescheduleMove[];
}

/** The open tasks that would be closed with their project, in the order they would be. */
export interface IProjectCompletionPreview {
	organizationProjectId: ID;
	/** Completed, or cancelled. */
	mode: 'COMPLETE' | 'CANCEL';
	openTasks: { taskId: ID; title: string; isRunning: boolean }[];
}

/** Where the lines of a budget draft are filled from. */
export enum ProjectBudgetFillSource {
	TEMPLATE = 'TEMPLATE',
	/** The estimates of the project's tasks, at their cost rates. */
	ESTIMATES = 'ESTIMATES',
	/** What a comparable project cost. */
	PROJECT = 'PROJECT'
}

export interface IProjectBudgetFillPreview {
	source: ProjectBudgetFillSource;
	/** The template or project read; none for the estimates. */
	sourceId?: ID;
	lines: Pick<
		IProjectBudgetLine,
		| 'lineKey'
		| 'kind'
		| 'workActivityTypeId'
		| 'employeeLevelId'
		| 'moduleId'
		| 'expenseCategoryId'
		| 'description'
		| 'hours'
		| 'amount'
	>[];
	currency: CurrencyCode;
	totalCost: DecimalString;
	/** Hours of tasks nothing priced. */
	unpricedHours: DecimalString;
}

export interface IProjectInvoiceDraftLine {
	description: string;
	quantity: DecimalString;
	price: DecimalString;
	amount: DecimalString;
	timeLogIds?: ID[];
	billingPlanEntryId?: ID;
	expenseId?: ID;
}

/** The invoice a project's billing schedule would make for a period. */
export interface IProjectInvoiceDraftPreview {
	organizationProjectId: ID;
	/** `YYYY-MM-DD`. */
	periodStart: string;
	/** `YYYY-MM-DD`, included. */
	periodEnd: string;
	currency: CurrencyCode;
	lines: IProjectInvoiceDraftLine[];
	total: DecimalString;
	/** Approved billable seconds the draft leaves out: no rate, or another currency. */
	leftOutSeconds: number;
}

// ------------------------------------------------------------------ events

/** The names of the events project costing publishes. */
export enum ProjectCostingEvent {
	TIME_LOG_COSTED = 'project_costing.time_log.costed',
	TIMESHEET_PORTION_SUBMITTED = 'project_costing.timesheet_portion.submitted',
	TIMESHEET_PORTION_DECIDED = 'project_costing.timesheet_portion.decided',
	TIMESHEET_APPROVED = 'project_costing.timesheet.approved',
	TIMESHEET_REOPENED = 'project_costing.timesheet.reopened',
	BUDGET_SUBMITTED = 'project_costing.budget.submitted',
	BUDGET_APPROVED = 'project_costing.budget.approved',
	BUDGET_REVISED = 'project_costing.budget.revised',
	BUDGET_THRESHOLD_CROSSED = 'project_costing.budget.threshold_crossed',
	BUDGET_BURN_ALERT = 'project_costing.budget.burn_alert',
	MILESTONE_REACHED = 'project_costing.milestone.reached',
	MILESTONE_ACCEPTED = 'project_costing.milestone.accepted',
	MILESTONE_WITHDRAWN = 'project_costing.milestone.withdrawn',
	INVOICE_DRAFT_PREPARED = 'project_costing.invoice_draft.prepared',
	PROJECT_PROGRESS_CHANGED = 'project_costing.project.progress_changed',
	PROJECT_COMPLETED = 'project_costing.project.completed',
	FIGURES_CHANGED = 'project_costing.figures.changed',
	ALLOCATION_CHANGED = 'project_costing.allocation.changed',
	ALLOCATION_OVER_CAPACITY = 'project_costing.allocation.over_capacity',
	UPDATE_REQUESTED = 'project_costing.update.requested',
	UPDATE_PUBLISHED = 'project_costing.update.published'
}

/** Carried by every event: whose records it is about. */
export interface IProjectCostingEventScope {
	tenantId: ID;
	organizationId: ID;
}

export interface ITimeLogCostedEvent extends IProjectCostingEventScope {
	timeLogId: ID;
	projectId: ID | null;
	/** In the organization's currency. */
	costAmount: DecimalString;
	/** Priced from the rates stored on the log. */
	billAmount: DecimalString;
	workActivityTypeId: ID | null;
}

export interface ITimesheetPortionEvent extends IProjectCostingEventScope {
	portionId: ID;
	timesheetId: ID;
	projectId: ID | null;
	state: TimesheetPortionState;
	/** None on a submission. */
	decidedById?: ID | null;
}

export interface IProjectTimesheetEvent extends IProjectCostingEventScope {
	timesheetId: ID;
	timeLogIds: ID[];
}

export interface IProjectBudgetEvent extends IProjectCostingEventScope {
	projectId: ID;
	budgetVersionId: ID;
	/** With a crossed threshold or a burn alert. */
	lineId?: ID;
	/** With a crossed threshold, in percent. */
	threshold?: number;
	/** With a burn alert: the day the line is expected to run out, `YYYY-MM-DD`. */
	breachOn?: string;
}

export interface IProjectMilestoneEvent extends IProjectCostingEventScope {
	projectId: ID;
	billingPlanEntryId: ID;
	state: ProjectBillingEntryState;
}

export interface IProjectInvoiceDraftEvent extends IProjectCostingEventScope {
	projectId: ID;
	invoiceId: ID;
	invoiceScheduleRunId?: ID;
}

export interface IProjectProgressEvent extends IProjectCostingEventScope {
	projectId: ID;
	/** 0 to 100. */
	progress: DecimalString;
}

export interface IProjectFiguresChangedEvent extends IProjectCostingEventScope {
	projectId: ID;
}

export interface IProjectAllocationEvent extends IProjectCostingEventScope {
	allocationId: ID;
	projectId: ID;
	employeeId: ID | null;
	weekStart: string;
}

export interface IProjectUpdateEvent extends IProjectCostingEventScope {
	updateId: ID;
	projectId: ID;
	/** With a request: who is asked. */
	employeeId?: ID;
}

// ------------------------------------------------------------------ ports

/** A record that needs an approval, and who may give it. */
export interface IProjectApprovalRequest extends IProjectCostingEventScope {
	/** What is decided. */
	recordType: 'TIMESHEET_PORTION' | 'PROJECT_BUDGET';
	recordId: ID;
	title: string;
	requestedByUserId: ID | null;
	/** Never the person whose time or budget it is. */
	approverUserIds: ID[];
}

/** Sends portions and budget versions to an approval. Unbound, they become requests on the existing Approvals page. */
export interface IProjectApprovals<TManager = unknown> {
	/** Answers the reference of the approval. */
	request(manager: TManager, request: IProjectApprovalRequest): Promise<string>;
	/** Takes a request back, a timesheet taken back before its approval for example. */
	withdraw(manager: TManager, approvalRef: string): Promise<void>;
}

/** What an hour of an employee costs the company, as payroll computes it. Unbound, the log's pay rate is used. */
export interface IProjectCostRateSource {
	hourlyCost(query: {
		tenantId: ID;
		organizationId: ID;
		employeeId: ID;
		/** `YYYY-MM-DD`. */
		date: string;
	}): Promise<{ rate: DecimalString; currency: CurrencyCode } | null>;
}

/** Answers the pay, cost and bill rates of the cards that apply on a day. */
export interface IProjectRateCards {
	payRateOf(query: {
		tenantId: ID;
		organizationId: ID;
		employeeId: ID;
		organizationProjectId: ID;
		/** `YYYY-MM-DD`. */
		date: string;
	}): Promise<{ rate: DecimalString; currency: CurrencyCode; rateCardId: ID } | null>;
	cardOf(scope: IRateCardScope & { tenantId: ID; organizationId: ID; date: string }): Promise<IRateCard | null>;
}

export interface IProjectSalesOrderAmounts {
	salesOrderId: ID;
	number?: string;
	currency: CurrencyCode;
	ordered: DecimalString;
	delivered: DecimalString;
	invoiced: DecimalString;
}

/** Reads the sales orders linked to a project. Unbound, the contract value is the one typed. */
export interface IProjectSalesOrders {
	amountsOf(
		scope: IProjectCostingEventScope,
		salesOrderIds: readonly ID[]
	): Promise<ReadonlyArray<IProjectSalesOrderAmounts>>;
}

/** What a period of a project is asked for. */
export interface IProjectFigureQuery extends IProjectCostingEventScope {
	projectId: ID;
	/** `YYYY-MM-DD`. */
	from: string;
	/** `YYYY-MM-DD`, included. */
	to: string;
}

/** An amount another feature holds for a project, by the document it comes from. */
export interface IProjectExternalAmount {
	sourceType: string;
	sourceId: ID;
	sourceLineId?: ID;
	/** In the organization's currency. */
	amount: DecimalString;
	/** `YYYY-MM-DD`. */
	date: string;
	taskId?: ID;
	moduleId?: ID;
	label?: string;
}

/** Reads what was ordered for a project and not billed yet. Unbound, purchases are hidden. */
export interface IProjectPurchases {
	committed(query: IProjectFigureQuery): Promise<ReadonlyArray<IProjectExternalAmount>>;
}

/** Reads the stock issued to a project, at its value. Unbound, materials are hidden. */
export interface IProjectStockIssues {
	issued(query: IProjectFigureQuery): Promise<ReadonlyArray<IProjectExternalAmount>>;
}

/** Reads what the ledger holds for a project. Unbound, ledger figures are hidden. */
export interface IProjectLedgerActuals {
	costs(query: IProjectFigureQuery): Promise<ReadonlyArray<IProjectExternalAmount>>;
	recognizedRevenue(query: IProjectFigureQuery): Promise<ReadonlyArray<IProjectExternalAmount>>;
}

/** An accounting budget line kept on a project. */
export interface IProjectAccountingBudgetLine {
	id: ID;
	accountLabel: string;
	/** `YYYY-MM-DD`. */
	from: string;
	/** `YYYY-MM-DD`, included. */
	to: string;
	currency: CurrencyCode;
	budgeted: DecimalString;
	actual: DecimalString;
	committed: DecimalString;
	remaining: DecimalString;
	/** What the accounting budget does when the line is passed. */
	controlAction?: string;
	spread?: IProjectBudgetSpread[];
}

/** Reads the accounting budget lines of a project. Unbound, none are listed. */
export interface IProjectAccountingBudgets {
	linesOf(scope: IProjectCostingEventScope & { projectId: ID }): Promise<ReadonlyArray<IProjectAccountingBudgetLine>>;
}

/** Tells the overtime a person was approved for on a day. Unbound, no hour is multiplied. */
export interface IProjectOvertimeFacts {
	approvedOvertime(query: {
		tenantId: ID;
		organizationId: ID;
		employeeId: ID;
		/** `YYYY-MM-DD`. */
		date: string;
	}): Promise<{ seconds: number; multiplier: DecimalString } | null>;
}

/** What the assistant drafts for a project. */
export type ProjectAssistantPurpose = 'projects.update-draft' | 'projects.template-draft' | 'projects.re-plan';

/** Drafts texts and plans a user edits before saving. Unbound, the drafting tools are hidden. */
export interface IProjectAssistant {
	draft<TDraft = unknown>(request: {
		tenantId: ID;
		organizationId: ID;
		userId: ID;
		purpose: ProjectAssistantPurpose;
		/** The facts the draft may use and cite. */
		facts: Record<string, unknown>;
	}): Promise<TDraft>;
}

/** Answers what is left of a project's budget to purchases and expense claims. */
export interface IProjectBudgetAvailabilityReader {
	availabilityOf(
		scope: IProjectCostingEventScope & { projectId: ID }
	): Promise<ReadonlyArray<IProjectBudgetAvailability>>;
}
