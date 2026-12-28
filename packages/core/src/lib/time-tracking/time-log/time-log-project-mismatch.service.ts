import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { isUUID } from 'class-validator';
import { Brackets, EntityManager, In, IsNull, Not } from 'typeorm';
import {
	FeatureEnum,
	ID,
	ITimeLog,
	ITimeLogMismatchProject,
	ITimeLogMismatchTask,
	ITimeLogProjectMismatch,
	ITimeLogProjectMismatchPage,
	ITimeLogProjectMismatchQuery,
	ITimeLogRefileInput,
	ITimeLogRefileItem,
	ITimeLogRefileResult,
	TimeLogHistoryReasonEnum,
	TimeLogRefileSkipReasonEnum,
	TimeLogRefileStatusEnum,
	TimesheetStatus
} from '@gauzy/contracts';
import { CursorCodec } from '../../api/cursor';
import { ApiQueryError, isApiQueryError, SortKey } from '../../api/query-ast';
import { RequestContext } from '../../core/context';
import { OrganizationProject, Task } from '../../core/entities/internal';
import { ApiErrorCode } from '../../core/errors/api-error-codes';
import { prepareSQLQuery as p } from '../../database/database.helper';
import { ManagedEmployeeService } from '../../employee/managed-employee.service';
import { FeatureService } from '../../feature/feature.service';
import { NOT_ON_LIVE_INVOICE_PARAMETERS, notOnLiveInvoice } from '../../invoice-item/invoice-item-billed-time';
import { toApiException } from '../../shared/pipes/api-query.pipe';
import { Timesheet } from '../timesheet/timesheet.entity';
import { ITimeLogWriteGuard, TIME_LOG_WRITE_GUARD, TimeLogUpdateKind } from '../time-tracking.ports';
import { isBreak } from './break-rules';
import { TimeLogUpdateCommand } from './commands/time-log-update.command';
import { TypeOrmTimeLogRepository } from './repository/type-orm-time-log.repository';
import { locksRowsForChange } from './time-log-history.writer';
import { TimeLog } from './time-log.entity';
import { TimeLogService } from './time-log.service';

/** How many mismatches a page answers. */
export const PROJECT_MISMATCH_PAGE_SIZE = 50;

/** The order of the report, oldest entry first; the id keeps entries started at one moment in one order. */
const MISMATCH_SORT: readonly SortKey[] = [
	{ field: 'startedAt', direction: 'ASC' },
	{ field: 'id', direction: 'ASC' }
];

/** The tenant and organization the entries, their tasks and their timesheets are read in. */
interface IEntryScope {
	tenantId: ID;
	organizationId: ID;
}

/** The entry a page of the report ended with. */
interface IPagePosition {
	startedAt: Date;
	id: ID;
}

/** What decides whether an entry can be refiled, besides the entry itself. */
interface IRefileFacts {
	/** Its task, with the project the entry would go to; none when it has no task in the organization. */
	task?: ITimeLogMismatchTask;
	timesheet?: Pick<Timesheet, 'status' | 'isBilled' | 'lockedAt'> | null;
	/** Whether a live invoice bills it. */
	isInvoiced: boolean;
}

/**
 * Raised under the entry's lock, in the transaction of its refile, when the entry may not be refiled any more: nothing
 * of it is written, and the refile answers it as skipped for this reason.
 */
class TimeLogRefileSkippedError extends Error {
	constructor(readonly reason: TimeLogRefileSkipReasonEnum) {
		super(`The time log was not refiled: ${reason}`);
		this.name = 'TimeLogRefileSkippedError';
	}
}

/**
 * The time entries filed under another project than their task's: the report that lists them, and the action that files
 * them under their task's project. Reads go through TypeORM, which both ORMs initialize, as the entry's own write does.
 */
@Injectable()
export class TimeLogProjectMismatchService {
	private readonly logger = new Logger(TimeLogProjectMismatchService.name);

	constructor(
		private readonly typeOrmTimeLogRepository: TypeOrmTimeLogRepository,
		private readonly timeLogService: TimeLogService,
		private readonly managedEmployeeService: ManagedEmployeeService,
		private readonly commandBus: CommandBus,
		private readonly features: FeatureService,
		// Asked before an entry is refiled, when a feature binds it, as before any other edit; unbound, nothing is asked.
		@Optional() @Inject(TIME_LOG_WRITE_GUARD) private readonly writeGuard?: ITimeLogWriteGuard
	) {}

