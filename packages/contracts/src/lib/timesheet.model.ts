import { IBasePerTenantAndOrganizationEntityModel, IBaseRelationsEntityModel, ID } from './base-entity.model';
import { IOrganizationContact, OrganizationContactBudgetTypeEnum } from './organization-contact.model';
import {
	IOrganizationProject,
	IRelationalOrganizationProject,
	OrganizationProjectBudgetTypeEnum
} from './organization-projects.model';
import { IEmployee, IEmployeeFindInput, IEmployeeEntityInput } from './employee.model';
import { ITask } from './task.model';
import { ITag, ITaggable } from './tag.model';
import { IPaginationInput } from './core.model';
import { ReportGroupByFilter } from './report.model';
import { IUser } from './user.model';
import { IRelationalOrganizationTeam } from './organization-team.model';
import { IScreenshot } from './screenshot.model';
import { TimeFormatEnum } from './organization.model';
import { ITimeSlotMinute } from './time-slot-minute.model';

export interface ITimesheet extends IBasePerTenantAndOrganizationEntityModel {
	employee: IEmployee;
	employeeId?: ID;
	approvedBy?: IUser;
	approvedById?: ID;
	timeLogs?: ITimeLog[];
	duration?: number;
	keyboard?: number;
	mouse?: number;
	overall?: number;
	startedAt?: Date;
	stoppedAt?: Date;
	approvedAt?: Date;
	submittedAt?: Date;
	lockedAt?: Date;
	editedAt?: Date;
	isBilled?: boolean;
	status: TimesheetStatus;
	/** Why the timesheet was last denied. Written when its status is set to DENIED; null when none was given. */
	reason?: string | null;
	isEdited?: boolean;
	/** Project change requests raised against this timesheet (newest first). */
	projectChangeRequests?: ITimesheetProjectChangeRequest[];
}

export interface ITimesheetCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	approvedById?: ID;
	duration: number;
	keyboard: number;
	mouse: number;
	overall?: number;
	startedAt: Date;
	stoppedAt?: Date;
	approvedAt?: Date;
	submittedAt?: Date;
	lockedAt?: Date;
	isBilled?: boolean;
	status?: string;
}

export interface ITimeSheetFindInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	approvedById?: ID;
	employee: IEmployeeFindInput;
	isBilled?: boolean;
	status?: string;
	startedAt: Date;
	stoppedAt?: Date;
	approvedAt?: Date;
	submittedAt?: Date;
}

export enum TimesheetStatus {
	DRAFT = 'DRAFT',
	PENDING = 'PENDING',
	IN_REVIEW = 'IN REVIEW',
	DENIED = 'DENIED',
	APPROVED = 'APPROVED'
}

/**
 * Status of a timesheet project change request.
 */
export enum TimesheetProjectChangeStatus {
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED'
}

/**
 * A request, raised by the owner of a timesheet, to move the time that was logged
 * against one project over to another project.
 *
 * Time logs belong to a `TimeLog`, not to the `Timesheet` itself, and a single
 * timesheet can hold logs for many different projects. A request therefore always
 * names BOTH the project the time is currently booked to (`previousProjectId`) and
 * the project it should move to (`requestedProjectId`), so approving one can never
 * touch time that was logged correctly.
 */
export interface ITimesheetProjectChangeRequest extends IBasePerTenantAndOrganizationEntityModel {
	timesheetId: ID;
	timesheet?: ITimesheet;
	/** Project the affected time logs should be moved TO. */
	requestedProjectId: ID;
	requestedProject?: IOrganizationProject;
	/** Project the affected time logs are currently booked to. */
	previousProjectId: ID;
	previousProject?: IOrganizationProject;
	/** Why the employee is asking for the change. Required. */
	reason: string;
	status: TimesheetProjectChangeStatus;
	reviewedById?: ID;
	reviewedBy?: IUser;
	reviewedAt?: Date;
	reviewNote?: string;
}

/**
 * Input used by an employee to request a timesheet project change.
 */
export interface IRequestTimesheetProjectChange extends IBasePerTenantAndOrganizationEntityModel {
	timesheetId: ID;
	requestedProjectId: ID;
	previousProjectId: ID;
	reason: string;
}

