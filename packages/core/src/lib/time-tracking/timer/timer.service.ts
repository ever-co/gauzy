import {
	Injectable,
	Logger,
	BadRequestException,
	NotFoundException,
	ForbiddenException,
	ConflictException,
	HttpException,
	HttpStatus,
	Inject,
	NotAcceptableException,
	Optional,
	RequestTimeoutException,
	UnprocessableEntityException
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
	IsNull,
	Between,
	Not,
	In,
	LessThanOrEqual,
	MoreThanOrEqual,
	FindOneOptions,
	FindOptionsRelations,
	FindOptionsWhere,
	Or,
	Equal,
	EntityManager
} from 'typeorm';
import * as moment from 'moment';
import {
	TimeLogType,
	ITimerStatus,
	ITimerToggleInput,
	ITimerStartMoveInput,
	ITimerDiscardInput,
	IDateRange,
	TimeLogSourceEnum,
	ITimerStatusInput,
	ITimeLog,
	PermissionsEnum,
	RolesEnum,
	ITimeSlot,
	ITimesheet,
	IEmployee,
	IEmployeeFindInput,
	ID,
	IOrganization
} from '@gauzy/contracts';
import { environment as env } from '@gauzy/config';
import { isNotEmpty } from '@gauzy/utils';
import {
	DailyPlan,
	Employee,
	OrganizationTeam,
	OrganizationTeamEmployee,
	TimeLog,
	TimeSlot
} from '../../core/entities/internal';
import { RequestContext } from '../../core/context';
import {
	MultiORM,
	MultiORMEnum,
	getDateRangeFormat,
	getORMType,
	parseFindOptionsRelations,
	parseTypeORMFindToMikroOrm,
	wrapSerialize,
	validateDateRange
} from '../../core/utils';
import { assertSensitiveRelationsAllowed } from '../../core/util/sensitive-relations.helper';
import { withoutTrackedDataRelations } from '../../core/util/tracked-data-sensitive-relations.config';
import { prepareSQLQuery as p } from '../../database/database.helper';
import { EmployeeService } from '../../employee/employee.service';
import { ManagedEmployeeService } from '../../employee/managed-employee.service';
import { FeatureService, IFeatureToggleScope } from '../../feature/feature.service';
import { ITrackingTurnedOffScope } from './events/tracking-turned-off.event';
import {
	DeleteTimeSpanCommand,
	IGetConflictTimeLogCommand,
	ScheduleTimeLogEntriesCommand,
	TimeLogCreateCommand,
	TimeLogDeleteCommand,
	TimeLogUpdateCommand,
	UpdateEmployeeTotalWorkedHoursCommand
} from '../time-log/commands';
import { TimesheetFirstOrCreateCommand, TimesheetRecalculateCommand } from '../timesheet/commands';
import { ActivityMeasurement } from '../time-slot/activity-measurement';
import { generateTimeSlots } from '../time-slot/utils';
import {
	assertRequiredContext,
	assertWebTimerAllowed,
	projectIdFollowingTask,
	requirementsUnderControls,
	projectIdForEntry,
	teamIdForEntry
} from '../time-log/organization-tracking-requirements';
import { billableOfProject } from '../time-log/project-billable';
import { isTrackerSource, postsHeartbeatSlots } from '../time-log/tracker-source';
import { loadTimeLogTags, sentTagIds, timeLogTagsOf } from '../time-log/time-log-tags';
import { assertBreakOverlapsNothing, assertBreaksAllowedIn, breakEnd, isBreak } from '../time-log/break-rules';
import { TimeSlotDurationRecalculateCommand } from '../time-slot/commands';
import { timeSlotIdsReachedBy } from '../time-slot/utils';
import { TypeOrmTimeLogRepository } from '../time-log/repository/type-orm-time-log.repository';
import { MikroOrmTimeLogRepository } from '../time-log/repository/mikro-orm-time-log.repository';
import { TypeOrmEmployeeRepository } from '../../employee/repository/type-orm-employee.repository';
import { MikroOrmEmployeeRepository } from '../../employee/repository/mikro-orm-employee.repository';
import {
	TimeLogQueryParams,
	addRelationsToQuery,
	buildCommonQueryParameters,
	buildLogQueryParameters,
	buildRunningLogQueryParameters,
	exclusiveWindowEnd,
	secondsWithinWindow
} from './timer.helper';
import { discardDisabledRefusal, discardTooLateRefusal, TIMER_DISCARD_TRACKER_RUN } from './timer-discard-rule';
import {
	DAILY_PLAN_REQUIRED,
	PLAN_RULE_SOURCES,
	TASK_NOT_PLANNED,
	planDatesForStart,
	planHasTasks,
	planHoldsTask
} from './timer-plan-rule';
import {
	StartMoveRefusal,
	TIMER_NOT_RUNNING,
	TIMER_START_CHANGED,
	TIMER_START_OVERLAP,
	movesStartEarlier,
	startMoveRefusal
} from './timer-start-move-rule';
import {
	HeldTimerTurn,
	SqlTimerTurnStore,
	takeTimerTurn,
	TimerTurnOptions,
	TimerTurnStore
} from './employee-timer-turn';
import { assertWriteAllowed, ITimeLogWriteGuard, TIME_LOG_WRITE_GUARD } from '../time-tracking.ports';

// Get the type of the Object-Relational Mapping (ORM) used in the application.
const ormType: MultiORM = getORMType();

/**
 * The Ever Teams clients: web, mobile and the timers embedded in other products (the kit). Their timer starts name a
 * task and, in installed versions, no project, so the log's project is taken from the task; the other clients keep
 * writing what they send.
 */
const PROJECT_FROM_TASK_SOURCES: ReadonlyArray<string> = [
	TimeLogSourceEnum.TEAMS,
	TimeLogSourceEnum.MOBILE,
	TimeLogSourceEnum.EMBED
];

/**
 * The Ever Teams clients: web, mobile and the embedded timers. They are the ones that turn tracking off per team, so
 * only their starts are held to that switch; the other clients of this API never set it and keep their behavior.
 */
const TEAM_TRACKING_SWITCH_SOURCES: ReadonlyArray<string> = [
	TimeLogSourceEnum.TEAMS,
	TimeLogSourceEnum.MOBILE,
	TimeLogSourceEnum.EMBED
];

/**
 * How long a start or a stop of an employee's timer keeps their turn, in this process, before the next one may go on
 * anyway: one that hangs holds the employee's timer this long at most, as the desktop timer's own lock does. It counts
 * from when the start or stop holds the turn every API process shares (`inEmployeeTurn`), not from when the next one
 * arrived.
 */
export const EMPLOYEE_TURN_FAILSAFE_MS = 120_000;

/**
 * How a start or stop takes the employee's turn every API process shares (`employee_timer_turn`): the turn lasts the
 * failsafe time, as the order in each process does, and a start or stop waits for it as long, trying again every tenth
 * of a second. A holder gives it up 5 s before it ends, against clocks that drift between API processes.
 */
export const EMPLOYEE_TIMER_TURN_OPTIONS: TimerTurnOptions = {
	lengthMs: EMPLOYEE_TURN_FAILSAFE_MS,
	waitMs: EMPLOYEE_TURN_FAILSAFE_MS,
	retryMs: 100,
	marginMs: 5_000,
	now: () => Date.now(),
	sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
};

/** A start or a stop holding the employee's turn (`inEmployeeTurn`). */
export interface EmployeeTurn {
	/**
	 * Whether this start or stop still holds the turn. It loses it only when the next one goes on after the failsafe
	 * time (`EMPLOYEE_TURN_FAILSAFE_MS`): from then on it writes no time log, so it neither creates a second run nor
	 * ends the next one's. One that is slow while nobody waits keeps it.
	 */
	isHeld(): boolean;

	/**
	 * Throws once the turn has passed to the next start or stop (see `isHeld`).
	 *
	 * @throws RequestTimeoutException when the turn has passed.
	 */
	assertHeld(): void;
}

/** The start or stop of an employee queued last in this process (`inEmployeeTurn`). */
interface QueuedTurn {
	/** Settles once that start or stop has settled, or once it has run for the failsafe time; never rejects. */
	readonly end: Promise<void>;
	/** Called by the next start or stop as it goes on: one still running then loses the turn. */
	readonly passOn: () => void;
}

/** A ten-minute window of a run's range (`generateTimeSlots`): its start, its end, the seconds the run covers in it. */
interface RunWindow {
	startedAt: Date;
	stoppedAt: Date;
	duration: number;
}

/**
 * The length of a run's window, in seconds.
 *
 * @param window - The window.
 */
function windowSecondsOf(window: RunWindow): number {
	return moment.utc(window.stoppedAt).diff(moment.utc(window.startedAt).startOf('minute'), 'seconds');
}

/** A run another one replaced, as its stop wrote it, and the logs it overlapped before that stop: the ones it cuts. */
interface ReplacedRunOverlaps {
	readonly run: ITimeLog;
	readonly overlapping: ID[];
}

/**
 * Whether a stop or a toggle names the time log it is for. Only a missing id (`undefined` or `null`) names none. An
 * empty one, which the GraphQL `ID` input lets through where the REST body refuses it, still names a log, which is not
 * the running one: the stop is refused instead of ending whatever runs.
 */
function isTimeLogNamed(input: ITimerToggleInput): boolean {
	return input.timeLogId !== undefined && input.timeLogId !== null;
}

/**
 * The exception that answers a refused move of the running timer's start: its status, its message and its code, which
 * a client reads to say why in its own language.
 */
function startMoveException(refusal: StartMoveRefusal): HttpException {
	const body = { message: refusal.message, code: refusal.code };
	switch (refusal.status) {
		case HttpStatus.FORBIDDEN:
			return new ForbiddenException(body);
		case HttpStatus.CONFLICT:
			return new ConflictException(body);
		default:
			return new BadRequestException(body);
	}
}

/**
 * The timer's stop of a run it read as running (`stopsRun`): written only while the row still runs.
 *
 * @param stop - The stop's changes.
 * @param run - The run, by id or as read.
 */
function stopOf(stop: Partial<ITimeLog>, run: ID | TimeLog): TimeLogUpdateCommand {
	return new TimeLogUpdateCommand(stop, run, undefined, false, undefined, true);
}

/**
 * Where a log read back as stopped ends: nothing when it could not be read, or is stored without an end.
 *
 * @param log The log as read back (`storedStoppedLog`).
 */
function storedEndOf(log: ITimeLog | undefined): Date | undefined {
	return log?.stoppedAt ? moment.utc(log.stoppedAt).toDate() : undefined;
}

@Injectable()
export class TimerService {
	private readonly logger = new Logger(TimerService.name);

	protected ormType: MultiORM = ormType;

	constructor(
		readonly typeOrmTimeLogRepository: TypeOrmTimeLogRepository,
		readonly mikroOrmTimeLogRepository: MikroOrmTimeLogRepository,
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		readonly mikroOrmEmployeeRepository: MikroOrmEmployeeRepository,
		private readonly _employeeService: EmployeeService,
		private readonly _commandBus: CommandBus,
		private readonly _managedEmployeeService: ManagedEmployeeService,
		// Asked before a run starts, when a feature binds it; unbound, nothing is asked.
		@Optional() @Inject(TIME_LOG_WRITE_GUARD) private readonly writeGuard?: ITimeLogWriteGuard,
		// Tells whether the time tracking controls are on; a service built without it applies none of them.
		@Optional() private readonly _features?: FeatureService,
		// Marks the slots a moved start makes as not measured where activity is not; built without it, none is marked.
		@Optional() private readonly _activityMeasurement?: ActivityMeasurement
	) {}

	/**
	 * The organization's switches as a start meets them: "time follows the task's project" counts only while the time
	 * tracking controls are on, whatever its stored value. The feature is read only when the switch is set.
	 *
	 * @param organization The employee's organization, with its switches.
	 * @param scope That organization and its tenant.
	 */
	private async trackingRequirementsOf(
		organization: IOrganization | undefined,
		scope: IFeatureToggleScope
	): Promise<IOrganization | undefined> {
		return await requirementsUnderControls(organization, this._features, scope);
	}

	/**
	 * Refuses a run about to start when the bound guard refuses it (422 with its code).
	 *
	 * @param run - The run, as the start writes it.
	 */
	private async assertStartAllowed(run: Partial<ITimeLog>): Promise<void> {
		const verdict = await this.writeGuard?.beforeStart?.({ run });
		assertWriteAllowed(verdict);
	}