	/**
	 * A page of the entries of a period whose project is not their task's, oldest first. The caller sees the entries the
	 * timesheet pages list to them (`TimeLogService.getFilterTimeLogQuery`): their own, those of the members they manage
	 * when they name them, or everyone's. An entry without a project, without a task, or whose task has no project is not
	 * a mismatch.
	 *
	 * @param query The period, and optionally the members, the projects the entries are under, and the page.
	 * @throws NotFoundException While the time tracking controls are off in the organization.
	 */
	async findMismatches(query: ITimeLogProjectMismatchQuery): Promise<ITimeLogProjectMismatchPage> {
		const { organizationId, startDate, endDate, employeeIds, projectIds } = query;
		const scope = await this.scopeUnderControls(organizationId);
		const position = pagePositionOf(query.cursor);

		const builder = this.typeOrmTimeLogRepository.createQueryBuilder('time_log');
		const ofEntryScope = (alias: string) =>
			p(
				`"${alias}"."tenantId" = "time_log"."tenantId" AND "${alias}"."organizationId" = "time_log"."organizationId"`
			);
		builder
			.innerJoin('time_log.employee', 'employee')
			.leftJoin('employee.user', 'employee_user')
			// A left join: an entry under a project deleted since is still filed under another one than its task's
			.leftJoin('time_log.project', 'entry_project')
			.innerJoin('time_log.task', 'task', ofEntryScope('task'))
			.innerJoin('task.project', 'task_project', ofEntryScope('task_project'))
			.select([
				'time_log.id',
				'time_log.employeeId',
				'time_log.projectId',
				'time_log.taskId',
				'time_log.startedAt',
				'time_log.stoppedAt',
				'time_log.isRunning',
				'employee.id',
				'employee_user.id',
				'employee_user.firstName',
				'employee_user.lastName',
				'employee_user.imageUrl',
				'entry_project.id',
				'entry_project.name',
				'task.id',
				'task.title',
				'task.projectId',
				'task_project.id',
				'task_project.name'
			])
			.where(p(`"time_log"."projectId" <> "task"."projectId"`));
		await this.timeLogService.getFilterTimeLogQuery(
			builder,
			{ organizationId, startDate, endDate, employeeIds, projectIds },
			{ listsEntries: true }
		);
		if (position) {
			const { startedAfter, parameters } = await this.startAfter(position, scope);
			builder.andWhere(
				new Brackets((after) => {
					after.where(p(`"time_log"."startedAt" > ${startedAfter}`), parameters).orWhere(
						new Brackets((sameStart) => {
							sameStart
								.where(p(`"time_log"."startedAt" = ${startedAfter}`), parameters)
								.andWhere(p(`"time_log"."id" > :positionId`), { positionId: position.id });
						})
					);
				})
			);
		}
		// Every join is to one row, so the limit counts entries. One more than the page tells whether another follows.
		const entries = await builder
			.orderBy('time_log.startedAt', 'ASC')
			.addOrderBy('time_log.id', 'ASC')
			.limit(PROJECT_MISMATCH_PAGE_SIZE + 1)
			.getMany();

		const page = entries.slice(0, PROJECT_MISMATCH_PAGE_SIZE);
		const last = page[page.length - 1];
		const hasNext = entries.length > page.length;
		return {
			items: page.map(mismatchOf),
			nextCursor: hasNext ? CursorCodec.encode(last.startedAt, last.id, MISMATCH_SORT) : null
		};
	}