/**
 * Input used by an approver to approve or reject a pending project change request.
 */
export interface IUpdateTimesheetProjectChangeStatus extends IBasePerTenantAndOrganizationEntityModel {
	status: TimesheetProjectChangeStatus.APPROVED | TimesheetProjectChangeStatus.REJECTED;
	reviewNote?: string;
}

export interface IUpdateTimesheetStatusInput extends IBasePerTenantAndOrganizationEntityModel {
	ids: ID | ID[];
	status?: TimesheetStatus;
	/** Why the timesheets are denied. Only stored when `status` is DENIED. */
	reason?: string;
}

export interface ISubmitTimesheetInput extends IBasePerTenantAndOrganizationEntityModel {
	ids: ID | ID[];
	status: 'submit' | 'unsubmit';
}

export interface IGetTimesheetInput extends IBasePerTenantAndOrganizationEntityModel, IBaseRelationsEntityModel {
	onlyMe?: boolean;
	startDate?: Date | string;
	endDate?: Date | string;
	projectIds?: ID[];
	clientId?: ID[];
	employeeIds?: ID[];
	status?: TimesheetStatus[];
}

export interface IDateRange {
	start: Date;
	end: Date;
}
export interface ITimeLog
	extends IBasePerTenantAndOrganizationEntityModel,
		IRelationalOrganizationProject,
		IRelationalOrganizationTeam,
		ITaggable {
	employee: IEmployee;
	employeeId: ID;
	timesheet?: ITimesheet;
	timesheetId?: ID;
	task?: ITask;
	taskId?: ID;
	timeSlots?: ITimeSlot[];
	project?: IOrganizationProject;
	projectId?: ID;
	/**
	 * Only in the answer of a timer start: the project the start was sent with, when its run was filed under its task's
	 * project instead (the organization files time under the task's project). Not stored: the entry's history keeps it.
	 */
	refiledFromProjectId?: ID;
	organizationContact?: IOrganizationContact;
	organizationContactId?: ID;
	/**
	 * The invoice line that bills this time; the time is invoiced only while that line's invoice is live, not void, and
	 * not a rejected estimate.
	 */
	invoiceItemId?: ID;
	source?: TimeLogSourceEnum;
	startedAt?: Date;
	stoppedAt?: Date;
	editedAt?: Date;
	logType?: TimeLogType;
	description?: string;
	reason?: string;
	duration: number;
	isBillable?: boolean;
	isRunning?: boolean;
	isEdited?: boolean;
	/**
	 * The member's billing rate when the log was recorded, and its currency (empty: the organization's). It prices
	 * the log's time when `ratesStored` is true; a rate change moves it only from the date its editor names.
	 */
	billRateValue?: number | null;
	billRateCurrency?: string | null;
	/**
	 * Whether the log stores the rates that price it. A log recorded outside the API (a restored archive) stores
	 * none and is priced at the current rates.
	 */
	ratesStored?: boolean | null;
	/**
	 * The client rates the log keeps. Answered only on a read that asks for them (`withClientRates`), to a caller who
	 * may read the client rates of the log's project: an admin, or a manager of the project.
	 */
	clientRates?: ITimeLogClientRates;
}

/**
 * The rates a time log stores beside its billing rate. Generic reads never answer them: the pay rate is salary data
 * and the client rates are read by rate editors only, as on the employee and the project.
 */
export interface ITimeLogStoredRates {
	/** The member's pay rate when the log was recorded, and its currency (empty: the organization's). */
	payRateValue?: number | null;
	payRateCurrency?: string | null;
	/** The project's client rate when the log was recorded. */
	projectBillRateValue?: number | null;
	/** The member's client rate on the project when the log was recorded, over the project's. */
	projectMemberBillRateValue?: number | null;
	/** The currency of the project's client rate. */
	projectBillRateCurrency?: string | null;
	/** The currency of the member's client rate on the project. */
	projectMemberBillRateCurrency?: string | null;
}