	/**
	 * Fetches an employee based on the provided query.
	 *
	 * @param query - The query parameters to find the employee.
	 * @returns A Promise resolving to the employee entity or null.
	 */
	async fetchEmployee(query: IEmployeeFindInput): Promise<IEmployee | null> {
		// Replace 'Employee' with your actual Employee entity type
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmEmployeeRepository.findOneByOptions(query);
			case MultiORMEnum.TypeORM:
				return await this.typeOrmEmployeeRepository.findOneByOptions(query);
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Whether a timer status request that names an employee reads that employee (true) or the caller, as a request
	 * naming the caller themselves always did (false). A caller who may act for every employee reads anyone; a manager
	 * of the employee (ManagedEmployeeService) reads them too. Anyone else is refused: they used to get their own
	 * status back, labelled as the colleague's, with no error.
	 *
	 * @throws ForbiddenException when the caller may not read the named employee's status.
	 */
	private async readsStatusOfNamedEmployee(employeeId: ID, organizationId: ID): Promise<boolean> {
		const actsForEveryEmployee = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
		if (actsForEveryEmployee) {
			return true;
		}

		const callerEmployeeId = RequestContext.currentEmployeeId();
		if (employeeId === callerEmployeeId) {
			return false;
		}

		const managesEmployee = await this._managedEmployeeService.canManageEmployee(
			employeeId,
			undefined,
			organizationId
		);
		if (!managesEmployee) {
			throw new ForbiddenException("You can't see this employee's timer status.");
		}
		return true;
	}

	/**
	 * Implementation of timer status logic
	 * This is intended to be used directly by the command handler
	 */
	async getTimerStatus(request: ITimerStatusInput): Promise<ITimerStatus> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		assertSensitiveRelationsAllowed(this.typeOrmTimeLogRepository.metadata, request.relations);

		const tenantId = RequestContext.currentTenantId() || request.tenantId;
		const { organizationId, source, todayStart, todayEnd } = request;

		let employee: IEmployee;

		const namedEmployeeId = request.employeeId;
		const namesAnEmployee = isNotEmpty(namedEmployeeId);
		let readsNamedEmployee = false;
		if (namesAnEmployee) {
			readsNamedEmployee = await this.readsStatusOfNamedEmployee(namedEmployeeId, organizationId);
		}

		if (readsNamedEmployee) {
			// Someone else's log: the tracked data hanging off it (slots, screenshots) stays out, as on the worked status
			request = { ...request, relations: withoutTrackedDataRelations(request.relations) };
			employee = await this.fetchEmployee({ id: namedEmployeeId, tenantId, organizationId });
		} else {
			const userId = RequestContext.currentUserId();
			employee = await this.fetchEmployee({ userId, tenantId, organizationId });
		}

		if (!employee) {
			throw new NotFoundException("We couldn't find the employee you were looking for.");
		}

		const { id: employeeId } = employee;

		/** The day "today" covers: the client's own day when it sends the bounds, else the server's. */
		const todayWindowStart = moment.utc(todayStart || moment().startOf('day'));
		const todayWindowEnd = moment.utc(todayEnd || moment().endOf('day'));
		const { start, end } = getDateRangeFormat(todayWindowStart, todayWindowEnd);
		// `todayEnd` is inclusive (`23:59:59.999`, or `23:59:59`); today's seconds are counted up to the exclusive end
		// after it, so a log running through the day's end counts the last second too. The queries keep `end`.
		const countedUntil = exclusiveWindowEnd(todayWindowEnd);

		let logs: TimeLog[] = [];

		// Define common parameters for querying
		const queryParams = {
			...(source ? { source } : {}),
			startedAt: Between<Date>(start as Date, end as Date),
			stoppedAt: Not(IsNull()),
			employeeId,
			tenantId,
			organizationId
		};

		// Today's completed logs are those overlapping today's window, not only those started in it: a timer that ran
		// past midnight kept its after-midnight part in today's duration while it ran (see the running log below), and
		// lost it the moment it was stopped. Each completed log is counted for its part inside the window only.
		const completedQueryParams = {
			...queryParams,
			startedAt: LessThanOrEqual<Date>(end as Date),
			stoppedAt: MoreThanOrEqual<Date>(start as Date)
		};

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				/**
				 * Get today's completed timelogs
				 */
				const parseQueryParams = parseTypeORMFindToMikroOrm<TimeLog>(
					buildLogQueryParameters(completedQueryParams)
				);
				const items = await this.mikroOrmTimeLogRepository.findAll(parseQueryParams);
				// Optionally wrapSerialize is a function that serializes the entity
				logs = items.map((entity: TimeLog) => wrapSerialize(entity)) as TimeLog[];
				break;

			case MultiORMEnum.TypeORM:
				// Get today's completed timelogs.
				// typeorm-v1: the legacy `join` find-option was removed and `find()` rejects it at
				// runtime. `buildLogQueryParameters` still carries that inner join for the MikroORM
				// path; for TypeORM we apply it explicitly on the query builder — an inner join on
				// `timeSlots` filters to time logs that have at least one time slot.
				const completedLogQueryParams = buildLogQueryParameters(completedQueryParams);
				logs = await this.typeOrmTimeLogRepository
					.createQueryBuilder('time_log')
					.setFindOptions({ where: completedLogQueryParams.where, order: completedLogQueryParams.order })
					.innerJoin('time_log.timeSlots', 'time_slots')
					.getMany();
				break;

			default:
				throw new Error(`Not implemented for ${ormType}`);
		}

		// The running log first, whatever day it started on: a timer started before `todayStart` (one still
		// running past midnight) is the log running now, and today's window alone never found it, so the status
		// read "stopped" until the timer was stopped. Only when none runs does today's last (completed) log stand in.
		const lastLog: TimeLog | null =
			(await this.findLastTimeLog(buildRunningLogQueryParameters(queryParams), request)) ??
			(await this.findLastTimeLog(buildCommonQueryParameters(queryParams), request));

		const status: ITimerStatus = {
			duration: 0,
			running: false,
			lastLog: null
		};

		// Completed logs, each for its part inside today's window: one started yesterday counts from `todayStart`, one
		// stopped after `todayEnd` up to `todayEnd`. The running log is not among them (`isRunning: false`), and is
		// left out by id as well, so its time is counted once, below.
		const runningLogId = lastLog?.isRunning ? lastLog.id : null;
		// A break is not worked time: neither a completed break nor a running one counts in today's duration.
		status.duration += logs
			.filter((log) => log && log.id !== runningLogId && !isBreak(log))
			.reduce(
				(sum, log) => sum + secondsWithinWindow(log.startedAt, log.stoppedAt, todayWindowStart, countedUntil),
				0
			);

		// Calculate last TimeLog duration
		if (lastLog) {
			// The tags the last log is filed under, which the timer shows beside its notes
			await loadTimeLogTags(this.typeOrmTimeLogRepository.manager, [lastLog]);
			status.lastLog = lastLog;
			// A running break is not a running timer: `lastLog` shows the break, `running` stays false, so a client that
			// does not know breaks shows the timer stopped and posts no heartbeat slots during it
			status.running = lastLog.isRunning && !isBreak(lastLog);

			if (status.running) {
				// Today's duration holds only the part of the running log inside today's window: a timer started
				// before `todayStart` counts from `todayStart`, its earlier part belongs to the day it started on.
				// `lastLog` stays the whole log, so a client still reads the full session from its `startedAt`.
				// The same clipping as the completed logs above, so a log counts the same before and after it stops.
				status.duration += secondsWithinWindow(lastLog.startedAt, moment(), todayWindowStart, countedUntil);
			}
		}