	/**
	 * Files entries under their task's project, one by one: each in its own transaction, with a row in its history that
	 * names the caller and the reason `REFILED_TO_TASK_PROJECT`, priced as an edit of its project prices it. An entry
	 * that may not be refiled is skipped with the reason, the others go on. What was read before is checked again under
	 * the entry's lock, right before it is written. A preview answers the same and writes nothing.
	 *
	 * @param input The organization, its entries, and `preview: false` to write.
	 * @returns One item per entry, in the order they were sent; an entry sent twice is answered once.
	 * @throws NotFoundException While the time tracking controls are off in the organization.
	 */
	async refileToTaskProject(input: ITimeLogRefileInput): Promise<ITimeLogRefileResult> {
		const scope = await this.scopeUnderControls(input.organizationId);
		const preview = input.preview !== false;
		// The database keeps ids in lowercase; SQLite compares them by case
		const timeLogIds = [...new Set(input.timeLogIds.map((id) => String(id).toLowerCase()))];

		const manager = this.typeOrmTimeLogRepository.manager;
		const entries = await manager.find(TimeLog, {
			where: { id: In(timeLogIds), ...scope },
			loadEagerRelations: false
		});
		const entryOf = new Map(entries.map((entry) => [entry.id, entry]));
		const mayChangeTimeOf = this.permissionsPerMember(scope);
		const changeable: TimeLog[] = [];
		for (const entry of entries) {
			if (await mayChangeTimeOf(entry.employeeId)) {
				changeable.push(entry);
			}
		}
		const factsOf = await this.readFacts(manager, changeable, scope);
		const projectOf = await readProjects(manager, changeable, scope);

		const items: ITimeLogRefileItem[] = [];
		for (const timeLogId of timeLogIds) {
			const entry = entryOf.get(timeLogId);
			const facts = factsOf.get(timeLogId);
			if (!entry) {
				items.push(skipped(timeLogId, TimeLogRefileSkipReasonEnum.NOT_FOUND));
				continue;
			}
			// Nothing else is said of an entry the caller may not change
			if (!facts) {
				items.push(skipped(timeLogId, TimeLogRefileSkipReasonEnum.NOT_ALLOWED));
				continue;
			}
			const reason = await this.refile(entry, facts, preview);
			items.push({
				...(reason ? skipped(timeLogId, reason) : { timeLogId, status: TimeLogRefileStatusEnum.REFILED }),
				project: entry.projectId
					? (projectOf.get(entry.projectId) ?? { id: entry.projectId, name: null })
					: null,
				...(facts.task ? { task: facts.task } : {})
			});
		}
		const refiled = items.filter((item) => item.status === TimeLogRefileStatusEnum.REFILED).length;
		return { preview, refiled, skipped: items.length - refiled, items };
	}

	/**
	 * Files one entry under its task's project, or, in a preview, tells whether it would be.
	 *
	 * @param entry The entry, as read.
	 * @param facts What decides it, as read.
	 * @param preview Whether nothing is written.
	 * @returns Why it is left as it is; nothing when it is refiled, or would be.
	 */
	private async refile(
		entry: TimeLog,
		facts: IRefileFacts,
		preview: boolean
	): Promise<TimeLogRefileSkipReasonEnum | undefined> {
		const refusal = skipReasonOf(entry, facts);
		if (refusal) {
			return refusal;
		}
		const changes: Partial<ITimeLog> = { projectId: facts.task.project.id };
		const verdict = await this.writeGuard?.beforeUpdate?.({
			timeLog: entry,
			changes,
			kind: TimeLogUpdateKind.EDIT
		});
		if (verdict) {
			return verdict.code === ApiErrorCode.TIMESHEET_LOCKED
				? TimeLogRefileSkipReasonEnum.TIMESHEET_LOCKED
				: TimeLogRefileSkipReasonEnum.NOT_ALLOWED;
		}
		if (preview) {
			return undefined;
		}
		let isWriting = false;
		try {
			await this.commandBus.execute(
				new TimeLogUpdateCommand(
					// A person changed the entry, so it counts as edited, as after an edit in the timesheet pages
					{ ...changes, editedAt: new Date() } as Partial<TimeLog>,
					entry.id,
					undefined,
					false,
					// No actor: the history names the person who asks
					{ reason: TimeLogHistoryReasonEnum.REFILED_TO_TASK_PROJECT },
					false,
					{
						assertBeforeWrite: async (manager, current) => {
							await this.assertStillAllowed(manager, current, entry, facts);
							isWriting = true;
						}
					}
				)
			);
			return undefined;
		} catch (error) {
			if (error instanceof TimeLogRefileSkippedError) {
				return error.reason;
			}
			// Deleted since it was read
			if (error instanceof NotFoundException) {
				return TimeLogRefileSkipReasonEnum.NOT_FOUND;
			}
			// The command reads the entry back once it is saved: when only that fails, the entry is refiled all the same
			const isSaved = isWriting && (await this.isFiledUnder(entry, facts.task.project.id));
			const outcome = isSaved ? 'was refiled, but the command failed afterwards' : 'could not be refiled';
			// The entries before it are saved and the ones after it can be: the failure is this entry's alone
			this.logger.error(`Time log ${entry.id} ${outcome}`, (error as Error)?.stack ?? String(error));
			return isSaved ? undefined : TimeLogRefileSkipReasonEnum.FAILED;
		}
	}

	/** Whether an entry is stored under a project now; no when it cannot be read. */
	private async isFiledUnder({ id, tenantId, organizationId }: TimeLog, projectId: ID): Promise<boolean> {
		try {
			return await this.typeOrmTimeLogRepository.manager.exists(TimeLog, {
				where: { id, tenantId, organizationId, projectId }
			});
		} catch {
			return false;
		}
	}