/** The client rates a time log keeps, as a read that asks for them (`withClientRates`) answers them. */
export type ITimeLogClientRates = Required<
	Pick<
		ITimeLogStoredRates,
		| 'projectBillRateValue'
		| 'projectMemberBillRateValue'
		| 'projectBillRateCurrency'
		| 'projectMemberBillRateCurrency'
	>
>;

/**
 * A reminder the platform sent about a running time log (`TimerReminder`): level 1 once the timer ran for the
 * employee's threshold, level 2 at twice it. One row per log and level, so each is sent once whatever the processes.
 */
export interface ITimeLogReminder extends IBasePerTenantAndOrganizationEntityModel {
	timeLog?: ITimeLog;
	timeLogId: ID;
	level: number;
	/** The id its notification is filed under, chosen with the claim. */
	employeeNotificationId: ID;
	/** When the claim was taken, or taken over from a process that stopped before it filed the notification. */
	claimedAt: Date;
	/** When its notification was filed; unset while it is not. */
	filedAt?: Date;
}

export interface ITimeLogCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	timesheetId?: ID;
	taskId?: ID;
	projectId: ID;
	startedAt?: Date;
	stoppedAt?: Date;
	logType: TimeLogType;
	description?: string;
	duration: number;
	isBillable?: boolean;
	isBilled?: boolean;
}

export interface ITimeSlotCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	duration: number;
	keyboard: number;
	mouse: number;
	overall: number;
	startedAt: Date;
	time_slot: Date;
}

export enum TimeLogType {
	TRACKED = 'TRACKED',
	MANUAL = 'MANUAL',
	IDLE = 'IDLE',
	RESUMED = 'RESUMED',
	/** Time away from work. Counted apart: never in worked, billable or invoiced time. */
	BREAK = 'BREAK'
}

export enum ManualTimeLogAction {
	ADDED = 'ADDED',
	EDITED = 'EDITED'
}

export enum TimeLogSourceEnum {
	MOBILE = 'MOBILE',
	WEB_TIMER = 'BROWSER',
	DESKTOP = 'DESKTOP',
	BROWSER_EXTENSION = 'BROWSER_EXTENSION',
	HUBSTAFF = 'HUBSTAFF',
	UPWORK = 'UPWORK',
	TEAMS = 'TEAMS',
	/**
	 * Time logs written by the old time tracker that is now Ever Teams. The value is stored in existing rows and
	 * sent by API clients, so it is kept as is; screens show it with the `TIMESHEET.SOURCES.CLOC` label.
	 */
	CLOC = 'CLOC',
	/** A timer embedded in another product through the Ever Teams kit (widget, script tag or iframe). */
	EMBED = 'EMBED'
}

export interface ITimeLogFilters extends IBasePerTenantAndOrganizationEntityModel {
	date?: Date | string;
	startDate?: Date | string;
	endDate?: Date | string;
	isCustomDate?: boolean;
	employeeIds?: ID[];
	projectIds?: ID[];
	teamIds?: ID[];
	taskIds?: ID[];
	/** Keeps the time logs that carry at least one of these tags (the log's own tags, not its task's). */
	tagIds?: ID[];
	/**
	 * Keeps the time logs that carry no tag: alone, only those; with `tagIds`, those as well as the logs carrying one of
	 * the tags.
	 */
	untagged?: boolean;
	logType?: TimeLogType[];
	source?: TimeLogSourceEnum[];
	activityLevel?: {
		start: number;
		end: number;
	};
	defaultRange?: boolean;
	unitOfTime?: any;
	categoryId?: ID;
	timeZone?: string;
	timeFormat?: TimeFormatEnum;
	status?: TimesheetStatus[];
}

export interface ITimeLogTodayFilters extends IBasePerTenantAndOrganizationEntityModel {
	todayStart?: Date | string;
	todayEnd?: Date | string;
}