		return status;
	}

	/**
	 * Finds the latest time log matching the query, with the relations the request asks for.
	 *
	 * @param queryParams - The query, as `buildCommonQueryParameters` / `buildRunningLogQueryParameters` build it.
	 * @param request - The timer status request, whose `relations` are loaded on the log.
	 * @returns The latest matching time log, or null when none matches.
	 */
	private async findLastTimeLog(
		queryParams: TimeLogQueryParams,
		request: ITimerStatusInput
	): Promise<TimeLog | null> {
		// Adds relations from the request to the query parameters.
		addRelationsToQuery(queryParams, request);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				// Converts TypeORM-style query parameters to a format compatible with MikroORM.
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<TimeLog>(queryParams);
				return (await this.mikroOrmTimeLogRepository.findOne(where, mikroOptions)) as TimeLog;
			}
			case MultiORMEnum.TypeORM:
				return await this.typeOrmTimeLogRepository.findOne({
					...queryParams,
					relations: parseFindOptionsRelations(queryParams.relations)
				});
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Implementation of start timer logic
	 * This is intended to be used directly by the command handler
	 */
	async startTimer(request: ITimerToggleInput): Promise<ITimeLog> {
		this.debug(() => `Start Timer Request (${moment.utc(request.startedAt).toDate()}): ${JSON.stringify(request)}`);

		// Destructure the necessary parameters from the request
		const { source, logType, taskId, organizationContactId, description, isBillable, version } = request;

		// Retrieve the tenant ID from the current context or the provided one in the request
		const tenantId = RequestContext.currentTenantId() ?? request.tenantId;

		// Determine the start date and time in UTC
		const receivedAt = moment.utc();
		const startedAt = moment.utc(request.startedAt ?? receivedAt).toDate();
		// A start the caller set earlier than the moment the request arrived; never one the server stamped itself
		const setsStart = isNotEmpty(request.startedAt);
		const startsInThePast = setsStart && receivedAt.diff(startedAt, 'seconds') >= 1;
		this.debug(() => `new timer started at: ${startedAt}`);

		// Retrieve the employee information, with the organization whose switches the start must meet
		const employee = await this.findEmployee({ organization: true });

		// A member without an account never runs a timer, whatever its tracking switch says.
		if (employee.isPlaceholder) {
			throw new ForbiddenException('A member without an account does not run a timer.');
		}

		// Throw an exception if the employee is not found or tracking is disabled
		if (!employee.isTrackingEnabled) {
			throw new ForbiddenException(`The time tracking functionality has been disabled for you.`);
		}

		// Get the employee ID
		const { id: employeeId, organizationId } = employee;
		const requirements = await this.trackingRequirementsOf(employee.organization, { tenantId, organizationId });
		const trackedEmployee = { employeeId, organizationId, tenantId };
		const manager = this.typeOrmTimeLogRepository.manager;

		// A start from the web app is refused while its timer is turned off, before any running timer is closed
		assertWebTimerAllowed(requirements, source);

		// A break is refused unless the organization allows breaks; it is not work, so the rules on what work must name
		// (plan, project, team, task) do not apply to it, and it is never billable.
		const startsBreak = logType === TimeLogType.BREAK;
		if (startsBreak) {
			assertBreaksAllowedIn(requirements);
		}

		const teamIdToLog = await teamIdForEntry(manager, trackedEmployee, request, requirements);

		await this.assertTrackingOnInTeam(employeeId, organizationId, tenantId, teamIdToLog, source);

		await this.assertPlannedWhenTeamRequiresIt({
			isBreak: startsBreak,
			employeeId,
			organizationId,
			tenantId,
			organizationTeamId: teamIdToLog,
			taskId,
			source,
			planDay: request.planDay
		});

		// Where the organization files time under the task's project, a start sent with another project is filed under
		// its task's: the run's history keeps the project it was sent with, and the answer names it
		const filing = await projectIdFollowingTask(
			manager,
			trackedEmployee,
			{ taskId, projectId: request.projectId },
			requirements
		);
		const takesTaskProject = PROJECT_FROM_TASK_SOURCES.includes(source);
		const startContext = { taskId, organizationTeamId: teamIdToLog, projectId: filing.projectId };
		const projectIdToLog = await projectIdForEntry(
			manager,
			trackedEmployee,
			startContext,
			requirements,
			takesTaskProject
		);

		const isTrackerStart = isTrackerSource(source);
		const meetsWorkRequirements = !isTrackerStart && !startsBreak;
		if (meetsWorkRequirements) {
			assertRequiredContext(requirements, { taskId, organizationTeamId: teamIdToLog, projectId: projectIdToLog });
		}

		// The tags the run is filed under, checked before anything is stopped or written: one of another organization or
		// tenant refuses the start (ever-co/ever-gauzy#12029)
		const tagsToLog = await timeLogTagsOf(manager, sentTagIds(request.tags) ?? [], { tenantId, organizationId });

		// Billable as the run's project is set when the client asks for it; as the request says otherwise, and for a run
		// without a project (ever-co/ever-teams#5571)
		let projectBillable: boolean | undefined;
		if (request.billableFromProject === true) {
			projectBillable = await billableOfProject(manager, trackedEmployee, { projectId: projectIdToLog, taskId });
		}
		const billable = projectBillable ?? Boolean(isBillable);

		// The run as this start writes it, which a feature that rules on time entries may refuse before anything is
		// stopped or written
		const run = {
			organizationId,
			tenantId,
			employeeId,
			startedAt,
			stoppedAt: startedAt,
			duration: 0,
			source: source || TimeLogSourceEnum.WEB_TIMER,
			logType: logType || TimeLogType.TRACKED,
			projectId: projectIdToLog || null,
			taskId: taskId || null,
			organizationContactId: organizationContactId || null,
			organizationTeamId: teamIdToLog || null,
			description: description || null,
			// A break is never billable
			isBillable: billable && !startsBreak,
			version: version || null,
			isRunning: true,
			tags: tagsToLog
		};
		await this.assertStartAllowed(run);

		// In this process, no other start or stop of the employee comes between closing the runs going and creating
		// this one (inEmployeeTurn)
		return await this.inEmployeeTurn(employeeId, async (turn) => {
			// A break set in the past is refused when it overlaps an entry, before this start stops or writes anything
			const checksPastBreak = startsBreak && startsInThePast;
			if (checksPastBreak) {
				await this.assertBreakStartOverlapsNothing({ employeeId, organizationId, tenantId }, startedAt);
			}

			// Stop any previous running timers: one from another client ends at its last heartbeat, or where this one
			// starts when it never had one
			await this.stopPreviousRunningTimers(employeeId, organizationId, tenantId, startedAt, undefined, turn);

			// A start that took so long that the next one went on creates no run beside that one's
			turn.assertHeld();

			// Create a new time log entry using the command bus. It is written in one transaction with the check that the
			// close above left no other run going (`isOnlyRun`): when one still runs, nothing is written and the start is
			// refused (ever-co/ever-gauzy#11826)
			const { refiledFromProjectId } = filing;
			const timeLog: ITimeLog = await this._commandBus.execute(
				new TimeLogCreateCommand(run, undefined, { isOnlyRun: true, refiledFromProjectId })
			);

			// The next start or stop went on while this run was being written, and may have read the runs going before
			// it was: the run is closed again, and that one decides the timer and the employee's status
			if (!turn.isHeld()) {
				await this.closeRunCreatedLate(timeLog, tenantId);
				turn.assertHeld();
			}

			// Update the employee's tracking status: tracking time when work starts, not during a break, so team
			// presence and older clients do not read a break as tracked time
			await this._employeeService.update(employeeId, {
				isOnline: true,
				isTrackingTime: !startsBreak
			});

			this.debug(() => `last created time log: ${JSON.stringify(timeLog)}`);

			// The newly created time log entry, with the project the start was sent with when it was filed elsewhere:
			// the timer tells the person where its time went
			return refiledFromProjectId ? Object.assign(timeLog, { refiledFromProjectId }) : timeLog;
		});
	}

	/**
	 * Refuses a break whose start, set by the caller in the past, would overlap another entry of the employee: a break never cuts other
	 * entries (see break-rules). A run still going overlaps it too, since that run keeps the end its own time gives it
	 * when the start stops it: stop it first, or start the break now.
	 *
	 * @param employee The employee starting the break, in their organization and tenant.
	 * @param startedAt The start of the break.
	 * @throws ConflictException with the code BREAK_OVERLAP.
	 */
	private async assertBreakStartOverlapsNothing(
		employee: { employeeId: ID; organizationId: ID; tenantId: ID },
		startedAt: Date
	): Promise<void> {
		const now = moment.utc().toDate();
		const conflicts: ITimeLog[] = await this._commandBus.execute(
			new IGetConflictTimeLogCommand({ ...employee, startDate: startedAt, endDate: now, includeSlotless: true })
		);
		const runningLogs = await this.getLastRunningLogs();
		assertBreakOverlapsNothing([...(conflicts ?? []), ...runningLogs]);
	}

	/**
	 * Refuses an Ever Teams start for a team that requires a daily plan when the employee has no plan with tasks
	 * for their day in that team, or when the task they start is in none of those plans. Their day is the one the
	 * client sends (see planDatesForStart), or the days around today for a client that sends none. Ever Teams web
	 * checks the same before starting; the mobile app and older web tabs did not, and the rule stayed advisory.
	 *
	 * @throws UnprocessableEntityException with the code DAILY_PLAN_REQUIRED or TASK_NOT_PLANNED.
	 */
	private async assertPlannedWhenTeamRequiresIt(start: {
		employeeId: ID;
		organizationId: ID;
		tenantId: ID;
		organizationTeamId?: ID | null;
		taskId?: ID;
		source?: TimeLogSourceEnum;
		planDay?: string;
		isBreak?: boolean;
	}): Promise<void> {
		const { employeeId, organizationId, tenantId, organizationTeamId, taskId, source, planDay } = start;
		const isPlanRuleClient = PLAN_RULE_SOURCES.includes(source);
		const plansWork = isPlanRuleClient && !start.isBreak;
		if (!plansWork) {
			return;
		}
		if (!organizationTeamId) {
			return;
		}

		const team = await this.typeOrmTimeLogRepository.manager.findOne(OrganizationTeam, {
			where: { id: organizationTeamId, organizationId, tenantId },
			select: { id: true, requirePlanToTrack: true }
		});
		const teamRequiresPlan = team?.requirePlanToTrack === true;
		if (!teamRequiresPlan) {
			return;
		}

		const { from, to } = planDatesForStart(planDay, moment.utc());
		const plans = await this.typeOrmTimeLogRepository.manager.find(DailyPlan, {
			where: {
				employeeId,
				organizationTeamId,
				organizationId,
				tenantId,
				date: Between(from, to),
				isActive: Or(IsNull(), Equal(true)),
				isArchived: Or(IsNull(), Equal(false))
			},
			relations: { tasks: true }
		});
		const plansWithTasks = plans.filter(planHasTasks);
		if (plansWithTasks.length === 0) {
			throw new UnprocessableEntityException({
				message: 'Your team requires a daily plan before you track time. Plan your day first.',
				code: DAILY_PLAN_REQUIRED
			});
		}

		if (!taskId) {
			return;
		}
		const isTaskPlanned = plansWithTasks.some((plan) => planHoldsTask(plan, taskId));
		if (!isTaskPlanned) {
			throw new UnprocessableEntityException({
				message: "Add this task to today's plan before you track time on it.",
				code: TASK_NOT_PLANNED
			});
		}
	}

	/**
	 * Refuses an Ever Teams start for a team where the employee's tracking is turned off. Ever Teams hides the timer
	 * then, but an open tab from before or the mobile app could still start it.
	 *
	 * @param employeeId The employee starting the timer.
	 * @param organizationId The employee's organization.
	 * @param tenantId The caller's tenant.
	 * @param organizationTeamId The team the timer starts for, if any.
	 * @param source The client starting the timer.
	 */
	private async assertTrackingOnInTeam(
		employeeId: ID,
		organizationId: ID,
		tenantId: ID,
		organizationTeamId: ID | null | undefined,
		source: TimeLogSourceEnum | undefined
	): Promise<void> {
		const isTeamSwitchClient = TEAM_TRACKING_SWITCH_SOURCES.includes(source);
		if (!isTeamSwitchClient) {
			return;
		}
		if (!organizationTeamId) {
			return;
		}
		const membership = await this.typeOrmTimeLogRepository.manager.findOne(OrganizationTeamEmployee, {
			// A membership left inactive or archived no longer ties the employee to the team (NULL counts as current)
			where: {
				employeeId,
				organizationTeamId,
				organizationId,
				tenantId,
				isActive: Or(IsNull(), Equal(true)),
				isArchived: Or(IsNull(), Equal(false))
			},
			select: { id: true, isTrackingEnabled: true }
		});
		const isTrackingOffInTeam = membership?.isTrackingEnabled === false;
		if (isTrackingOffInTeam) {
			throw new ForbiddenException('Time tracking is turned off for you in this team.');
		}
	}

	/**
	 * Implementation of stop timer logic
	 * This is intended to be used directly by the command handler
	 */
	async stopTimer(request: ITimerToggleInput): Promise<ITimeLog> {
		this.debug(() => `Stop Timer Request (${moment.utc(request.stoppedAt).toDate()}): ${JSON.stringify(request)}`);

		// Validate the date range and check if the timer is running
		validateDateRange(request.startedAt, request.stoppedAt);

		// When the stop arrived: a stop that names no time ends the run here, not after it waited for its turn
		const receivedAt = moment.utc().toDate();

		// Fetch the employee details. Turning tracking off does not refuse the stop: a timer still running when an
		// admin turned it off could otherwise never be stopped, and would keep counting time
		const employee = await this.findEmployee();

		// Retrieve tenant ID
		const tenantId = RequestContext.currentTenantId() ?? request.tenantId;
		// Retrieve the employee ID and organization ID
		const { id: employeeId, organizationId } = employee;

		// With no other start or stop of the employee in between, in this process (inEmployeeTurn)
		const stopped = await this.inEmployeeTurn(employeeId, (turn) =>
			this.stopRunningLog(request, employeeId, organizationId, tenantId, turn, receivedAt)
		);

		// The stopped log answers the tags it is filed under, as it did while it ran
		await loadTimeLogTags(this.typeOrmTimeLogRepository.manager, [stopped]);
		return stopped;
	}

	/**
	 * Stops the employee's running log, as `stopTimer` asks, then the runs left going beside it.
	 *
	 * @param request The stop request.
	 * @param employeeId The employee stopping their timer.
	 * @param organizationId The employee's organization.
	 * @param tenantId The employee's tenant.
	 * @param turn The employee's turn this stop holds: once it has passed, the stop writes no time log.
	 * @param receivedAt When the stop arrived, before it waited for its turn: the end of a stop that names none.
	 * @returns The stopped log.
	 * @throws NotAcceptableException when no log of the employee runs.
	 * @throws RequestTimeoutException when the stop took so long that the next start or stop went on.
	 */
	private async stopRunningLog(
		request: ITimerToggleInput,
		employeeId: ID,
		organizationId: ID,
		tenantId: ID,
		turn: EmployeeTurn,
		receivedAt?: Date
	): Promise<ITimeLog> {
		// The runs going as this stop begins, latest first: the latest is the one it stops, any other was left going
		// beside it. The cleanup after the stop handles those only, never a run another client starts meanwhile.
		const includeTimeSlots = true;
		const runningLogs = await this.getLastRunningLogs(includeTimeSlots);
		const runningLogIds = runningLogs.map((log) => log.id);
		let lastLog = runningLogs[0];

		// If no running log is found, throw a NotAcceptableException
		if (!lastLog) {
			this.logger.warn(`No running log found. Can't stop timer because it was already stopped.`);
			throw new NotAcceptableException(`No running log found. Can't stop timer because it was already stopped.`);
		}

		// A stop meant for another run is refused before anything is written, and the running log goes on
		this.assertStopIsForRunningLog(request, lastLog, receivedAt);

		// Calculate stoppedAt date or use current date if not provided
		const stoppedAt = await this.calculateStoppedAt(request, lastLog, receivedAt);
		this.debug(() => `last stopped at: ${stoppedAt}`);

		// Log the case where stoppedAt is less than startedAt
		if (stoppedAt < lastLog.startedAt) {
			this.logger.warn(
				`stoppedAt (${stoppedAt}) is less than startedAt (${lastLog.startedAt}), skipping stoppedAt update.`
			);
		}

		// Construct the update payload, conditionally excluding stoppedAt if it shouldn't be updated
		const partialTimeLog: Partial<ITimeLog> = {
			isRunning: false,
			...(stoppedAt >= lastLog.startedAt && { stoppedAt }) // Only include stoppedAt if it's valid
		};

		this.debug(() => `partial time log: ${JSON.stringify(partialTimeLog)}`);

		// The logs this run overlaps as the stop begins, up to the end written below. The overlap cleanup after the stop
		// cuts those only: a log another client writes meanwhile keeps its time, whether it still runs or not. A break
		// never cuts other entries (see break-rules), so its stop reads none and the cleanup clears nothing
		const endToWrite = partialTimeLog.stoppedAt ?? lastLog.stoppedAt;
		const stopsWork = !isBreak(lastLog);
		let overlappingAtStop: ID[] = [];
		if (stopsWork) {
			overlappingAtStop = await this.findOverlappingLogIds(
				lastLog,
				endToWrite,
				runningLogIds,
				tenantId,
				organizationId
			);
		}

		// A run still going beside this one started before it, so it ends no later than this one's start (below)
		const stoppedRunStartedAt = lastLog.startedAt;

		// A stop whose reads took so long that the next start or stop went on leaves the run to that one
		turn.assertHeld();

		// Execute the command to update the time log entry
		lastLog = await this._commandBus.execute(
			new TimeLogUpdateCommand(partialTimeLog, lastLog.id, request.manualTimeSlot, false, undefined, true)
		);

		// Stop the runs left going beside this one, and only those. They cut the logs they overlap after this run has
		// cut its own (below): see `cutReplacedRunOverlaps`
		const cutsOfRunsLeftGoing: ReplacedRunOverlaps[] = [];
		await this.stopPreviousRunningTimers(
			employeeId,
			organizationId,
			tenantId,
			stoppedRunStartedAt,
			runningLogIds,
			turn,
			cutsOfRunsLeftGoing
		);

		// Handle conflicting time logs: the ones this run overlapped as the stop began (none for a break)
		turn.assertHeld();
		const forceDelete = false;
		await this.handleConflictingTimeLogs(lastLog, tenantId, organizationId, forceDelete, overlappingAtStop);
		await this.cutReplacedRunOverlaps(cutsOfRunsLeftGoing, tenantId, organizationId, turn);

		// The employee no longer tracks time, unless a run is still going: one another client started meanwhile
		await this.markNotTrackingAfterStop(employeeId, organizationId, tenantId);

		// Return the last log
		return lastLog;
	}

	/**
	 * Refuses a stop that is not for the running log, and nothing is written. Such a stop comes from a view still
	 * showing an earlier run, which a start on another device or tab has replaced since, and it used to end the newer
	 * run instead:
	 * - one naming another time log than the running one (`timeLogId`) is refused with 409;
	 * - one asking to stop the running log before it started, as a stop carrying the earlier run's dates does, is
	 *   refused with 406, as a stop with nothing running is, so a client takes it as "already stopped". It used to
	 *   close the newer run at zero duration;
	 * - one naming no time that arrived before the running log started is refused with 406 too: a start that got the
	 *   employee's turn first (`inEmployeeTurn`) stopped the run this stop was for and began a newer one, which the
	 *   stop, ending at the time it arrived, would otherwise close (CodeRabbit on #11931).
	 *
	 * Only the time the client asks for, or the time the stop arrived, is checked: the end a desktop stop gets from its
	 * time slots (`calculateStoppedAt`) may fall before the start, and that stop still closes the log, as before.
	 *
	 * @param request - The stop, as the client sent it.
	 * @param runningLog - The employee's running log, the one the stop would end.
	 * @param receivedAt - When the stop arrived, before it waited for its turn; the stop's end when it names none.
	 * @throws ConflictException when the stop names another time log than the running one.
	 * @throws NotAcceptableException when the stop's end (the requested `stoppedAt`, else the time it arrived) is
	 *   before the running log's `startedAt`.
	 */
	private assertStopIsForRunningLog(request: ITimerToggleInput, runningLog: ITimeLog, receivedAt?: Date): void {
		// Time log ids are UUIDs, whose letters compare in either case
		const namesAnotherLog =
			isTimeLogNamed(request) && String(request.timeLogId).toLowerCase() !== String(runningLog.id).toLowerCase();
		if (namesAnotherLog) {
			this.logger.warn(`Stop refused: it names another time log than the running one, ${runningLog.id}.`);
			throw new ConflictException(
				'This stop names a time log that is not the running one. Nothing was stopped: the running timer goes on.'
			);
		}

		// The stop's end: the time it asks for, else the time it arrived (`calculateStoppedAt`)
		const asksForStopTime = isNotEmpty(request.stoppedAt);
		const stopTime = asksForStopTime ? request.stoppedAt : receivedAt;
		if (!isNotEmpty(stopTime)) {
			return;
		}

		const requestedStoppedAt = moment.utc(stopTime);
		const runningSince = moment.utc(runningLog.startedAt);
		const stopsBeforeStart = requestedStoppedAt.isBefore(runningSince);
		if (stopsBeforeStart) {
			const what = asksForStopTime ? 'Stop at' : 'Stop (naming no time) received at';
			this.logger.warn(
				`${what} ${requestedStoppedAt.toISOString()} refused: the running log ${runningLog.id} started after it, at ${runningSince.toISOString()}.`
			);
			throw new NotAcceptableException(
				'No running log found for this stop: the running timer started after the requested stop time.'
			);
		}
	}

	/**
	 * Moves the start of the caller's running timer, earlier or later, while it keeps running: the entry stays one
	 * entry. Marie clicked Start at 9:25 and began at 9:00; she sets 9:00 and her timer reads 25 more minutes.
	 *
	 * The move follows the rules of time changed by hand (`startMoveRefusal`): not later than now, the role's permission
	 * and the organization's switch to change tracked time for any move, and to add time by hand for an earlier one,
	 * and the organization's reason rule. A run of the desktop app or the agent is refused, since they upload its slots
	 * themselves. An earlier start may not overlap another entry of the caller, and the minutes it adds get their
	 * ten-minute slots, without activity. A later start goes through the time log update, which releases the slots
	 * before it, with their screenshots and activity. The log is marked edited, with the reason given. The move takes
	 * the employee's turn, as a start or a stop does (`inEmployeeTurn`).
	 *
	 * @param request - The new start, and the reason.
	 * @returns The running log, the row the timer status answers as its `lastLog`.
	 */
	async moveRunningTimerStart(request: ITimerStartMoveInput): Promise<ITimeLog> {
		const tenantId = RequestContext.currentTenantId();

		const employee = await this.findEmployee({ organization: true });
		if (!employee.isTrackingEnabled) {
			throw new ForbiddenException(`The time tracking functionality has been disabled for you.`);
		}

		// With no start, stop or other move of the employee's timer in between, in this process (inEmployeeTurn)
		return await this.inEmployeeTurn(employee.id, (turn) =>
			this.moveStartInTurn(request, employee, tenantId, turn)
		);
	}

	/**
	 * Moves the start of the employee's running timer, as `moveRunningTimerStart` says, holding their turn: it reads
	 * the run once the start or stop before it has settled, and writes no time log once the turn has passed to the
	 * next one.
	 *
	 * @param request - The new start, and the reason.
	 * @param employee - The caller's employee, with their organization.
	 * @param tenantId - The caller's tenant.
	 * @param turn - The employee's turn this move holds.
	 * @returns The running log.
	 * @throws RequestTimeoutException when the move took so long that the next start or stop went on.
	 */
	private async moveStartInTurn(
		request: ITimerStartMoveInput,
		employee: IEmployee,
		tenantId: ID,
		turn: EmployeeTurn
	): Promise<ITimeLog> {
		const runningLog = await this.getLastRunningLog();
		const now = moment.utc().toDate();
		const requestedStart = moment.utc(request.startedAt).toDate();
		const refusal = startMoveRefusal({
			runningLog,
			requestedStart,
			now,
			reason: request.reason,
			organization: employee.organization,
			bypassesTimePolicy: this.bypassesTimePolicy(),
			roleMayModifyTime: RequestContext.hasPermission(PermissionsEnum.ALLOW_MODIFY_TIME),
			roleMayAddTime: RequestContext.hasPermission(PermissionsEnum.ALLOW_MANUAL_TIME)
		});
		if (refusal) {
			throw startMoveException(refusal);
		}

		const runningSince = moment.utc(runningLog.startedAt);
		const keepsItsStart = runningSince.isSame(requestedStart);
		if (keepsItsStart) {
			// A retry of a move whose slot work or recalculation failed finds the start already moved: it completes them
			const run = await this.typeOrmTimeLogRepository.findOneBy({ id: runningLog.id, tenantId });
			if (run) {
				await this.coverRunFromItsStart(run, now);
				// A later start that crossed a week leaves the timesheet of the run's first week counting the slots it
				// released, and once that start is written, no move names that timesheet any more
				const firstWeek: ITimesheet = await this._commandBus.execute(
					new TimesheetFirstOrCreateCommand(run.createdAt, run.employeeId, run.organizationId)
				);
				await this.recalculateRun(run, firstWeek?.id);
			}
			return runningLog;
		}

		const addsMinutes = movesStartEarlier(runningLog.startedAt, requestedStart);
		if (addsMinutes) {
			await this.assertNoEntryBetween(runningLog, requestedStart, runningSince.toDate(), tenantId);
		}

		// The run as it is before the move, for the time log update below to tell which of its slots the move releases
		const before = await this.typeOrmTimeLogRepository.findOneBy({ id: runningLog.id, tenantId });
		const checkedStartStillStored = Boolean(before) && runningSince.isSame(before.startedAt);
		if (!checkedStartStillStored) {
			throw await this.moveRefusedMeanwhile(runningLog.id, tenantId);
		}

		const reason = (request.reason ?? '').trim();
		const changes: Partial<ITimeLog> = {
			startedAt: requestedStart,
			editedAt: now,
			...(reason ? { reason } : {})
		};
		const write: Partial<ITimeLog> = { ...changes };
		const endAfterMove = await this.endAfterStartMove(before, requestedStart, now);
		if (endAfterMove) {
			write.stoppedAt = endAfterMove;
		}

		// The move is written only while the run still runs from the start it was checked against: a stop that landed
		// since keeps its end, another move's start is checked again, and nothing moves.
		turn.assertHeld();
		const written = await this.typeOrmTimeLogRepository.update(
			{ id: runningLog.id, tenantId, isRunning: true, startedAt: before.startedAt },
			write
		);
		if (!written.affected) {
			throw await this.moveRefusedMeanwhile(runningLog.id, tenantId);
		}

		// The time log update files the run under the timesheet of its new start and releases the slots before a later
		// start, with their screenshots and activity. It reads the run as it was, known to run until now, and makes no slot
		// of its own (`manualTimeSlot`): a run whose stop gives it the slots of its whole range must keep having none.
		const leftTimesheetId = before.timesheetId;
		const knownRun = Object.assign(before, { stoppedAt: now });
		turn.assertHeld();
		const moved: ITimeLog = await this._commandBus.execute(new TimeLogUpdateCommand(changes, knownRun, true));

		// The update recalculated the timesheet the run is now under, not the one a start moved to another week left
		const leavesTimesheet = Boolean(leftTimesheetId) && leftTimesheetId !== moved.timesheetId;
		const slotsChanged = await this.coverRunFromItsStart(moved, now);
		const totalsChanged = slotsChanged || leavesTimesheet;
		if (totalsChanged) {
			await this.recalculateRun(moved, leftTimesheetId);
		}

		return moved;
	}

	/**
	 * Why a checked move found its run changed when it was written: stopped since (400, as with nothing running), or
	 * its start moved by another call (409: the move is checked again from that start).
	 *
	 * @param timeLogId - The run.
	 * @param tenantId - The caller's tenant.
	 */
	private async moveRefusedMeanwhile(timeLogId: ID, tenantId: ID): Promise<HttpException> {
		const run = await this.typeOrmTimeLogRepository.findOneBy({ id: timeLogId, tenantId });
		if (!run?.isRunning) {
			return new BadRequestException({
				message: 'The timer stopped before its start could move. Nothing was changed.',
				code: TIMER_NOT_RUNNING
			});
		}
		return new ConflictException({
			message: 'The start of the timer changed while this move was checked. Nothing was changed: try again.',
			code: TIMER_START_CHANGED
		});
	}

	/**
	 * Recalculates the timesheet a run is under, the one it left when given, and the employee's worked hours.
	 *
	 * @param run - The run, as stored.
	 * @param leftTimesheetId - The timesheet the run left, if any.
	 */
	private async recalculateRun(run: ITimeLog, leftTimesheetId?: ID): Promise<void> {
		const timesheetIds = new Set([run.timesheetId, leftTimesheetId].filter(Boolean));
		for (const timesheetId of timesheetIds) {
			await this._commandBus.execute(new TimesheetRecalculateCommand(timesheetId));
		}
		await this._commandBus.execute(new UpdateEmployeeTotalWorkedHoursCommand(run.employeeId));
	}

	/** A super admin, where the installation lets that role bypass the organization's time policy. */
	private bypassesTimePolicy(): boolean {
		return env.allowSuperAdminRole && RequestContext.hasRoles([RolesEnum.SUPER_ADMIN]);
	}

	/**
	 * Refuses an earlier start that overlaps another entry of the caller, before anything is written. Manual time cuts
	 * the entries it overlaps; a start moved over an earlier entry would cut it without saying so, so it is refused and
	 * the answer names when the overlapped entry ends.
	 *
	 * @param runningLog - The run whose start moves.
	 * @param from - The new start.
	 * @param until - The former start.
	 * @param tenantId - The caller's tenant.
	 * @throws ConflictException with the code TIMER_START_OVERLAP.
	 */
	private async assertNoEntryBetween(runningLog: ITimeLog, from: Date, until: Date, tenantId: ID): Promise<void> {
		const conflicts: ITimeLog[] = await this._commandBus.execute(
			new IGetConflictTimeLogCommand({
				startDate: from,
				endDate: until,
				employeeId: runningLog.employeeId,
				organizationId: runningLog.organizationId,
				tenantId,
				ignoreId: runningLog.id
			})
		);
		const overlapping = conflicts ?? [];
		if (overlapping.length === 0) {
			return;
		}

		const ends = overlapping.map((log) => moment.utc(log.stoppedAt ?? log.startedAt).valueOf());
		const overlapsUntil = new Date(Math.max(...ends)).toISOString();
		throw new ConflictException({
			message: 'The new start overlaps another of your time entries. Choose a start after it ends.',
			code: TIMER_START_OVERLAP,
			overlapsUntil
		});
	}

	/**
	 * The end a run takes as its start moves, or undefined when it keeps its own: the end a start that replaces the run
	 * reads as its last heartbeat (`replacedRunEnd`).
	 *
	 * A run that never had a heartbeat (its end on its start, no slot: a web timer's) keeps its end on its new start,
	 * so a start that replaces it still ends it where that start begins. A run that had heartbeats keeps its last one,
	 * or takes now as one when its new start passes it, so it never ends before it starts and the slot holding the new
	 * start stays with it.
	 *
	 * @param run - The run as stored before the move.
	 * @param requestedStart - The new start.
	 * @param now - The moment of the move.
	 */
	private async endAfterStartMove(run: ITimeLog, requestedStart: Date, now: Date): Promise<Date | undefined> {
		const knownUntil = moment.utc(run.stoppedAt ?? run.startedAt);
		const held = await this.slotsHeldBy(run.id);
		const endsAfterItsStart = knownUntil.isAfter(moment.utc(run.startedAt));
		const holdsSlots = held.length > 0;
		const hasHadHeartbeat = endsAfterItsStart || holdsSlots;
		if (!hasHadHeartbeat) {
			return requestedStart;
		}

		const startsAfterKnownEnd = moment.utc(requestedStart).isAfter(knownUntil);
		if (startsAfterKnownEnd) {
			return now;
		}
		return undefined;
	}

	/**
	 * The time slots a time log holds, as stored.
	 *
	 * @param timeLogId - The time log.
	 */
	private async slotsHeldBy(timeLogId: ID): Promise<ITimeSlot[]> {
		return await this.typeOrmTimeLogRepository.manager
			.createQueryBuilder()
			.relation(TimeLog, 'timeSlots')
			.of(timeLogId)
			.loadMany();
	}

	/**
	 * Gives a run whose client posts its slots (a heartbeat-fed run) the slots of the time from its start to its first
	 * slot, without activity, and gives that first slot the seconds the run covers in it, keeping its activity: an
	 * earlier start's added minutes count in the slots, and so in the timesheet, as in the run's duration. A slot the
	 * run shares with the entry before it keeps that entry's seconds besides the run's (`secondsInWindow`). A later start
	 * inside the window of the run's first slot takes from that slot the seconds before it, which the release of the
	 * time log update leaves, as it drops whole windows only.
	 *
	 * A run holding no slot is left as it is: its stop gives it the slots of its whole range, which a slot made here
	 * would prevent. The writes run in one transaction and are idempotent (a slot is reused, its seconds counted from
	 * the entries holding it): a failure leaves the slots as they were, and a retry of the move finds the same work to
	 * do.
	 *
	 * @param run - The running log, as stored.
	 * @param now - The moment of the move: the run covers its past up to it.
	 * @returns Whether a slot changed, so the caller recalculates the totals.
	 */
	private async coverRunFromItsStart(run: ITimeLog, now: Date): Promise<boolean> {
		const { id: timeLogId } = run;
		const held = await this.slotsHeldBy(timeLogId);
		if (held.length === 0) {
			return false;
		}

		const windowOf = (slot: Pick<ITimeSlot, 'startedAt'>): number =>
			moment.utc(slot.startedAt).startOf('minute').valueOf();
		const firstHeldWindow = Math.min(...held.map(windowOf));
		const coverage: RunWindow[] = generateTimeSlots(moment.utc(run.startedAt).toDate(), now).filter(
			(window) => windowOf(window) <= firstHeldWindow
		);
		const heldByWindow = new Map(held.map((slot) => [windowOf(slot), slot]));

		const missing = coverage.filter((window) => !heldByWindow.has(windowOf(window)));
		// A held slot not yet full may gain seconds; the one holding the start may lose those a later start left out
		const recount = coverage
			.map((window, index) => ({ window, slot: heldByWindow.get(windowOf(window)), holdsTheStart: index === 0 }))
			.filter((entry): entry is { window: RunWindow; slot: ITimeSlot; holdsTheStart: boolean } => {
				const isHeld = entry.slot !== undefined;
				if (!isHeld) {
					return false;
				}
				const heldSeconds = Number(entry.slot.duration ?? 0);
				const mayGain = heldSeconds < windowSecondsOf(entry.window);
				const mayLose = entry.holdsTheStart && heldSeconds > entry.window.duration;
				return mayGain || mayLose;
			});
		const mayChangeSlots = missing.length > 0 || recount.length > 0;
		if (!mayChangeSlots) {
			return false;
		}

		// What the slots made here hold: no activity, and the mark that says so where the organization measures none
		const noActivity: Partial<ITimeSlot> = { keyboard: 0, mouse: 0, overall: 0 };
		if (missing.length > 0) {
			await this._activityMeasurement?.discardUnmeasured([noActivity], run);
		}

		let changesSlots = missing.length > 0;
		await this.typeOrmTimeLogRepository.manager.transaction(async (manager: EntityManager) => {
			for (const { window, slot, holdsTheStart } of recount) {
				const withHolders = await manager.findOne(TimeSlot, {
					where: { id: slot.id } as FindOptionsWhere<TimeSlot>,
					relations: { timeLogs: true }
				});
				if (!withHolders) {
					continue;
				}
				const seconds = this.secondsInWindow(withHolders, run, window);
				const heldSeconds = Number(withHolders.duration ?? 0);
				const gainsSeconds = seconds > heldSeconds;
				const losesSeconds = holdsTheStart && seconds < heldSeconds;
				const changesDuration = gainsSeconds || losesSeconds;
				if (changesDuration) {
					await manager.update(TimeSlot, { id: slot.id }, { duration: seconds });
					changesSlots = true;
				}
			}
			for (const window of missing) {
				const slotId = await this.slotOfWindow(manager, run, window, noActivity);
				await manager.createQueryBuilder().relation(TimeLog, 'timeSlots').of(timeLogId).add(slotId);
			}
		});
		return changesSlots;
	}

	/**
	 * The seconds a slot holds in its ten-minute window once the run covers its part: the run's, and those the
	 * employee's other entries holding the slot cover there (the entry before the run, in the window both share),
	 * never more than the window. Counted from the entries, not from the slot's seconds, so a move counts nothing twice.
	 *
	 * @param slot - The slot, with the entries holding it (`timeLogs`).
	 * @param run - The run.
	 * @param window - The window, with the seconds the run covers in it.
	 */
	private secondsInWindow(slot: ITimeSlot, run: ITimeLog, window: RunWindow): number {
		const windowStart = moment.utc(window.startedAt).startOf('minute');
		const windowEnd = moment.utc(window.stoppedAt);
		const otherEntries = (slot.timeLogs ?? []).filter((log) => log.id !== run.id);
		let seconds = window.duration;
		for (const log of otherEntries) {
			const from = moment.max(windowStart, moment.utc(log.startedAt));
			const until = moment.min(windowEnd, moment.utc(log.stoppedAt ?? log.startedAt));
			seconds += Math.max(0, until.diff(from, 'seconds'));
		}
		return Math.min(seconds, windowSecondsOf(window));
	}

	/**
	 * The employee's slot that starts a ten-minute window, created without activity for the seconds the run covers in
	 * it when there is none. A slot already there (the neighbouring entry's, in the window both share) is reused, and
	 * gains those seconds, which no other entry of the employee covers (`assertNoEntryBetween`), keeping its activity.
	 *
	 * @param manager - The transaction's entity manager.
	 * @param run - The run the window belongs to.
	 * @param window - The window, from its start to its end, with the seconds the run covers in it.
	 * @param noActivity - The activity values of a slot created here.
	 * @returns The slot's id.
	 */
	private async slotOfWindow(
		manager: EntityManager,
		run: ITimeLog,
		window: RunWindow,
		noActivity: Partial<ITimeSlot>
	): Promise<ID> {
		const { employeeId, organizationId, tenantId } = run;
		const windowStart = moment.utc(window.startedAt).startOf('minute');
		const { start: startedAt } = getDateRangeFormat(windowStart, windowStart);
		const where = { tenantId, organizationId, employeeId, startedAt } as FindOptionsWhere<TimeSlot>;
		const existing = await manager.findOne(TimeSlot, { where, relations: { timeLogs: true } });
		if (existing) {
			const seconds = this.secondsInWindow(existing, run, window);
			const gainsSeconds = seconds > Number(existing.duration ?? 0);
			if (gainsSeconds) {
				await manager.update(TimeSlot, { id: existing.id }, { duration: seconds });
			}
			return existing.id;
		}

		const slot = manager.create(TimeSlot, {
			tenantId,
			organizationId,
			employeeId,
			startedAt: startedAt as Date,
			duration: window.duration,
			...noActivity
		});
		const created = await manager.save(slot);
		return created.id;
	}

	/**
	 * Handles any conflicting time logs that overlap with the current time log entry.
	 *
	 * @param lastLog The last running time log entry.
	 * @param tenantId The tenant ID.
	 * @param organizationId The organization ID.
	 * @param forceDelete Flag indicating whether to force delete the conflicts.
	 * @param overlappingAtStop The logs the run overlapped as the stop began (`findOverlappingLogIds`), the only ones
	 * cut. A log not among them was written since, by another client (a run it started, or started and stopped), and
	 * keeps its time slots. Every log found when not given.
	 */
	private async handleConflictingTimeLogs(
		lastLog: ITimeLog,
		tenantId: ID,
		organizationId: ID,
		forceDelete: boolean = false,
		overlappingAtStop?: ID[]
	): Promise<void> {
		// Nothing overlapped the run as the stop began, so no log is the cleanup's to cut
		const hadNoOverlap = overlappingAtStop?.length === 0;
		if (hadNoOverlap) {
			return;
		}
		try {
			// Validate the date range and check if the timer is running
			validateDateRange(lastLog.startedAt, lastLog.stoppedAt);

			const logOrganizationId = organizationId || lastLog.organizationId;

			// Retrieve conflicting time logs
			const conflicts = await this._commandBus.execute(
				new IGetConflictTimeLogCommand({
					ignoreId: lastLog.id,
					startDate: lastLog.startedAt,
					endDate: lastLog.stoppedAt,
					employeeId: lastLog.employeeId,
					organizationId: logOrganizationId,
					tenantId
				})
			);

			this.debug(
				() =>
					`Conflicting Time Logs: ${JSON.stringify({
						conflicts,
						ignoreId: lastLog.id,
						startDate: lastLog.startedAt,
						endDate: lastLog.stoppedAt,
						employeeId: lastLog.employeeId,
						organizationId: logOrganizationId,
						tenantId
					})}`
			);

			// A log another client wrote since the stop began is left alone, still running or not
			const isWrittenSinceStop = (timeLog: ITimeLog) =>
				overlappingAtStop !== undefined && !overlappingAtStop.includes(timeLog.id);
			const logsToCut: ITimeLog[] = (conflicts ?? []).filter((timeLog: ITimeLog) => !isWrittenSinceStop(timeLog));

			// Resolve conflicts: each conflicting time log loses the stopped log's time and keeps the rest
			if (logsToCut.length) {
				const times: IDateRange = {
					start: new Date(lastLog.startedAt),
					end: new Date(lastLog.stoppedAt)
				};
				// Only the slots of the logs cut here are counted again: those of a run written meanwhile stay as written
				const sharedTimeSlotsIds = timeSlotIdsReachedBy(times, logsToCut);

				try {
					for (const timeLog of logsToCut) {
						await this._commandBus.execute(
							new DeleteTimeSpanCommand(times, timeLog, undefined, forceDelete)
						);
					}
				} finally {
					// Saving the stopped log summed its time with theirs in the slots they share, overlap included. Counted
					// again after a failing cut too, for the logs cut before it (the recount logs its own failure)
					await this._commandBus.execute(
						new TimeSlotDurationRecalculateCommand({
							organizationId: logOrganizationId,
							employeeId: lastLog.employeeId,
							tenantId,
							timeSlotsIds: sharedTimeSlotsIds
						})
					);
				}
			}
		} catch (error) {
			this.logger.warn(`Error while handling conflicts in time logs: ${error?.message}`);
		}
	}

	/**
	 * The ids of the employee's other logs the run overlaps up to `stoppedAt`, read as the overlap cleanup reads them
	 * after the stop (`IGetConflictTimeLogCommand`, same range and scope). Read before the stop's update, they are the
	 * logs that cleanup may cut. When they cannot be read, none: the cleanup is skipped rather than cut a log it cannot
	 * tell from one written meanwhile.
	 *
	 * This read comes after the stop's read of the runs going (`runningAtStop`). A log running here that was not going
	 * then was started in between, by another client: it is left out, as the runs started later are. A run a new one
	 * replaces is read the same way before its stop (`endReplacedRun`).
	 *
	 * @param run The running log the stop ends, as read when the stop began.
	 * @param stoppedAt Where the stop ends it.
	 * @param runningAtStop The runs going at the stop's first read.
	 * @param tenantId The employee's tenant.
	 * @param organizationId The employee's organization.
	 * @returns The ids of the logs it overlaps.
	 */
	private async findOverlappingLogIds(
		run: ITimeLog,
		stoppedAt: Date,
		runningAtStop: ID[],
		tenantId: ID,
		organizationId: ID
	): Promise<ID[]> {
		try {
			validateDateRange(run.startedAt, stoppedAt);
			const overlapping: ITimeLog[] = await this._commandBus.execute(
				new IGetConflictTimeLogCommand({
					ignoreId: run.id,
					startDate: run.startedAt,
					endDate: stoppedAt,
					employeeId: run.employeeId,
					organizationId: organizationId || run.organizationId,
					tenantId
				})
			);
			const isFinishedOrRunningAtStop = (log: ITimeLog) => !log.isRunning || runningAtStop.includes(log.id);
			return (overlapping ?? []).filter(isFinishedOrRunningAtStop).map((log) => log.id);
		} catch (error) {
			this.logger.warn(
				`The overlap cleanup of time log ${run.id} is skipped, the logs it overlaps could not be read: ${error?.message}`
			);
			return [];
		}
	}

	/**
	 * Calculates the stoppedAt time for the current time log based on the request and the last running time log.
	 * It adjusts the stoppedAt time based on various conditions, such as the time log source (e.g., DESKTOP) and time slots.
	 *
	 * - If the source is DESKTOP, the last log is a tracker's (`isTrackerSource`) and the last time slot was created
	 *   more than 10 minutes ago, the stoppedAt time is adjusted based on the last time slot's duration.
	 * - If no time slots exist and the last log's startedAt time exceeds 10 minutes from the current time,
	 *   the stoppedAt time is adjusted by 10 seconds from the startedAt time.
	 *
	 * The desktop also stops, with its own source, the runs it shows from other clients. Those send no time slots of
	 * a tracker to go by, so such a run ends at the time the stop asks for, as with any other client's stop.
	 *
	 * @param {ITimerToggleInput} request - The input data for stopping the timer, including stoppedAt and source.
	 * @param {ITimeLog} lastLog - The last running time log, which may include time slots for more detailed tracking.
	 * @returns {Promise<Date>} - A promise that resolves to the calculated stoppedAt date, adjusted as necessary.
	 */
	async calculateStoppedAt(request: ITimerToggleInput, lastLog: ITimeLog, receivedAt?: Date): Promise<Date> {
		// Retrieve stoppedAt date or default to when the stop was received (not when its turn came: a stop queued behind
		// another start or stop of the employee must not count the wait as worked time), else the current date
		let stoppedAt = moment.utc(request.stoppedAt ?? receivedAt ?? moment.utc()).toDate();

		// Handle the DESKTOP source case, for a tracker's run only: not a run the desktop shows from another client. A
		// break holds no slots: it ends when it is stopped, whoever stops it
		const isDesktopStopOfTrackerRun =
			request.source === TimeLogSourceEnum.DESKTOP && isTrackerSource(lastLog.source) && !isBreak(lastLog);
		if (isDesktopStopOfTrackerRun) {
			// Retrieve the most recent time slot from the last log
			const lastTimeSlot: ITimeSlot | undefined = lastLog.timeSlots?.sort((a: ITimeSlot, b: ITimeSlot) =>
				moment(b.startedAt).diff(a.startedAt)
			)[0];
			// Example:
			// If lastLog.timeSlots = [{ startedAt: "2024-09-24 19:50:00", duration: 600 }, { startedAt: "2024-09-24 19:40:00", duration: 600 }]
			// The sorted result will be [{ startedAt: "2024-09-24 19:50:00", duration: 600 }, { startedAt: "2024-09-24 19:40:00", duration: 600 }]
			// Hence, lastTimeSlot will be the one with startedAt = "2024-09-24 19:50:00".

			// Check if the last time slot was created more than 10 minutes ago
			if (lastTimeSlot) {
				// Retrieve the last time slot's startedAt date
				const lastTimeSlotStartedAt = moment.utc(lastTimeSlot.startedAt);

				// Retrieve the request stopped moment
				const requestStoppedAt = moment.utc(stoppedAt);

				// Retrieve the last time slot's duration
				const duration = lastTimeSlot.duration;

				// Example:
				// If lastTimeSlotStartedAt = "2024-09-24 19:50:00" and duration = 600 (10 minutes)
				// and the current time is "2024-09-24 20:10:00", the difference is 20 minutes, which is more than 10 minutes.

				// Check if the last time slot was created more than 10 minutes ago
				if (requestStoppedAt.diff(lastTimeSlotStartedAt, 'minutes') > 10) {
					// Calculate the potential stoppedAt time using the total duration
					stoppedAt = lastTimeSlotStartedAt.add(duration, 'seconds').toDate();
					// Example: stoppedAt = "2024-09-24 20:00:00"
				}
			} else {
				// Retrieve the last log's startedAt date
				const lastLogStartedAt = moment.utc(lastLog.startedAt);

				// Example:
				// If lastLog.startedAt = "2024-09-24 19:30:00" and there are no time slots,
				// and the current time is "2024-09-24 20:00:00", the difference is 30 minutes.

				// If no time slots exist and the difference is more than 10 minutes, adjust the stoppedAt
				if (moment.utc().diff(lastLogStartedAt, 'minutes') > 10) {
					stoppedAt = moment.utc(lastLog.startedAt).add(10, 'seconds').toDate();
					// Example: stoppedAt will be "2024-09-24 19:30:10"
				}
			}
		}

		this.debug(() => `Last calculated stoppedAt: ${stoppedAt}`);
		// Example log output: "Last calculated stoppedAt: 2024-09-24 20:00:00"
		return stoppedAt;
	}

	/**
	 * Calculates the stoppedAt time based on the last log and request parameters.
	 * It handles the case for DESKTOP source, considering time slots' durations.
	 *
	 * @param request - The input request containing timer toggle information
	 * @param lastLog - The last running time log for the employee
	 * @returns The calculated stoppedAt date
	 */
	async calculateStoppedAt2(request: ITimerToggleInput, lastLog: ITimeLog): Promise<Date> {
		// Retrieve stoppedAt date or default to the current date if not provided
		let stoppedAt = moment.utc(request.stoppedAt ?? moment.utc()).toDate();
		this.debug(() => `last stop request was at ${stoppedAt}`);

		// Handle the DESKTOP source case
		if (request.source === TimeLogSourceEnum.DESKTOP) {
			// Retrieve the most recent time slot from the last log
			const lastTimeSlot: ITimeSlot | undefined = lastLog.timeSlots?.sort((a: ITimeSlot, b: ITimeSlot) =>
				moment(b.startedAt).diff(a.startedAt)
			)[0];

			// Example:
			// If lastLog.timeSlots = [{ startedAt: "2024-09-24 19:50:00", duration: 600 }, { startedAt: "2024-09-24 19:40:00", duration: 600 }]
			// The sorted result will be [{ startedAt: "2024-09-24 19:50:00", duration: 600 }, { startedAt: "2024-09-24 19:40:00", duration: 600 }]
			// Hence, lastTimeSlot will be the one with startedAt = "2024-09-24 19:50:00".

			// Check if the last time slot was created more than 10 minutes ago
			if (lastTimeSlot) {
				const duration = lastTimeSlot.duration; // Retrieve the last time slot's duration
				const startedAt = moment.utc(lastTimeSlot.startedAt); // Retrieve the last time slot's startedAt date

				// Example:
				// If lastTimeSlotStartedAt = "2024-09-24 19:50:00" and duration = 600 (10 minutes)
				// and the current time is "2024-09-24 20:10:00", the difference is 20 minutes, which is more than 10 minutes.

				const difference = moment.utc(stoppedAt).diff(startedAt, 'minutes');
				this.debug(() => `Last time slot (${duration}) created ${difference} mins ago at ${startedAt}`);

				// Check if the last time slot was created more than 10 minutes ago
				if (difference > 10) {
					stoppedAt = startedAt.add(duration, 'seconds').toDate(); // Calculate the potential stoppedAt time using the total duration
					// Example: stoppedAt = "2024-09-24 20:00:00"
				}
			} else {
				// Retrieve the last log's startedAt date
				const startedAt = moment.utc(lastLog.startedAt);
				// Example:
				// If lastLog.startedAt = "2024-09-24 19:30:00" and there are no time slots,
				// and the current time is "2024-09-24 20:00:00", the difference is 30 minutes.

				const difference = moment.utc(stoppedAt).diff(startedAt, 'minutes');
				this.debug(() => `last log was created more than ${difference} minutes ago at ${startedAt}`);

				// If no time slots exist and the difference is more than 10 minutes, adjust the stoppedAt
				if (difference > 10) {
					stoppedAt = startedAt.add(10, 'seconds').toDate();
					// Example: stoppedAt will be "2024-09-24 19:30:10"
				}
			}
		}

		this.debug(() => `Final last calculated stoppedAt: ${stoppedAt}`);
		// Example log output: "Last calculated stoppedAt: 2024-09-24 20:00:00"
		return stoppedAt;
	}

	/**
	 * Discards the caller's running timer: the run is removed with its time slots, screenshots and activity, through
	 * the time log delete, as if it never started. The time was never kept, so the role permission to delete time is
	 * not asked. The organization may turn discarding off (`allowDiscardTimer`, or `allowDeleteTime`) or allow it only
	 * for recent runs (`discardTimerWithinMinutes`). Only the caller's running log is removed, never a stopped entry.
	 *
	 * @param request The discard, with the running time log it is for when the client names one.
	 * @throws ForbiddenException with the code TIMER_DISCARD_DISABLED or TIMER_DISCARD_TOO_LATE.
	 * @throws BadRequestException when no timer runs.
	 * @throws ConflictException when the discard names another time log than the running one, or with the code
	 * TIMER_DISCARD_TRACKER_RUN when the run is a tracker's: nothing is removed.
	 */
	async discardTimer(request: ITimerDiscardInput): Promise<void> {
		const employee = await this.findEmployee({ organization: true });

		const disabledRefusal = discardDisabledRefusal(employee.organization);
		if (disabledRefusal) {
			throw new ForbiddenException(disabledRefusal);
		}

		const tenantId = RequestContext.currentTenantId() ?? request.tenantId;
		const { id: employeeId, organizationId } = employee;

		// In this process, no start or stop of the employee comes between the read of the run, its removal and the
		// tracking status written after it, as for a start or a stop (inEmployeeTurn)
		await this.inEmployeeTurn(employeeId, async (turn) => {
			const includeTimeSlots = true;
			const runningLog = await this.getLastRunningLog(includeTimeSlots);
			if (!runningLog) {
				throw new BadRequestException('No timer is running: there is nothing to discard.');
			}

			this.assertDiscardIsForRunningLog(request, runningLog);
			this.assertDiscardIsNotTrackerRun(runningLog);

			const tooLateRefusal = discardTooLateRefusal(
				employee.organization,
				runningLog.startedAt,
				moment.utc().toDate()
			);
			if (tooLateRefusal) {
				throw new ForbiddenException(tooLateRefusal);
			}

			// A discard whose reads took so long that the next start or stop went on leaves the run to that one
			turn.assertHeld();

			// A stop from another process may have landed since the read: it kept the entry, which is never removed
			const isClaimed = await this.claimRunningLog(runningLog.id, tenantId);
			if (!isClaimed) {
				throw new BadRequestException('No timer is running: there is nothing to discard.');
			}

			const forceDelete = true;
			try {
				await this._commandBus.execute(new TimeLogDeleteCommand(runningLog as TimeLog, forceDelete));
			} catch (error) {
				await this.releaseRunningLog(runningLog.id, employeeId, organizationId, tenantId);
				throw error;
			}

			// A run another device started meanwhile is left running, and keeps the employee tracking
			await this.markNotTrackingWhenNothingRuns(employeeId, organizationId, tenantId, turn);
		});
	}

	/**
	 * Takes the run for a discard: marks it as no longer running, in one statement that only changes it while it still
	 * runs. A stop that landed first leaves nothing to take.
	 *
	 * @param timeLogId The run.
	 * @param tenantId The caller's tenant: the statement changes a row of that tenant only.
	 * @returns Whether the run still ran and is now the discard's to remove.
	 */
	private async claimRunningLog(timeLogId: ID, tenantId: ID): Promise<boolean> {
		const stillRunning = { id: timeLogId, tenantId, isRunning: true };
		const taken = { isRunning: false };
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const changedRows = await this.mikroOrmTimeLogRepository.nativeUpdate(stillRunning, taken);
				return changedRows > 0;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const { affected } = await this.typeOrmTimeLogRepository.update(stillRunning, taken);
				// Every driver of the platform reports the count; one that would not is read as a change
				const isCountUnknown = typeof affected !== 'number';
				return isCountUnknown || affected > 0;
			}
		}
	}

	/**
	 * Gives a run taken for a discard its running state back, when removing it failed. Not when another run of the
	 * employee started meanwhile: the failed run then stays stopped, so that two timers never run.
	 */
	private async releaseRunningLog(timeLogId: ID, employeeId: ID, organizationId: ID, tenantId: ID): Promise<void> {
		const taken = { id: timeLogId, tenantId, isRunning: false };
		const running = { isRunning: true };
		try {
			const otherRuns = await this.findTimeLogsWhere({ employeeId, organizationId, tenantId, isRunning: true });
			const hasAnotherRun = otherRuns.length > 0;
			if (hasAnotherRun) {
				this.logger.warn(`Time log ${timeLogId} stays stopped: another run of the employee started meanwhile.`);
				return;
			}

			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					await this.mikroOrmTimeLogRepository.nativeUpdate(taken, running);
					return;
				case MultiORMEnum.TypeORM:
				default:
					await this.typeOrmTimeLogRepository.update(taken, running);
			}
		} catch (error) {
			this.logger.warn(`Failed to give the running state back to time log ${timeLogId}: ${error?.message}`);
		}
	}

	/**
	 * Refuses the discard of a tracker's run (the desktop timer): an installed tracker links the time slots
	 * it uploads next to the newest log of its source, not to the run it tracked, so after the removal they would land
	 * on the employee's previous entry of another day, task or project.
	 *
	 * @throws ConflictException with the code TIMER_DISCARD_TRACKER_RUN.
	 */
	private assertDiscardIsNotTrackerRun(runningLog: ITimeLog): void {
		if (!isTrackerSource(runningLog.source)) {
			return;
		}
		throw new ConflictException({
			code: TIMER_DISCARD_TRACKER_RUN,
			message: 'A timer started from a tracker app cannot be discarded. Stop it from that app to end the run.'
		});
	}

	/**
	 * Refuses a discard naming another time log than the running one, as a stop naming one is: it comes from a view
	 * still showing an earlier run, and would otherwise remove the newer run a start on another device or tab began.
	 *
	 * @throws ConflictException when the discard names another time log than the running one.
	 */
	private assertDiscardIsForRunningLog(request: ITimerDiscardInput, runningLog: ITimeLog): void {
		if (!isTimeLogNamed(request)) {
			return;
		}
		// Time log ids are UUIDs, whose letters compare in either case
		const namesRunningLog = String(request.timeLogId).toLowerCase() === String(runningLog.id).toLowerCase();
		if (namesRunningLog) {
			return;
		}
		this.logger.warn(`Discard refused: it names another time log than the running one, ${runningLog.id}.`);
		throw new ConflictException(
			'This discard names a time log that is not the running one. Nothing was discarded: the running timer goes on.'
		);
	}

	/**
	 * Toggle time tracking start/stop
	 *
	 * @param request The timer toggle request input
	 * @returns The started or stopped TimeLog
	 */
	async toggleTimeLog(request: ITimerToggleInput): Promise<TimeLog> {
		// Retrieve the last running time log
		const lastLog = await this.getLastRunningLog();

		// A toggle naming a time log is a stop of that log: it never starts a timer in its place, and with nothing
		// running it is refused as that stop is
		const namesTimeLog = isTimeLogNamed(request);

		// Start a new timer if no running log exists, otherwise stop the current timer
		if (!lastLog && !namesTimeLog) {
			return this.startTimer(request);
		} else {
			return this.stopTimer(request);
		}
	}

	/** The start or stop queued last in this process, by employee: the next one waits for it (`inEmployeeTurn`). */
	private static readonly employeeTurns = new Map<ID, QueuedTurn>();

	/**
	 * Runs `work`, a start or a stop of the employee's timer, once the start or stop of theirs before it in this
	 * process has settled, and once it holds the employee's turn every API process shares (`employee_timer_turn`).
	 * Interleaved, a start read the run a stop was closing as still going and closed it a second time, and two starts
	 * at once both found nothing going and both created a run; a stop reaching one API process while a start reached
	 * another closed the new run at once (ever-co/ever-gauzy#11826).
	 *
	 * The shared turn is a lease of `EMPLOYEE_TURN_FAILSAFE_MS`: a start or stop waits for it, holding no database
	 * connection meanwhile, and gives it back once it has settled. A process that stops or hangs holds it until it
	 * ends, then the next one takes it over. When the turns cannot be read or written, the start or stop goes on in
	 * this process's order alone, as before the shared turn; when the turn stays taken for as long as a start or stop
	 * waits, it is refused with a 408 and runs nothing (`takeTimerTurn`).
	 *
	 * A start or a stop keeps the turn `EMPLOYEE_TURN_FAILSAFE_MS` at most from when it holds the shared turn (its wait
	 * for that turn is bounded by the same time on its own): one that never settles
	 * (a database that never answers) does not hold the employee's timer in this process for good. The next one may then
	 * go on, and once it does, the one that hung writes no time log any more (`EmployeeTurn`, checked before each of its
	 * writes): it creates no second run and ends none of the next one's. A run it was already creating is closed again
	 * (`closeRunCreatedLate`), and its cleanup ends only the runs it read (`stopPreviousRunningTimers`). Another write
	 * it had already sent can still land. The same holds for a start or stop that outlives its shared turn: it writes
	 * nothing more once another process may have taken the turn over.
	 *
	 * @param employeeId - The employee whose timer starts or stops.
	 * @param work - The start or the stop, given the turn it holds.
	 * @returns What `work` returns.
	 */
	private async inEmployeeTurn<T>(employeeId: ID, work: (turn: EmployeeTurn) => Promise<T>): Promise<T> {
		const previous = TimerService.employeeTurns.get(employeeId);
		let isHeldHere = true;
		let isSettled = false;
		// The turn every API process shares, once taken
		let sharedTurn: HeldTimerTurn | undefined;
		const isHeld = () => isHeldHere && (sharedTurn?.isHeld() ?? true);
		const turn: EmployeeTurn = {
			isHeld,
			assertHeld: () => {
				if (!isHeld()) {
					throw new RequestTimeoutException(
						'Your timer took too long to answer, and a later start or stop went ahead. Check your timer.'
					);
				}
			}
		};
		// Once the one before has settled, or has run for the failsafe time: still running, it then loses the turn
		const begin = (previous?.end ?? Promise.resolve()).then(() => previous?.passOn());
		// The turn every API process shares; refused (408) when it stayed taken for as long as a start or stop waits
		const sharedTaken = begin.then(async () => {
			sharedTurn = await this.takeSharedTurn(employeeId);
		});
		const run = sharedTaken.then(async () => {
			try {
				// One whose turn here passed to the next one while it waited for the shared turn does nothing
				turn.assertHeld();
				return await work(turn);
			} finally {
				await sharedTurn.giveBack();
			}
		});
		const markSettled = () => {
			isSettled = true;
		};
		run.then(markSettled, markSettled);
		const queued: QueuedTurn = {
			// The clock starts with this one, so those after it still go one at a time. The failsafe time counts from
			// when it holds the shared turn: a wait for a turn another API process holds does not shorten its own run.
			// The wait itself is bounded on its own (the same failsafe time, should a statement never answer).
			end: begin
				.then(() => TimerService.settledOrFailsafe(sharedTaken))
				.then(() => TimerService.settledOrFailsafe(run)),
			passOn: () => {
				if (isSettled || !isHeldHere) {
					return;
				}
				isHeldHere = false;
				this.logger.warn(
					`A start or stop of employee ${employeeId} has run for over ${EMPLOYEE_TURN_FAILSAFE_MS} ms and the next one goes on: this one writes no time log any more.`
				);
			}
		};
		TimerService.employeeTurns.set(employeeId, queued);
		try {
			return await run;
		} finally {
			if (TimerService.employeeTurns.get(employeeId) === queued) {
				TimerService.employeeTurns.delete(employeeId);
			}
		}
	}

	/**
	 * Takes the employee's turn every API process shares, waiting while another start or stop holds it
	 * (`takeTimerTurn`).
	 *
	 * @param employeeId - The employee whose timer starts or stops.
	 * @returns The turn, to give back once the start or stop has settled.
	 */
	private async takeSharedTurn(employeeId: ID): Promise<HeldTimerTurn> {
		return await takeTimerTurn(this.timerTurnStore(), employeeId, EMPLOYEE_TIMER_TURN_OPTIONS);
	}

	/**
	 * The store of the employees' timer turns, on the connection TypeORM opens whichever ORM the API runs with (the
	 * migrations and the team and project reads of a start use it too).
	 */
	protected timerTurnStore(): TimerTurnStore {
		return new SqlTimerTurnStore(this.typeOrmTimeLogRepository?.manager);
	}

	/**
	 * Settles when `run` does, or once `EMPLOYEE_TURN_FAILSAFE_MS` have passed, whichever comes first, and never
	 * rejects.
	 *
	 * @param run - The start or the stop, which has just begun.
	 */
	private static settledOrFailsafe(run: Promise<unknown>): Promise<void> {
		let failsafe: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<void>((resolve) => {
			failsafe = setTimeout(resolve, EMPLOYEE_TURN_FAILSAFE_MS);
			// The wait alone never keeps the process alive
			failsafe.unref?.();
		});
		const settled = run.then(
			() => undefined,
			() => undefined
		);
		return Promise.race([settled, timedOut]).finally(() => clearTimeout(failsafe));
	}

	/**
	 * Closes a run its start created after the next start or stop of the employee went on (`inEmployeeTurn`). That one
	 * may have read the runs going before this run was written, and then neither ended it nor counted it: left running,
	 * it would be a second timer beside the next one's. It ends where it started, as a start that did not happen,
	 * unless the next one already ended it. If that fails, the employee's next start or stop ends it.
	 *
	 * @param timeLog - The run the start created.
	 * @param tenantId - The employee's tenant.
	 */
	private async closeRunCreatedLate(timeLog: ITimeLog, tenantId: ID): Promise<void> {
		const isEndedAlready = Boolean(await this.storedStoppedLog(timeLog.id, tenantId));
		if (isEndedAlready) {
			return;
		}
		const startedAt = moment.utc(timeLog.startedAt).toDate();
		try {
			await this._commandBus.execute(
				new TimeLogUpdateCommand(
					{ isRunning: false, startedAt, stoppedAt: startedAt },
					timeLog.id,
					undefined,
					false,
					undefined,
					true
				)
			);
		} catch (error) {
			this.logger.warn(
				`Failed to close the time log ${timeLog.id}, created after the next start or stop went on; the employee's next start or stop ends it: ${error?.message}`
			);
		}
	}

	/**
	 * Stops all previous running timers for the specified employee: the runs still going when another run replaces
	 * them (a timer that starts, or the run a stop just ended).
	 *
	 * A run from a client that is not a tracker ends through the update an explicit stop makes, so it gets its time
	 * slots and counts in the worked time, where `replacedRunEnd` says: at its last heartbeat (an Ever Teams or mobile
	 * run's start counting as its first), or, for a client that sends none, where the run after it started. A
	 * tracker's run (`isTrackerSource`: the desktop timer and the agent) keeps the end its time slots give it
	 * (`ScheduleTimeLogEntriesCommand`), as does a run stored without a `stoppedAt`, which has no heartbeat to go by;
	 * that command also stops a run whose stop here failed, as before.
	 *
	 * After a stop, only the runs that were going when the stop began are stopped (`onlyAmong`): a run another client
	 * started while the stop ran is its replacement, not a run left going, and keeps going. The command is given the
	 * runs read here, after a start too, so a run written after that read is never its to end.
	 *
	 * A run stopped here then cuts the other logs of the employee it overlaps, as an explicit stop's cleanup does
	 * (`handleConflictingTimeLogs`): only those read before its stop was written (`endReplacedRun`), so a log another
	 * client writes meanwhile keeps its time. Ended at the next start rather than ten seconds after its own, a web timer
	 * run would otherwise count twice the time of a manual entry made beforehand for a moment it then covered.
	 *
	 * @param employeeId - The ID of the employee whose timers need to be stopped
	 * @param organizationId - The ID of the organization to which the employee belongs
	 * @param tenantId - The ID of the tenant context
	 * @param replacedAt - When the run replacing them started; now by default
	 * @param onlyAmong - When given, only the runs among these ids are stopped; all of them by default
	 * @param turn - The employee's turn of the start or stop calling: once it has passed, nothing more is stopped
	 * @param cutsLeftToCaller - When given, the cuts are added there instead of made here, for a stop to make after
	 * its own run's (`cutReplacedRunOverlaps`)
	 */
	async stopPreviousRunningTimers(
		employeeId: ID,
		organizationId: ID,
		tenantId: ID,
		replacedAt: Date = moment.utc().toDate(),
		onlyAmong?: ID[],
		turn?: EmployeeTurn,
		cutsLeftToCaller?: ReplacedRunOverlaps[]
	): Promise<void> {
		try {
			this.debug(() => 'Start previous running timers...');
			// Retrieve any existing running logs for the employee, latest first, with their time slots
			const includeTimeSlots = true;
			const runningLogs = await this.getLastRunningLogs(includeTimeSlots);
			const logs = onlyAmong ? runningLogs.filter((log) => onlyAmong.includes(log.id)) : runningLogs;
			this.debug(() => `Last Running Logs Count: ${logs.length}`);

			const readRunIds = logs.map((log) => log.id);

			// The replacing run is the run after the latest, the latest the run after the one before it, and so on
			let nextRunStartedAt = moment.utc(replacedAt);
			const overlapsToCut: ReplacedRunOverlaps[] = [];
			for (const log of logs) {
				const isStoppedHere = !isTrackerSource(log.source) && Boolean(log.stoppedAt);
				if (isStoppedHere) {
					turn?.assertHeld();
					const stoppedAt = this.replacedRunEnd(log, nextRunStartedAt);
					const ended = await this.endReplacedRun(log, stoppedAt, readRunIds, tenantId, organizationId, turn);
					overlapsToCut.push(...ended);
				}
				nextRunStartedAt = moment.min(moment.utc(log.startedAt), nextRunStartedAt);
			}

			// If there are existing running logs, stop them before starting a new one
			if (logs.length > 0) {
				// Once the turn has passed, the command would also end the run the next start created
				turn?.assertHeld();
				// The command stops the runs read here, and only those: a run written since, by another client or by the
				// next start once this one has outlived the failsafe time, is never its to end, however late it reads
				try {
					await this._commandBus.execute(
						new ScheduleTimeLogEntriesCommand(employeeId, organizationId, tenantId, readRunIds, replacedAt)
					);
				} catch (error) {
					// The runs stopped above keep their end whatever happened to the others, and still cut the logs they
					// overlap (below): stopped, no later start reads them again
					this.logger.warn(`Failed to stop previous running timers: ${error?.message}`);
				}
			}

			// Each run stopped here cuts the logs it overlapped before its stop, once every run read has its end
			if (cutsLeftToCaller) {
				cutsLeftToCaller.push(...overlapsToCut);
			} else {
				await this.cutReplacedRunOverlaps(overlapsToCut, tenantId, organizationId, turn);
			}
			this.debug(() => 'Stop previous running timers...');
		} catch (error) {
			// Log the error or handle it appropriately
			this.logger.warn(`Failed to stop previous running timers: ${error?.message}`);
		}
	}

	/**
	 * Cuts the logs each run stopped in place of another overlapped before its stop (`endReplacedRun`), with the
	 * cleanup of an explicit stop (`handleConflictingTimeLogs`), the latest run first.
	 *
	 * That order matters: a cut inside a log splits it, and the part after the cut is a new log, which the cut of
	 * another run does not know (it looks for the logs it read before its stop). The log keeps its id on the part before
	 * the cut, and each run ends where the run after it started, or before. So the latest range is cut first, then each
	 * earlier one, which finds what is left of the log under its id. A stop cuts its own run's range before these.
	 *
	 * @param cuts - The runs as stopped, with the logs they overlapped, latest run first.
	 * @param tenantId - The employee's tenant.
	 * @param organizationId - The employee's organization.
	 * @param turn - The employee's turn of the start or stop calling: once it has passed, nothing more is cut.
	 */
	private async cutReplacedRunOverlaps(
		cuts: ReplacedRunOverlaps[],
		tenantId: ID,
		organizationId: ID,
		turn?: EmployeeTurn
	): Promise<void> {
		try {
			for (const { run, overlapping } of cuts) {
				turn?.assertHeld();
				const forceDelete = false;
				await this.handleConflictingTimeLogs(run, tenantId, organizationId, forceDelete, overlapping);
			}
		} catch (error) {
			this.logger.warn(`Failed to cut the logs the replaced runs overlap: ${error?.message}`);
		}
	}

	/**
	 * Where a run from a client that is not a tracker ends when the run after it started at `nextRunStartedAt`.
	 *
	 * One that has had heartbeats (its `stoppedAt` moved past its start, as the time slots its client posts move it,
	 * or time slots of its own) ends at its last heartbeat: the later of its `stoppedAt` and the end of its last time
	 * slot, so it never gets less than its time slots hold. So does a run of a client that posts a time slot on each
	 * heartbeat (`postsHeartbeatSlots`: Ever Teams, mobile), its start counting as the first: one without any died in
	 * its first minute, and ends at its start, as Ever Teams' own stale-timer guard ends it. A run left in a tab closed
	 * without a stop is not credited with every hour up to the next start. A run of a client that sends no heartbeat
	 * (the web timer, the API clients) ends at `nextRunStartedAt`, as an explicit stop then would. So does a break,
	 * which holds no time slots and has no heartbeat whatever its client. Never after `nextRunStartedAt`, so no time
	 * counts twice, and never before its own start.
	 *
	 * @param log - The running log, with its time slots.
	 * @param nextRunStartedAt - When the run after it started.
	 * @returns Where it ends.
	 */
	private replacedRunEnd(log: ITimeLog, nextRunStartedAt: moment.Moment): Date {
		// A break has no heartbeat, whatever its client: it ends where the run that replaces it starts
		if (isBreak(log)) {
			return breakEnd(log, nextRunStartedAt.toDate());
		}
		const startedAt = moment.utc(log.startedAt);
		const timeSlotEnds = (log.timeSlots ?? []).map((slot) =>
			moment.utc(slot.startedAt).add(slot.duration, 'seconds')
		);
		const lastHeartbeat = moment.max(moment.utc(log.stoppedAt), ...timeSlotEnds);
		const hasHadHeartbeat = lastHeartbeat.isAfter(startedAt) || timeSlotEnds.length > 0;
		// A client that posts heartbeats counts the start as the first one: a run of theirs without any ends there
		const endsAtLastHeartbeat = hasHadHeartbeat || postsHeartbeatSlots(log.source);
		const end = endsAtLastHeartbeat ? moment.min(lastHeartbeat, nextRunStartedAt) : nextRunStartedAt;
		return moment.max(startedAt, end).toDate();
	}

	/**
	 * Ends a run another one replaces at `stoppedAt` (`stopReplacedRun`), having read first the other logs it overlaps up
	 * to there, as an explicit stop reads them before its update (`findOverlappingLogIds`): the logs its cleanup may cut.
	 *
	 * @param log - The running log, as read with the runs going.
	 * @param stoppedAt - Where it ends.
	 * @param runningAtRead - The runs going as they were read: a running log among the overlaps that is not one of them
	 * was started since, by another client, and is left out.
	 * @param tenantId - The employee's tenant.
	 * @param organizationId - The employee's organization.
	 * @param turn - The employee's turn of the start or stop calling.
	 * @returns The run as stopped, up to where it ends as stored, with the logs it overlapped, or nothing when there is
	 * nothing to cut: it overlaps no other log, it ends at its own start and holds no time, or its stop could not be
	 * written and it is left to `ScheduleTimeLogEntriesCommand`.
	 */
	private async endReplacedRun(
		log: ITimeLog,
		stoppedAt: Date,
		runningAtRead: ID[],
		tenantId: ID,
		organizationId: ID,
		turn?: EmployeeTurn
	): Promise<ReplacedRunOverlaps[]> {
		const holdsTime = moment.utc(stoppedAt).isAfter(moment.utc(log.startedAt));
		// A break cuts nothing it overlaps, as at its own stop: work recorded over it keeps its time
		const cutsOverlaps = holdsTime && !isBreak(log);
		const overlapping = cutsOverlaps
			? await this.findOverlappingLogIds(log, stoppedAt, runningAtRead, tenantId, organizationId)
			: [];
		// A lookup that took so long that the next start or stop went on leaves the run to that one, which may have
		// ended it later meanwhile, as a stop's reads do (`stopRunningLog`)
		turn?.assertHeld();
		// Where the run ends as stored, which is not `stoppedAt` when another process stopped it while a try failed: the
		// cuts go no further, so a log past the run's real end keeps its time
		const storedEnd = await this.stopReplacedRun(log, stoppedAt, turn);
		const holdsTimeAsStored = Boolean(storedEnd) && moment.utc(storedEnd).isAfter(moment.utc(log.startedAt));
		const hasLogsToCut = holdsTimeAsStored && overlapping.length > 0;
		return hasLogsToCut ? [{ run: { ...log, isRunning: false, stoppedAt: storedEnd }, overlapping }] : [];
	}

	/**
	 * Stops a run replaced by another at the given time, as an explicit stop at that time would.
	 *
	 * When the update fails, the log is read back. The update writes the stop after the time slots of its range and
	 * before its later steps (#11889), so a log that no longer runs was stopped with its slots and a later step failed.
	 * Those steps run again safely from what was written: the time slots are created only where missing and linked to
	 * the stopped range, the timesheet and worked hours are recomputed. So the update is sent once more to complete them, given the log as it was before the first try:
	 * the update plans the release of the slots past an end it moves back from the range it is given, and the stored
	 * range is already the new one. If the second try fails too, the log keeps its stop, as
	 * `ScheduleTimeLogEntriesCommand` only stops logs still running, and the warning says what may be missing. A log
	 * still running had nothing written, so it gets the same update once more: left running, that command would end a
	 * run without time slots ten seconds after its start. If the second try fails too, the log is read back once more:
	 * that try may also have written the stop before a later step failed, and the run then ends there. Otherwise it is
	 * left to that command, which stops it as before. The new run starts either way.
	 *
	 * @param log - The running log.
	 * @param stoppedAt - Where it ends.
	 * @param turn - The employee's turn of the start or stop calling: once it has passed, there is no second try.
	 * @returns Where the run ends as written: `stoppedAt` once a try went through, else the end read back, which is
	 * another process's when it stopped the run meanwhile. Nothing when no stop was written or none can be read.
	 */
	private async stopReplacedRun(log: ITimeLog, stoppedAt: Date, turn?: EmployeeTurn): Promise<Date | undefined> {
		// With its own start too: an update naming none files the log under the current week's timesheet
		const startedAt = moment.utc(log.startedAt).toDate();
		const partialTimeLog: Partial<ITimeLog> = { isRunning: false, startedAt, stoppedAt };
		try {
			await this._commandBus.execute(stopOf(partialTimeLog, log.id));
			return stoppedAt;
		} catch (error) {
			const storedLog = await this.storedStoppedLog(log.id, log.tenantId);
			// Past the failsafe time the next start or stop has gone on, and the run is its to end: no second try
			turn?.assertHeld();
			if (!storedLog) {
				// Nothing was written: the same update once more, so the run ends where it should
				try {
					await this._commandBus.execute(stopOf(partialTimeLog, log.id));
					this.logger.warn(`Stopped the replaced time log ${log.id} on a second try: ${error?.message}`);
					return stoppedAt;
				} catch (retryError) {
					// The second try, too, may have written the stop before a later step failed: read it back again
					const storedNow = await this.storedStoppedLog(log.id, log.tenantId);
					this.logger.warn(
						storedNow
							? `The replaced time log ${log.id} is stopped, but the second try failed: its time slots or totals may be incomplete: ${retryError?.message}`
							: `Failed to stop the replaced time log ${log.id} on a second try, left to the cleanup if it still runs: ${retryError?.message}`
					);
					return storedEndOf(storedNow);
				}
			}
			try {
				// The log as read before the first try, with the range the update releases slots from
				const logBeforeStop = new TimeLog({ ...log, timeSlots: undefined });
				await this._commandBus.execute(stopOf(partialTimeLog, logBeforeStop));
				this.logger.warn(
					`Completed the stop of the replaced time log ${log.id} on a second try: ${error?.message}`
				);
				return stoppedAt;
			} catch (retryError) {
				this.logger.warn(
					`Stopped the replaced time log ${log.id}, but its time slots or totals may be incomplete: ${retryError?.message}`
				);
			}
			// The first try wrote the stop before it failed, or another process stopped the run meanwhile: it ends where
			// it is stored
			return storedEndOf((await this.storedStoppedLog(log.id, log.tenantId)) ?? storedLog);
		}
	}

	/**
	 * Retrieves the current employee record based on the user and tenant context.
	 *
	 * @param relations The relations to load with the employee, none by default.
	 * @returns The employee record if found.
	 * @throws NotFoundException if the employee record is not found.
	 */
	async findEmployee(relations?: FindOptionsRelations<Employee>): Promise<IEmployee> {
		const userId = RequestContext.currentUserId(); // Get the current user ID
		const tenantId = RequestContext.currentTenantId(); // Get the current tenant ID

		// Fetch the employee record using userId and tenantId
		const options: FindOneOptions<Employee> = { where: { tenantId } };
		if (relations) {
			options.relations = relations;
		}
		const employee = await this._employeeService.findOneByUserId(userId, undefined, options);

		if (!employee) {
			throw new NotFoundException('Employee record not found. Please verify your details and try again.');
		}

		return employee;
	}

	/**
	 * Get the last running log or all pending running logs for the current employee
	 *
	 * @param fetchAll - Set to `true` to fetch all pending logs, otherwise fetch the last running log
	 * @param includeTimeSlots - Set to `true` to include the associated time slots in the result
	 * @returns A single time log if `fetchAll` is `false`, or an array of time logs if `fetchAll` is `true`
	 */
	private async getRunningLogs(
		fetchAll: boolean = false,
		includeTimeSlots: boolean = false
	): Promise<ITimeLog | ITimeLog[]> {
		const tenantId = RequestContext.currentTenantId(); // Retrieve the tenant ID from the current context

		// Extract employeeId and organizationId
		const { id: employeeId, organizationId } = await this.findEmployee();

		// Define common query conditions. Nothing on `stoppedAt`, as the status read has nothing on it
		// (`buildRunningLogQueryParameters`): a running log is written with `stoppedAt = startedAt`, but a row stored
		// before `TimeLogCreateHandler` gave it that shape may hold a null `stoppedAt`. Filtering those out left the
		// row running with nothing able to stop it; found here, stop closes it and `stopPreviousRunningTimers` hands
		// it to `ScheduleTimeLogEntriesCommand`, which gives a null `stoppedAt` an end as it stops the log.
		const whereClause = {
			employeeId,
			tenantId,
			organizationId,
			isRunning: true
		};

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const findOptions = parseTypeORMFindToMikroOrm<TimeLog>({
					where: whereClause,
					order: { startedAt: 'DESC', createdAt: 'DESC' } as any,
					...(includeTimeSlots ? { relations: { timeSlots: true } } : {})
				});

				if (fetchAll) {
					// `findAll` reads its options flat: the order and the time slots go beside `where`
					const items = await this.mikroOrmTimeLogRepository.findAll({
						where: findOptions.where,
						...findOptions.mikroOptions
					});
					return items.map((entity: TimeLog) => wrapSerialize(entity)) as TimeLog[];
				} else {
					const item = await this.mikroOrmTimeLogRepository.findOne(
						findOptions.where,
						findOptions.mikroOptions
					);
					return item ? (wrapSerialize(item) as TimeLog) : null;
				}
			}
			case MultiORMEnum.TypeORM:
			default:
				// Determine whether to fetch a single log or multiple logs
				return fetchAll
					? await this.typeOrmTimeLogRepository.find({
							where: whereClause,
							order: { startedAt: 'DESC', createdAt: 'DESC' },
							...(includeTimeSlots && { relations: { timeSlots: true } })
						})
					: await this.typeOrmTimeLogRepository.findOne({
							where: whereClause,
							order: { startedAt: 'DESC', createdAt: 'DESC' },
							// Determine relations if includeTimeSlots is true
							...(includeTimeSlots && { relations: { timeSlots: true } })
						});
		}
	}

	/**
	 * Get the employee's last running timer log
	 *
	 * @returns The last running ITimeLog entry for the current employee
	 */
	private async getLastRunningLog(includeTimeSlots: boolean = false): Promise<ITimeLog> {
		// Retrieve the last running log by using the `getRunningLogs` method with `fetchAll` set to false
		const lastRunningLog = await this.getRunningLogs(false, includeTimeSlots);

		// Ensure that the returned log is of type ITimeLog
		return lastRunningLog as ITimeLog;
	}

	/**
	 * Get all pending running logs for the current employee
	 *
	 * @param includeTimeSlots - Set to `true` to include the associated time slots in the result
	 * @returns An array of pending time logs
	 */
	private async getLastRunningLogs(includeTimeSlots: boolean = false): Promise<ITimeLog[]> {
		// Retrieve the last running log by using the `getRunningLogs` method with `fetchAll` set to false
		const logs = await this.getRunningLogs(true, includeTimeSlots);

		// Ensure that the returned logs are of type ITimeLog[]
		return logs as ITimeLog[];
	}

	/**
	 * Get timer worked status: each employee's running log, or their latest log when none runs.
	 *
	 * @param request The input parameters for the query.
	 * @returns The timer status for the employee.
	 */
	public async getTimerWorkedStatus(request: ITimerStatusInput): Promise<ITimerStatus[]> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		assertSensitiveRelationsAllowed(this.typeOrmTimeLogRepository.metadata, request.relations);

		// ORG_MEMBER_LAST_LOG_VIEW, which the default EMPLOYEE role holds, lets a caller name a teammate
		// here — that is the point of the team presence view. The last log itself is the feature; the
		// tracked data hanging off it is not, and the root row is someone else's, so the per-employee
		// restriction never applies to those rows. Drop them unless the caller may act for other employees.
		request = { ...request, relations: withoutTrackedDataRelations(request.relations) };

		const tenantId = RequestContext.currentTenantId() ?? request.tenantId;
		const { organizationId, organizationTeamId, source } = request;

		// Define the array to store employeeIds
		let employeeIds: ID[] = [];

		const permissions = [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE, PermissionsEnum.ORG_MEMBER_LAST_LOG_VIEW];

		// Check if the current user has any of the specified permissions
		if (RequestContext.hasAnyPermission(permissions)) {
			// Set employeeIds based on request.employeeIds or request.employeeId
			employeeIds = (request.employeeIds ?? [request.employeeId]).filter(Boolean);
		} else {
			// EMPLOYEE have the ability to see only their own timer status
			employeeIds = [RequestContext.currentEmployeeId()];
		}

		let lastLogs: TimeLog[] = [];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				const knex = this.mikroOrmTimeLogRepository.getKnex();

				// Construct your SQL query using knex
				let sqlQuery = knex('time_log').select(knex.raw('DISTINCT ON ("time_log"."employeeId") *'));

				// Builds an SQL query with specific where clauses.
				sqlQuery.whereNotNull('startedAt');
				sqlQuery.whereNotNull('stoppedAt');
				// Raw knex skips MikroORM's soft-delete filter: a deleted log must not be picked as the last one
				sqlQuery.whereNull('deletedAt');
				sqlQuery.whereIn('employeeId', employeeIds);
				sqlQuery.andWhere({
					tenantId,
					organizationId,
					isActive: true,
					isArchived: false
				});

				if (source) {
					sqlQuery = sqlQuery.andWhere({ source });
				}
				if (organizationTeamId) {
					sqlQuery = sqlQuery.andWhere({ organizationTeamId });
				}

				// Adds ordering to the SQL query. The running log comes first: it is the employee's last log even beside
				// a log that starts later (manual time, a desktop offline upload). A row without the flag counts as not
				// running, where a bare `"isRunning" DESC` would put its NULL first. Then the latest started.
				sqlQuery = sqlQuery.orderBy([
					{ column: 'employeeId', order: 'ASC' },
					{ column: knex.raw('COALESCE("time_log"."isRunning", false)'), order: 'DESC' },
					{ column: 'startedAt', order: 'DESC' },
					{ column: 'createdAt', order: 'DESC' }
				]);

				// Execute the raw SQL query and get the results
				const rawResults: TimeLog[] = (await knex.raw(sqlQuery.toString())).rows || [];
				const timeLogIds = rawResults.map((entry: TimeLog) => entry.id);

				// Converts TypeORM find options to a format compatible with MikroORM for a given entity.
				const { mikroOptions } = parseTypeORMFindToMikroOrm<TimeLog>({
					...(request.relations ? { relations: request.relations } : {})
				});

				// Get last logs group by employees (running or completed);
				lastLogs = (await this.mikroOrmTimeLogRepository.find({ id: { $in: timeLogIds } }, mikroOptions)).map(
					(item: TimeLog) => wrapSerialize(item)
				);
				break;
			case MultiORMEnum.TypeORM:
				/**
				 * Get last logs (running or completed)
				 */
				const query = this.typeOrmTimeLogRepository.createQueryBuilder('time_log');
				// query.innerJoin(`${query.alias}.timeSlots`, 'timeSlots');
				query.setFindOptions({
					...(request['relations'] ? { relations: parseFindOptionsRelations(request['relations']) } : {})
				});
				query.where({
					startedAt: Not(IsNull()),
					stoppedAt: Not(IsNull()),
					employeeId: In(employeeIds),
					tenantId,
					organizationId,
					isActive: true,
					isArchived: false,
					...(isNotEmpty(source) ? { source } : {}),
					...(isNotEmpty(organizationTeamId) ? { organizationTeamId } : {})
				});
				query.orderBy(p(`"${query.alias}"."employeeId"`), 'ASC'); // Adjust ORDER BY to match the SELECT list
				// The running log first, a row without the flag counting as not running (see the MikroORM branch)
				query.addOrderBy(p(`COALESCE("${query.alias}"."isRunning", false)`), 'DESC');
				query.addOrderBy(p(`"${query.alias}"."startedAt"`), 'DESC');
				query.addOrderBy(p(`"${query.alias}"."createdAt"`), 'DESC');

				// Get last logs group by employees (running or completed)
				lastLogs = await query.distinctOn([p(`"${query.alias}"."employeeId"`)]).getMany();
				break;
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}

		/** Transform an array of ITimeLog objects into an array of ITimerStatus objects. */
		const statistics: ITimerStatus[] = lastLogs.map((lastLog: ITimeLog) => {
			// A break is not worked time: it stays the last log, so a client sees its state, with no worked duration
			let duration = lastLog?.duration ?? 0;
			if (isBreak(lastLog)) {
				duration = 0;
			}
			// A running break is not a running timer, as in the timer status
			const running = (lastLog?.isRunning ?? false) && !isBreak(lastLog);
			const stoppedAt = lastLog?.stoppedAt ? moment(lastLog.stoppedAt) : moment().subtract(1, 'day'); // Default to 1 day ago if stoppedAt is not present

			// Calculate the timer status
			const timerStatus = running ? 'running' : moment().diff(stoppedAt, 'days') > 0 ? 'idle' : 'pause';

			return {
				duration,
				running,
				lastLog: lastLog ?? null,
				timerStatus
			};
		});

		/**
		 * @returns An array of ITimerStatus objects.
		 */
		return statistics;
	}

	/**
	 * Diagnostic trace of a timer request, at debug level. This runs for every start / stop the trackers
	 * send; the message (with its serialized time log) is built only when debug logging is on.
	 *
	 * @param message - Builds the message to be logged.
	 */
	private debug(message: () => string): void {
		if (Logger.isLevelEnabled('debug')) {
			this.logger.debug(message());
		}
	}

	/**
	 * Stops the running timers of an employee whose time tracking was just turned off, at this moment, as a stop of
	 * their own would. With a team, only a timer running for that team stops. Called for a caller who may change
	 * the employee's tracking (an admin, or the team's manager), so it reads and writes by the ids given rather than
	 * through the caller's employee scope.
	 *
	 * @param scope The employee, their organization and tenant, and the team when tracking was turned off for it only.
	 * @returns The stopped time logs.
	 */
	async stopRunningTimersOf(scope: ITrackingTurnedOffScope): Promise<ITimeLog[]> {
		const { employeeId, organizationId, tenantId, organizationTeamId } = scope;
		const where: FindOptionsWhere<TimeLog> = { employeeId, organizationId, tenantId, isRunning: true };
		if (organizationTeamId) {
			where.organizationTeamId = organizationTeamId;
		}

		const runningLogs = await this.findTimeLogsWhere(where);
		const stoppedAt = moment.utc().toDate();
		const stoppedLogs: ITimeLog[] = [];
		for (const runningLog of runningLogs) {
			const partialTimeLog: Partial<ITimeLog> = { isRunning: false };
			const stopsAfterStart = stoppedAt >= new Date(runningLog.startedAt);
			if (stopsAfterStart) {
				partialTimeLog.stoppedAt = stoppedAt;
			}
			// Each stop on its own: one that fails leaves the others stopped, and those are still returned
			try {
				const stoppedLog = await this._commandBus.execute(
					new TimeLogUpdateCommand(partialTimeLog, runningLog.id, undefined, false, undefined, true)
				);
				stoppedLogs.push(stoppedLog);
			} catch (error) {
				this.logger.warn(`Failed to stop the running time log ${runningLog.id}: ${error?.message}`);
				const storedLog = await this.storedStoppedLog(runningLog.id, tenantId);
				if (storedLog) {
					stoppedLogs.push(storedLog);
				}
			}
		}

		const hasStoppedAny = stoppedLogs.length > 0;
		if (hasStoppedAny) {
			await this.markNotTrackingWhenNothingRuns(employeeId, organizationId, tenantId);
		}
		return stoppedLogs;
	}

	/**
	 * The log as stored after a failed stop, when it no longer runs: the update writes the stop after the time slots of
	 * its range and before its later steps (#11889), so a failure after that write still stopped it, and one before it
	 * left the run running. Undefined when it still runs or cannot be read.
	 */
	private async storedStoppedLog(timeLogId: ID, tenantId: ID): Promise<ITimeLog | undefined> {
		try {
			const [storedLog] = await this.findTimeLogsWhere({ id: timeLogId, tenantId });
			const wasStopped = storedLog?.isRunning === false;
			if (wasStopped) {
				return storedLog;
			}
		} catch (error) {
			this.logger.warn(`Failed to read back the time log ${timeLogId}: ${error?.message}`);
		}
		return undefined;
	}

	/**
	 * Marks the employee as not tracking once no timer of theirs runs: turned off for one team, a timer of another
	 * team may still run. Left as it is when that cannot be read, or when the turn it runs in (`turn`) passed to the
	 * next start or stop during the read: that one decides the status.
	 */
	private async markNotTrackingWhenNothingRuns(
		employeeId: ID,
		organizationId: ID,
		tenantId: ID,
		turn?: EmployeeTurn
	): Promise<void> {
		try {
			const stillRunning = await this.findTimeLogsWhere({
				employeeId,
				organizationId,
				tenantId,
				isRunning: true
			});
			const hasNoTimerLeft = stillRunning.length === 0;
			const isTurnLost = turn !== undefined && !turn.isHeld();
			if (hasNoTimerLeft && !isTurnLost) {
				await this.markNotTracking(employeeId, organizationId, tenantId);
			}
		} catch (error) {
			this.logger.warn(`Failed to read the running timers of employee ${employeeId}: ${error?.message}`);
		}
	}

	/**
	 * Marks the employee as not tracking after their stop, as a stop always did, unless a run of theirs is still
	 * going: one another client started while the stop ran, which the stop leaves going. When the running timers
	 * cannot be read, the employee is marked as before.
	 */
	private async markNotTrackingAfterStop(employeeId: ID, organizationId: ID, tenantId: ID): Promise<void> {
		try {
			const stillRunning = await this.findTimeLogsWhere({
				employeeId,
				organizationId,
				tenantId,
				isRunning: true
			});
			const isStillTracking = stillRunning.length > 0;
			if (isStillTracking) {
				return;
			}
		} catch (error) {
			this.logger.warn(`Failed to read the running timers of employee ${employeeId}: ${error?.message}`);
		}
		await this._employeeService.update(employeeId, { isOnline: false, isTrackingTime: false });
	}

	private async findTimeLogsWhere(where: FindOptionsWhere<TimeLog>): Promise<ITimeLog[]> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const findOptions = parseTypeORMFindToMikroOrm<TimeLog>({ where });
				const items = await this.mikroOrmTimeLogRepository.findAll(findOptions);
				return items.map((entity: TimeLog) => wrapSerialize(entity)) as TimeLog[];
			}
			case MultiORMEnum.TypeORM:
			default:
				return await this.typeOrmTimeLogRepository.find({ where });
		}
	}

	private async markNotTracking(employeeId: ID, organizationId: ID, tenantId: ID): Promise<void> {
		const employee = { id: employeeId, organizationId, tenantId };
		const status = { isOnline: false, isTrackingTime: false };
		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					await this.mikroOrmEmployeeRepository.nativeUpdate(employee, status);
					return;
				case MultiORMEnum.TypeORM:
				default:
					await this.typeOrmEmployeeRepository.update(employee, status);
			}
		} catch (error) {
			this.logger.warn(`Failed to mark employee ${employeeId} as not tracking: ${error?.message}`);
		}
	}
}
