import { HttpStatus } from '@nestjs/common';
import { ID, ITask, ITaskLinkedIssue, ITimeLog, TimesheetStatus } from '@gauzy/contracts';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';

/**
 * Why a bound guard refuses a write: a catalogued code a client branches on (`TIMESHEET_LOCKED`,
 * `TASK_DEPENDENCY_CYCLE`), and the message the API answers with it, naming the record in the way.
 */
export interface IWriteGuardRefusal {
	readonly code: ApiErrorCode;
	readonly message: string;
}

/** What a guard answers: nothing, to let the write go on, or why it is refused. */
export type WriteGuardVerdict = IWriteGuardRefusal | null | undefined;

/** A guard's answer, now or once it has read what it needs. */
export type WriteGuardAnswer = WriteGuardVerdict | Promise<WriteGuardVerdict>;

/**
 * A write a bound guard refused: answered with `422` and the guard's code and message, before anything is written,
 * as the platform's error envelope, so a batch item keeps the code too. Only a bound guard raises it, so a
 * deployment that binds none never answers it.
 */
export class WriteGuardRefusedException extends ApiException {
	constructor(readonly refusal: IWriteGuardRefusal) {
		super(HttpStatus.UNPROCESSABLE_ENTITY, refusal.code, refusal.message);
	}
}

/**
 * Throws the refusal a guard answered; returns when it let the write go on.
 *
 * @param verdict What the guard answered.
 * @throws WriteGuardRefusedException with the guard's code.
 */
export function assertWriteAllowed(verdict: WriteGuardVerdict): void {
	if (!verdict) {
		return;
	}
	throw new WriteGuardRefusedException(verdict);
}

/** A timer run about to start, as the start will write it. */
export interface ITimeLogStartCheck {
	readonly run: Readonly<Partial<ITimeLog>>;
}

/** Time about to be added: by hand, as an item of a batch, or uploaded by a tracker. */
export interface ITimeLogCreateCheck {
	readonly entry: Readonly<Partial<ITimeLog>>;
	/** The desktop timer uploads the time it tracked offline this way. */
	readonly uploadedByTracker: boolean;
}

/** How a stored time entry is about to change. */
export enum TimeLogUpdateKind {
	/** Its range, project, task, employee or other fields, by hand. */
	EDIT = 'EDIT',
	/** Split in two at a moment of its range. */
	SPLIT = 'SPLIT',
	/** Filed under other tags. */
	TAGS = 'TAGS'
}

/** A change of a stored time entry. */
export interface ITimeLogUpdateCheck {
	/** The entry as stored. */
	readonly timeLog: Readonly<ITimeLog>;
	/** What the change writes: an edit's fields, a split's second part, the tags. */
	readonly changes: Readonly<Partial<ITimeLog>>;
	readonly kind: TimeLogUpdateKind;
	/** The moment a split cuts the entry at. */
	readonly splitAt?: Date;
}

/** Stored time entries about to be deleted. */
export interface ITimeLogDeleteCheck {
	readonly timeLogs: readonly Readonly<ITimeLog>[];
}

/**
 * Lets a feature refuse a time entry write before anything of it is written: a timer start, time added, a change or a
 * deletion of stored entries (for example on a locked timesheet, or on a closed task). Each method is optional: a
 * guard answers the writes it rules on. With no guard bound, every write goes on as before the port existed, and none
 * is asked about.
 */
export interface ITimeLogWriteGuard {
	beforeStart?(check: ITimeLogStartCheck): WriteGuardAnswer;
	beforeCreate?(check: ITimeLogCreateCheck): WriteGuardAnswer;
	beforeUpdate?(check: ITimeLogUpdateCheck): WriteGuardAnswer;
	beforeDelete?(check: ITimeLogDeleteCheck): WriteGuardAnswer;
}

/** Optional port of {@link ITimeLogWriteGuard}. */
export const TIME_LOG_WRITE_GUARD = Symbol('TIME_LOG_WRITE_GUARD');

/** A task about to move to another status. */
export interface ITaskStatusChangeCheck {
	/** The task as stored. */
	readonly task: Readonly<ITask>;
	/** The status name the write states; null when it moves the task by its status record alone. */
	readonly status: ITask['status'] | null;
	/** The status record the task holds after the write: the one it names, null when it clears it. */
	readonly taskStatusId: ID | null;
}

/** A task about to be put under another parent, or out of its parent. */
export interface ITaskParentChangeCheck {
	/** The task as stored; for a task being created, as it will be written, without an id yet. */
	readonly task: Readonly<Partial<ITask>>;
	/** The parent the task goes under; null when it leaves its parent. */
	readonly parentId: ID | null;
}

/** A link between two tasks about to be written ("blocks", "is blocked by", "relates to" ...). */
export interface ITaskLinkCheck {
	/** The link as it will be written. */
	readonly link: Readonly<Partial<ITaskLinkedIssue>>;
	/** The link as stored, when the write changes one; null for a new link. */
	readonly previous: Readonly<ITaskLinkedIssue> | null;
}

/**
 * Lets a feature refuse a task write before anything of it is written: a status change, a parent change, a link (for
 * example a dependency that closes a cycle, or a done move while a predecessor is open). Each method is optional. With
 * no guard bound, every write goes on as before the port existed, and none is asked about.
 */
export interface ITaskWriteGuard {
	beforeStatusChange?(check: ITaskStatusChangeCheck): WriteGuardAnswer;
	beforeParentChange?(check: ITaskParentChangeCheck): WriteGuardAnswer;
	beforeLink?(check: ITaskLinkCheck): WriteGuardAnswer;
}

/** Optional port of {@link ITaskWriteGuard}. */
export const TASK_WRITE_GUARD = Symbol('TASK_WRITE_GUARD');

/** A status change of timesheets through the existing status route, about to be written. */
export interface ITimesheetStatusChangeCheck {
	readonly timesheetIds: readonly ID[];
	readonly status: TimesheetStatus;
	/** The reason given for a denial. */
	readonly reason: string | null;
	readonly organizationId: ID;
	readonly tenantId: ID;
	/** The user who changes the status; null for a change made with nobody signed in. */
	readonly changedByUserId: ID | null;
}

/**
 * Consulted by the existing timesheet status route before it writes, once the caller may change those timesheets: a
 * feature that routes timesheet approvals elsewhere (per project, through a workflow) may refuse the change, for
 * example a holder's approval of their own timesheet. With no router bound, the route changes the status as before
 * the port existed.
 */
export interface ITimesheetApprovalRouter {
	onStatusChange?(check: ITimesheetStatusChangeCheck): WriteGuardAnswer;
}

/** Optional port of {@link ITimesheetApprovalRouter}. */
export const TIMESHEET_APPROVAL_ROUTER = Symbol('TIMESHEET_APPROVAL_ROUTER');