export interface ITimeSlot extends IBasePerTenantAndOrganizationEntityModel {
	[x: string]: any;
	employeeId: ID;
	employee?: IEmployee;
	activities?: IActivity[];
	screenshots?: IScreenshot[];
	timeLogs?: ITimeLog[];
	timeSlotMinutes?: ITimeSlotMinute[];
	timeSlotSessions?: ITimeSlotSession[];
	project?: IOrganizationProject;
	projectId?: ID;
	duration?: number;
	keyboard?: number;
	mouse?: number;
	overall?: number;
	/**
	 * `false` when the organization did not measure activity levels when the slot was tracked: its counts are not
	 * activity, and averages leave it out. Empty (measured) for every slot tracked before the setting.
	 */
	activityMeasured?: boolean | null;
	startedAt: Date;
	stoppedAt?: Date;
	percentage?: number;
	keyboardPercentage?: number;
	mousePercentage?: number;
	tags?: ITag[];
	isAllowDelete?: boolean;
}

export interface ITimeSlotTimeLogs extends IBasePerTenantAndOrganizationEntityModel {
	timeLogs: ITimeLog[];
	timeSlots: ITimeSlot[];
	timeLogId: ID;
	timeSlotId: ID;
}

export interface IActivity extends IBasePerTenantAndOrganizationEntityModel {
	title: string;
	description?: string;
	employee?: IEmployee;
	employeeId?: ID;
	timeSlot?: ITimeSlot;
	timeSlotId?: ID;
	project?: IOrganizationProject;
	projectId?: ID;
	task?: ITask;
	taskId?: ID;
	metaData?: string | IURLMetaData;
	date: string;
	time: string;
	duration?: number;
	type?: string;
	source?: string;
	activityTimestamp?: string;
	recordedAt?: Date;
}

export interface IDailyActivity {
	[x: string]: any;
	sessions?: number;
	duration?: number;
	employeeId?: ID;
	date?: string;
	title?: string;
	description?: string;
	durationPercentage?: number;
	childItems?: IDailyActivity[];
}

export interface ICreateActivityInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId?: ID;
	projectId?: ID;
	timeSlotId?: ID;
	duration?: number;
	keyboard?: number;
	mouse?: number;
	overall?: number;
	startedAt?: Date;
	stoppedAt?: Date;
	type: string;
	title: string;
	data?: string;
}

export enum ActivityType {
	URL = 'URL',
	APP = 'APP'
}

export interface IURLMetaData {
	title?: string;
	description?: string;
	image?: string;
	[x: string]: any;
}

export interface ITimerStatusInput
	extends ITimeLogTodayFilters,
		IBaseRelationsEntityModel,
		IEmployeeEntityInput,
		IRelationalOrganizationTeam {
	source?: TimeLogSourceEnum;
	employeeIds?: ID[];
}

export interface ITimerStatus {
	duration?: number;
	running?: boolean;
	lastLog?: ITimeLog;
	lastWorkedTask?: ITask;
	timerStatus?: 'running' | 'pause' | 'idle';
}
export interface TimerState {
	showTimerWindow: boolean;
	duration: number;
	currentSessionDuration: number;
	running: boolean;
	position: ITimerPosition;
	timerConfig: ITimerToggleInput;
}

export interface ITimerPosition {
	x: number;
	y: number;
}

/** The code of a timer start from the web app refused while the organization turned the web app's timer off. */
export const WEB_TIMER_DISABLED = 'WEB_TIMER_DISABLED';

export interface ITimerToggleInput
	extends IBasePerTenantAndOrganizationEntityModel,
		Pick<IRelationalOrganizationTeam, 'organizationTeamId'> {
	projectId?: ID;
	taskId?: ID;
	organizationContactId?: ID;
	description?: string;
	logType?: TimeLogType;
	source?: TimeLogSourceEnum;
	tags?: string[];
	isBillable?: boolean;
	/**
	 * When true, time with a project (the one named, else its task's) is billable as that project is set, a project with
	 * no setting counting as not billable; `isBillable` then applies only to time without a project. Left out, `isBillable`
	 * decides as always (ever-co/ever-teams#5571).
	 */
	billableFromProject?: boolean;
	manualTimeSlot?: boolean;
	version?: string;
	startedAt?: Date;
	stoppedAt?: Date;
	planDay?: string;
	/**
	 * The running time log a stop or a toggle is for, as the client last saw it. A stop naming another log than the
	 * running one is refused, and the running one goes on. A start ignores it.
	 */
	timeLogId?: ID;
}