	/**
	 * Judges an entry again under its lock, in the transaction that is about to refile it: it is still the time of the
	 * person the caller may change it for, its project and its task are those the answer names, the task still belongs
	 * to the project it is filed under now, and it is still neither running, nor billed, nor on an approved or locked
	 * timesheet.
	 *
	 * @param manager The transaction of the write.
	 * @param current The entry, read under its lock.
	 * @param planned The entry as it was read before.
	 * @param facts What was read with it.
	 * @throws TimeLogRefileSkippedError When it may not be refiled any more.
	 */
	private async assertStillAllowed(
		manager: EntityManager,
		current: ITimeLog,
		planned: TimeLog,
		facts: IRefileFacts
	): Promise<void> {
		if (current.deletedAt) {
			throw new TimeLogRefileSkippedError(TimeLogRefileSkipReasonEnum.NOT_FOUND);
		}
		if (String(current.employeeId) !== String(planned.employeeId)) {
			throw new TimeLogRefileSkippedError(TimeLogRefileSkipReasonEnum.CHANGED);
		}
		const scope: IEntryScope = { tenantId: current.tenantId, organizationId: current.organizationId };
		const tasks = await readTasks(manager, [current], scope);
		const isInvoiced = (await readInvoicedIds(manager, [current], scope)).has(current.id);
		const timesheet = await readTimesheetForChange(manager, current);
		const task = tasks.get(current.taskId);
		// Its project, its task or the task's project is another one now: the answer would name what it no longer is,
		// or the project about to be written is not the task's
		const isAsPlanned =
			(current.projectId ?? null) === (planned.projectId ?? null) &&
			task?.id === facts.task.id &&
			task?.project?.id === facts.task.project.id;
		if (!isAsPlanned) {
			throw new TimeLogRefileSkippedError(TimeLogRefileSkipReasonEnum.CHANGED);
		}
		const refusal = skipReasonOf(current, { task, timesheet, isInvoiced });
		if (refusal) {
			throw new TimeLogRefileSkippedError(refusal);
		}
	}

	/**
	 * What decides each entry (its task's project, its timesheet, whether an invoice bills it), read for all of them.
	 *
	 * @param manager Reads them.
	 * @param entries The entries the caller may change.
	 * @param scope Where they are read.
	 */
	private async readFacts(
		manager: EntityManager,
		entries: readonly ITimeLog[],
		scope: IEntryScope
	): Promise<Map<ID, IRefileFacts>> {
		const tasks = await readTasks(manager, entries, scope);
		const invoicedIds = await readInvoicedIds(manager, entries, scope);
		const timesheetIds = distinct(entries.map((entry) => entry.timesheetId));
		const timesheets = timesheetIds.length
			? await manager.find(Timesheet, {
					where: { id: In(timesheetIds), tenantId: scope.tenantId },
					select: { id: true, status: true, isBilled: true, lockedAt: true },
					loadEagerRelations: false,
					withDeleted: true
				})
			: [];
		const timesheetOf = new Map(timesheets.map((timesheet) => [timesheet.id, timesheet]));
		return new Map(
			entries.map((entry) => [
				entry.id,
				{
					task: tasks.get(entry.taskId),
					timesheet: timesheetOf.get(entry.timesheetId),
					isInvoiced: invoicedIds.has(entry.id)
				}
			])
		);
	}

	/**
	 * Whether the caller may change a member's time in the organization, by the rule of an edit in the timesheet pages:
	 * their own, a member's they manage, or everyone's. Asked once per member.
	 */
	private permissionsPerMember({ organizationId }: IEntryScope): (employeeId: ID) => Promise<boolean> {
		const answers = new Map<ID, boolean>();
		return async (employeeId) => {
			if (!answers.has(employeeId)) {
				answers.set(
					employeeId,
					await this.managedEmployeeService.canManageEmployee(employeeId, undefined, organizationId)
				);
			}
			return answers.get(employeeId);
		};
	}

	/**
	 * The scope of a request, in an organization whose time tracking controls are on. The route's guard asks for the
	 * organization the caller works in, and a request may name another one of theirs.
	 *
	 * @throws NotFoundException While they are off, as the route answers then.
	 */
	private async scopeUnderControls(organizationId: ID): Promise<IEntryScope> {
		const scope: IEntryScope = { tenantId: RequestContext.currentTenantId(), organizationId };
		if (!(await this.features.isFeatureEnabledIn(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, scope))) {
			throw new NotFoundException('The time tracking controls are off in this organization');
		}
		return scope;
	}

	/**
	 * The start the next page continues from. It is compared as the database stores it, read from the entry the page
	 * before ended with: a date goes through JavaScript in milliseconds, and a start stored finer than that would repeat
	 * its entry. An entry gone, or moved to another start since, leaves the start the cursor carries.
	 */
	private async startAfter(
		position: IPagePosition,
		scope: IEntryScope
	): Promise<{ startedAfter: string; parameters: Record<string, unknown> }> {
		const last = await this.typeOrmTimeLogRepository.manager.findOne(TimeLog, {
			where: { id: position.id, ...scope },
			select: { id: true, startedAt: true },
			loadEagerRelations: false,
			withDeleted: true
		});
		const keepsItsStart = !!last?.startedAt && new Date(last.startedAt).getTime() === position.startedAt.getTime();
		if (!keepsItsStart) {
			return { startedAfter: ':positionStartedAt', parameters: { positionStartedAt: position.startedAt } };
		}
		return {
			startedAfter: `(SELECT "last_entry"."startedAt" FROM "time_log" "last_entry" WHERE "last_entry"."id" = :lastEntryId)`,
			parameters: { lastEntryId: last.id }
		};
	}
}

/**
 * Why an entry is not refiled, or nothing when it can be: the one rule a preview, an apply and the check under the
 * entry's lock share. "Nothing to change" comes before what would refuse the change, since there is none. A break is
 * left as it was recorded, whatever its task: time that follows the task's project is work.
 */
function skipReasonOf(entry: ITimeLog, facts: IRefileFacts): TimeLogRefileSkipReasonEnum | undefined {
	const taskProjectId = facts.task?.project?.id;
	if (!taskProjectId || isBreak(entry)) {
		return TimeLogRefileSkipReasonEnum.NO_TASK_PROJECT;
	}
	if (entry.projectId && String(entry.projectId) === String(taskProjectId)) {
		return TimeLogRefileSkipReasonEnum.NOTHING_TO_CHANGE;
	}
	if (entry.isRunning || !entry.stoppedAt) {
		return TimeLogRefileSkipReasonEnum.RUNNING;
	}
	if (facts.timesheet?.status === TimesheetStatus.APPROVED) {
		return TimeLogRefileSkipReasonEnum.TIMESHEET_APPROVED;
	}
	// A billed timesheet is closed as a locked one is: the client was charged for its time
	if (facts.timesheet?.lockedAt || facts.timesheet?.isBilled === true) {
		return TimeLogRefileSkipReasonEnum.TIMESHEET_LOCKED;
	}
	if (facts.isInvoiced) {
		return TimeLogRefileSkipReasonEnum.INVOICED;
	}
	return undefined;
}

/** The entry a cursor names, or nothing for the first page. A cursor this report did not make is refused (400). */
function pagePositionOf(cursor: string | undefined): IPagePosition | null {
	if (!cursor) {
		return null;
	}
	try {
		const { sortValue, id } = CursorCodec.decodeForSort(cursor, MISMATCH_SORT);
		const startedAt = new Date(sortValue);
		if (Number.isNaN(startedAt.getTime()) || !isUUID(id)) {
			throw new ApiQueryError('QUERY_CURSOR_INVALID', 'The cursor does not name a time entry.');
		}
		return { startedAt, id };
	} catch (error) {
		throw isApiQueryError(error) ? toApiException(error) : error;
	}
}

/** An entry of the report, as it is answered. */
function mismatchOf(timeLog: TimeLog): ITimeLogProjectMismatch {
	const { employee, project, task } = timeLog;
	const user = employee.user;
	return {
		id: timeLog.id,
		employee: {
			id: employee.id,
			fullName: [user?.firstName, user?.lastName].filter(Boolean).join(' '),
			imageUrl: user?.imageUrl ?? null
		},
		startedAt: timeLog.startedAt,
		stoppedAt: timeLog.stoppedAt ?? null,
		duration: timeLog.duration,
		isRunning: timeLog.isRunning === true,
		project: { id: timeLog.projectId, name: project?.name ?? null },
		task: { id: task.id, title: task.title, project: { id: task.project.id, name: task.project.name } }
	};
}

/** A skipped entry, with the reason. */
function skipped(timeLogId: ID, reason: TimeLogRefileSkipReasonEnum): ITimeLogRefileItem {
	return { timeLogId, status: TimeLogRefileStatusEnum.SKIPPED, reason };
}