/**
 * Moves the start of the caller's running timer, earlier or later, while it keeps running.
 */
export interface ITimerStartMoveInput {
	/** The new start. Not later than now, and no overlap with another entry of the caller. */
	startedAt: Date;
	/** Why the tracked time changed. Required when the organization asks for a reason (`requireReason`). */
	reason?: string;
}

/** A discard of the caller's running timer: the run is removed instead of kept. */
export interface ITimerDiscardInput extends IBasePerTenantAndOrganizationEntityModel {
	/**
	 * The running time log the discard is for, as the client last saw it. A discard naming another log than the
	 * running one is refused, and the running one goes on.
	 */
	timeLogId?: ID;
}

export interface IManualTimeInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId?: ID;
	projectId?: ID;
	taskId?: ID;
	organizationContactId?: ID;
	logType?: TimeLogType;
	description?: string;
	reason?: string;
	startedAt?: Date;
	stoppedAt?: Date;
	editedAt?: Date;
	/**
	 * On an update, the `updatedAt` the entry was read with (ever-co/ever-teams#5382): stated, the update is saved only
	 * while the entry still holds it, else nothing is saved and the answer is 409 `CONCURRENT_MODIFICATION`. Left out,
	 * the update is saved as it always was. Never a column.
	 */
	expectedUpdatedAt?: Date | string | null;
	tags?: string[];
	isBillable?: boolean;
	/**
	 * When true, time with a project (the one named, else its task's) is billable as that project is set, a project with
	 * no setting counting as not billable; `isBillable` then applies only to time without a project. Left out, `isBillable`
	 * decides as always (ever-co/ever-teams#5571).
	 */
	billableFromProject?: boolean;
}

/** The tags a time log is filed under from now on, by id: an empty list takes them all off. */
export interface ITimeLogTagsInput extends IBasePerTenantAndOrganizationEntityModel {
	tags: ID[];
}

/**
 * A split of one stopped time log at a moment of its range (`POST /timesheet/time-log/:id/split`): the log ends at
 * `splitAt`, and a second log runs from `splitAt` to its old end. The other fields name what the second part changes;
 * every field left out is copied from the log.
 */
export interface ITimeLogSplitInput {
	/** Where the log is split. On a log of tracked time, a slot boundary (every ten minutes). */
	splitAt: Date;
	/** The second part's task, project and notes, when they differ from the log's. */
	taskId?: ID | null;
	projectId?: ID | null;
	description?: string | null;
	isBillable?: boolean;
	/** Why the time changes, kept in both parts' history; required where the organization asks for one. */
	reason?: string | null;
}

/** The two time logs a split leaves: the log, now ending at the split, and the part after it. */
export interface ITimeLogSplitResult {
	first: ITimeLog;
	second: ITimeLog;
}

/**
 * The period, and optionally the people and projects, of `GET /timesheet/time-log/report/project-mismatch`: the time
 * entries filed under another project than their task's.
 */
export interface ITimeLogProjectMismatchQuery {
	organizationId: ID;
	tenantId?: ID;
	/** The first moment of the period: entries started at or after it. */
	startDate: Date | string;
	/** The end of the period: entries started before it. */
	endDate: Date | string;
	/** The members whose entries are listed; everyone the caller may see when left out. */
	employeeIds?: ID[];
	/** The projects the entries are filed under now; every project when left out. */
	projectIds?: ID[];
	/** `nextCursor` of the page before; the first page when left out. */
	cursor?: string;
}

/** A project as a mismatch names it. One the caller may not see carries its id and `projectHidden` alone. */
export interface ITimeLogMismatchProject {
	id: ID;
	name?: string | null;
	projectHidden?: boolean;
}

/** The task of a mismatch, with the project it belongs to. */
export interface ITimeLogMismatchTask {
	id: ID;
	title: string;
	project: ITimeLogMismatchProject | null;
}