/** The ids given, each once, without the empty ones. */
function distinct(ids: ReadonlyArray<ID | null | undefined>): ID[] {
	return [...new Set(ids.filter((id): id is ID => !!id))];
}

/**
 * The tasks of some entries, in the entries' organization, each with its project unless that one was deleted or is not
 * the organization's: the report lists no entry of such a task either.
 */
async function readTasks(
	manager: EntityManager,
	entries: readonly ITimeLog[],
	{ tenantId, organizationId }: IEntryScope
): Promise<Map<ID, ITimeLogMismatchTask>> {
	const taskIds = distinct(entries.map((entry) => entry.taskId));
	if (taskIds.length === 0) {
		return new Map();
	}
	const tasks = await manager.find(Task, {
		where: { id: In(taskIds), tenantId, organizationId },
		select: {
			id: true,
			title: true,
			tenantId: true,
			organizationId: true,
			project: { id: true, name: true, tenantId: true, organizationId: true }
		},
		relations: { project: true },
		loadEagerRelations: false
	});
	return new Map(
		tasks.map((task) => {
			const { id, title, project } = task;
			// Compared with the task's own ids: a request may spell the organization's in capitals
			const isOfScope = project?.tenantId === task.tenantId && project?.organizationId === task.organizationId;
			return [id, { id, title, project: project && isOfScope ? { id: project.id, name: project.name } : null }];
		})
	);
}

/** The projects some entries are filed under, by id. */
async function readProjects(
	manager: EntityManager,
	entries: readonly ITimeLog[],
	{ tenantId }: IEntryScope
): Promise<Map<ID, ITimeLogMismatchProject>> {
	const projectIds = distinct(entries.map((entry) => entry.projectId));
	if (projectIds.length === 0) {
		return new Map();
	}
	const projects = await manager.find(OrganizationProject, {
		where: { id: In(projectIds), tenantId },
		select: { id: true, name: true },
		loadEagerRelations: false
	});
	return new Map(projects.map(({ id, name }) => [id, { id, name }]));
}

/** The entries a live invoice bills, among those given (see `notOnLiveInvoice`). */
async function readInvoicedIds(
	manager: EntityManager,
	entries: readonly ITimeLog[],
	{ tenantId }: IEntryScope
): Promise<Set<ID>> {
	const linkedIds = entries.filter((entry) => !!entry.invoiceItemId).map((entry) => entry.id);
	if (linkedIds.length === 0) {
		return new Set();
	}
	const free = await manager
		.createQueryBuilder(TimeLog, 'time_log')
		.select('time_log.id')
		.where({ id: In(linkedIds), tenantId, invoiceItemId: Not(IsNull()) })
		.andWhere(notOnLiveInvoice(p(`"time_log"."invoiceItemId"`)), NOT_ON_LIVE_INVOICE_PARAMETERS)
		.getMany();
	const freeIds = new Set(free.map((entry) => entry.id));
	return new Set(linkedIds.filter((id) => !freeIds.has(id)));
}

/**
 * The timesheet of an entry about to be written, read under a shared lock an approval waits for: one that landed before
 * is seen, one that comes after waits until the entry is written. The read never waits (`SKIP LOCKED`): the entry is
 * locked already, and a task's move to another project locks the timesheets before the entries, so a wait here could
 * close a lock cycle with it. A timesheet held for a change (an approval in flight) leaves the entry as it is instead.
 *
 * @throws TimeLogRefileSkippedError When another transaction holds it.
 */
async function readTimesheetForChange(
	manager: EntityManager,
	{ timesheetId, tenantId }: ITimeLog
): Promise<IRefileFacts['timesheet']> {
	if (!timesheetId) {
		return null;
	}
	const locksRows = locksRowsForChange();
	const timesheet = await manager.findOne(Timesheet, {
		where: { id: timesheetId, tenantId },
		select: { id: true, status: true, isBilled: true, lockedAt: true },
		loadEagerRelations: false,
		withDeleted: true,
		...(locksRows ? { lock: { mode: 'pessimistic_read' as const, onLocked: 'skip_locked' as const } } : {})
	});
	// The entry's key keeps its timesheet while the entry is locked: a row the read skipped is held for a change
	if (locksRows && !timesheet) {
		throw new TimeLogRefileSkippedError(TimeLogRefileSkipReasonEnum.CHANGED);
	}
	return timesheet;
}