/** A time entry filed under another project than its task's. */
export interface ITimeLogProjectMismatch {
	id: ID;
	/** Whose time it is. */
	employee: { id: ID; fullName: string; imageUrl?: string | null };
	startedAt: Date;
	/** While the entry runs, the last moment its timer reported, or empty when it reports none. */
	stoppedAt?: Date | null;
	/** In seconds, up to `stoppedAt`, or up to now without one. */
	duration: number;
	isRunning: boolean;
	/** The project the entry is filed under. */
	project: ITimeLogMismatchProject;
	/** Its task, and the project it would be filed under instead. */
	task: ITimeLogMismatchTask;
}

/** A page of time entries filed under another project than their task's, oldest first. */
export interface ITimeLogProjectMismatchPage {
	items: ITimeLogProjectMismatch[];
	/** Sent as `cursor`, it answers the next page; null on the last one. */
	nextCursor: string | null;
}

/** The time entries to file under their task's project (`POST /timesheet/time-log/refile-to-task-project`). */
export interface ITimeLogRefileInput {
	/** The organization of the entries; an entry of another one is not found. */
	organizationId: ID;
	tenantId?: ID;
	/** At most 1,000. */
	timeLogIds: ID[];
	/** Whether to answer what would change and write nothing. True when left out: only `false` writes. */
	preview?: boolean;
}

/** What a refile did with one entry, or would do in a preview. */
export enum TimeLogRefileStatusEnum {
	/** Filed under its task's project; in a preview, it would be. */
	REFILED = 'REFILED',
	/** Left as it was, for the reason given. */
	SKIPPED = 'SKIPPED'
}

/** Why a refile leaves an entry as it was. */
export enum TimeLogRefileSkipReasonEnum {
	/** The organization has no such entry, or it was deleted. */
	NOT_FOUND = 'NOT_FOUND',
	/** The caller may not change the time of the person it belongs to, or a rule of the organization refuses the change. */
	NOT_ALLOWED = 'NOT_ALLOWED',
	/** It has no task, its task has no project of the organization, or it is a break, which follows no project. */
	NO_TASK_PROJECT = 'NO_TASK_PROJECT',
	/** It is under its task's project already. */
	NOTHING_TO_CHANGE = 'NOTHING_TO_CHANGE',
	/** It is still running. */
	RUNNING = 'RUNNING',
	/** Its timesheet is approved. */
	TIMESHEET_APPROVED = 'TIMESHEET_APPROVED',
	/** Its timesheet is locked or billed. */
	TIMESHEET_LOCKED = 'TIMESHEET_LOCKED',
	/** An invoice bills it. */
	INVOICED = 'INVOICED',
	/** It, its task or its timesheet was being changed meanwhile: sent again, it is judged as it is then. */
	CHANGED = 'CHANGED',
	/** It could not be saved. */
	FAILED = 'FAILED'
}

/** What became of one entry of a refile. */
export interface ITimeLogRefileItem {
	timeLogId: ID;
	status: TimeLogRefileStatusEnum;
	/** Why it was left as it was; none for a refiled entry. */
	reason?: TimeLogRefileSkipReasonEnum;
	/** The project it was filed under before; left out for an entry that is not found or not the caller's to change. */
	project?: ITimeLogMismatchProject | null;
	/** Its task, with the project it goes to; left out as `project` is, and for an entry without a task. */
	task?: ITimeLogMismatchTask;
}

/** The answer of a refile: one item per entry, in the order they were sent. */
export interface ITimeLogRefileResult {
	/** Whether nothing was written. */
	preview: boolean;
	/** How many entries were refiled, or would be in a preview. */
	refiled: number;
	/** How many were left as they were. */
	skipped: number;
	items: ITimeLogRefileItem[];
}

export interface IGetTimeLogInput extends ITimeLogFilters, IBaseRelationsEntityModel {
	onlyMe?: boolean;
	timesheetId?: ID;
}

export interface IGetTimeLogReportInput extends IGetTimeLogInput {
	groupBy?: ReportGroupByFilter;
	isEdited?: boolean;
	billableOnly?: boolean;
	includeTimeWithoutTeam?: boolean;
	/**
	 * Leave out the time a live invoice bills: a line that is not removed, of an invoice neither removed nor void, nor
	 * a rejected estimate.
	 */
	notInvoiced?: boolean;
	/** Keep breaks (time logs of type BREAK) in a read that lists entries. Totals never count breaks. */
	includeBreaks?: boolean;
	/**
	 * On the entry list (`GET /timesheet/time-log`) only: also list the worked time logs that hold no time slot
	 * (imported or restored time, a timer that has not sent its first slot), which the list leaves out by default while
	 * the project and client budgets count them. With `activityLevel` the list still keeps to the logs with a slot in
	 * that range. Every other read drops it, and without it the list answers as it always did.
	 */
	includeSlotless?: boolean;
	/**
	 * Answer the client rates each log keeps (the entry list and the daily report only), for a caller who may read the
	 * client rates of every project asked: an admin, or a manager of each project named in `projectIds`. Anyone else
	 * is refused.
	 */
	withClientRates?: boolean;
}

export interface IGetTimeLogConflictInput extends IBasePerTenantAndOrganizationEntityModel, IBaseRelationsEntityModel {
	ignoreId?: ID | ID[];
	startDate: string | Date;
	endDate: string | Date;
	employeeId: ID;
	/**
	 * Also answer work logs without time slots. By default a work log takes part only with a slot; a break always does.
	 * Set only by the server, for a break started in the past (#11920).
	 */
	includeSlotless?: boolean;
}

export interface IGetTimeSlotInput extends ITimeLogFilters, IBaseRelationsEntityModel {
	[x: string]: any;
}

export interface IGetActivitiesInput extends ITimeLogFilters, IPaginationInput, IBaseRelationsEntityModel {
	types?: string[];
	titles?: string[];
	groupBy?: string;
}

export interface IBulkActivitiesInput extends IBasePerTenantAndOrganizationEntityModel {
	employeeId: ID;
	projectId?: ID;
	activities: IActivity[];
}

/**
 * One time log as a row of the daily report. `organizationTeamId` is stated only when the report includes the time
 * logged without a team (`includeTimeWithoutTeam`), and is null for that time.
 */
export interface IReportDayTaskRow {
	task?: ITask | null;
	description?: string | null;
	duration?: number;
	client?: (Pick<IOrganizationContact, 'id' | 'name'> & { imageUrl?: string | null }) | null;
	organizationTeamId?: ID | null;
	/**
	 * The billing rate that prices this entry, and its currency (empty: the organization's): the rate the log stores,
	 * or the member's current rate for a log that stores none.
	 */
	billRateValue?: number | null;
	billRateCurrency?: string | null;
	/** Whether the entry's log keeps the rates that price it. Stated with `clientRates` only. */
	ratesStored?: boolean;
	/** The client rates the entry's log keeps, on a report that asks for them (`withClientRates`). */
	clientRates?: ITimeLogClientRates;
	/** The tags the entry carries, each counted in its own group by a client that groups by tag. */
	tags?: ITimeLogTag[];
}

/** A tag as a time log read answers it: what a chip shows. */
export type ITimeLogTag = Pick<ITag, 'id' | 'name' | 'color'>;

export interface IReportDayGroupByDate {
	date: string;
	logs: {
		project: IOrganizationProject | null;
		employeeLogs: {
			tasks: IReportDayTaskRow[];
			employee: IEmployee;
			sum: number;
			activity: number;
		}[];
	}[];
}

/** Which of the employee's rates priced what they are owed: the pay rate, or the billing rate while no pay rate is set. */
export type OwedRateSource = 'pay' | 'billing';

export interface IAmountOwedReport {
	date: string;
	/**
	 * One line per employee, or one per currency when the rates their time logs store that day are in several:
	 * amounts in different currencies are never added.
	 */
	employees: {
		employee: IEmployee;
		duration: number;
		amount: number;
		rateSource?: OwedRateSource;
		/** The currency `amount` is in. */
		currency?: string | null;
	}[];
}

export interface IReportDayGroupByDate {
	date: string;
	logs: {
		project: IOrganizationProject | null;
		employeeLogs: {
			tasks: IReportDayTaskRow[];
			employee: IEmployee;
			sum: number;
			activity: number;
		}[];
	}[];
}

export interface IReportDayGroupByEmployee {
	employee: IEmployee;
	logs: {
		date: string;
		projectLogs: {
			sum: number;
			activity: number;
			project: IOrganizationProject | null;
			tasks: IReportDayTaskRow[];
		}[];
	}[];
}

export interface IReportDayGroupByProject {
	project: IOrganizationProject | null;
	logs: {
		date: string;
		employeeLogs: {
			tasks: IReportDayTaskRow[];
			employee: IEmployee;
			sum: number;
			activity: number;
		}[];
	}[];
}

export interface IReportDayGroupByClient {
	client: IOrganizationContact;
	logs: {
		project: IOrganizationProject | null;
		logs: {
			date: string;
			projectLogs: {
				tasks: IReportDayTaskRow[];
				employee: IEmployee;
				sum: number;
				activity: number;
			}[];
		}[];
	}[];
}

export type IReportDayData =
	| IReportDayGroupByDate
	| IReportDayGroupByEmployee
	| IReportDayGroupByProject
	| IReportDayGroupByClient;

export interface IGetTimeLimitReportInput extends IGetTimeLogReportInput {
	duration?: 'day' | 'week' | 'month';
}

export interface ITimeLimitReport {
	date: string;
	employeeLogs: {
		employee: IEmployee;
		duration: number;
		durationPercentage: number;
		limit: number;
	}[];
}

export interface IProjectBudgetLimitReport {
	project?: IOrganizationProject;
	budgetType?: OrganizationProjectBudgetTypeEnum;
	budget?: number;
	spent?: number;
	spentPercentage?: number;
	remainingBudget?: number;
}

export interface IClientBudgetLimitReport {
	organizationContact?: IOrganizationContact;
	budgetType?: OrganizationContactBudgetTypeEnum;
	budget?: number;
	spent?: number;
	spentPercentage?: number;
	remainingBudget?: number;
}

/**
 * Base interface for delete operations that include forceDelete flag
 * and extend the tenant and organization properties.
 */
export interface IDeleteEntity extends IBasePerTenantAndOrganizationEntityModel {
	forceDelete?: boolean;
}

/**
 * Interface for deleting time slots.
 * Includes an array of time slot IDs to be deleted.
 */
export interface IDeleteTimeSlot extends IDeleteEntity {
	ids: ID[];
}

/**
 * Interface for deleting time logs.
 * Includes an array of log IDs to be deleted.
 */
export interface IDeleteTimeLog extends IDeleteEntity {
	logIds: ID[];
}

/**
 * Interface for processing custom tracking data
 */
export interface IProcessTrackingDataInput extends IBasePerTenantAndOrganizationEntityModel {
	payload: string;
	startTime?: Date;
	employeeId?: ID;
}

/**
 * Interface for bulk processing custom tracking data
 */
export interface IProcessTrackingDataBulkInput extends IBasePerTenantAndOrganizationEntityModel {
	readonly list: ReadonlyArray<IProcessTrackingDataInput>;
}
/**
 * Interface for tracking session payload
 */
export interface ITrackingPayload {
	timestamp: string;
	encodedData: string;
	decodedData?: unknown;
}

/**
 * Interface for tracking session
 */
export interface ITrackingSession {
	sessionId: string;
	startTime: string;
	lastActivity: string;
	createdAt: string;
	updatedAt: string;
	payloads: ITrackingPayload[];
}

type TimeSlotSummary = Pick<ITimeSlot, 'startedAt' | 'duration'>;
/**
 * Interface for custom activity data stored in TimeSlot
 */
export interface ICustomActivity extends Record<string, any> {
	trackingSessions: ITrackingSession[];
}

/**
 * Interface for TimeSlotSession entity
 */
export interface ITimeSlotSession extends IBasePerTenantAndOrganizationEntityModel {
	sessionId: string;
	startTime?: Date;
	lastActivity?: Date;
	timeSlotId: ID;
	employeeId: ID;
}

/**
 * Interface for tracking session response
 */
export interface ITrackingSessionResponse {
	sessionId: string;
	timeSlotId?: ID;
	timeSlot?: TimeSlotSummary;
	timeLogs: ITimeLog[];
	session: ITrackingSession;
	timeSlots?: Array<{
		timeSlotId: ID;
		timeSlot: TimeSlotSummary;
	}>;
}
