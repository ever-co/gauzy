import {
	Controller,
	HttpStatus,
	Post,
	Body,
	Put,
	Param,
	Get,
	Query,
	UseGuards,
	Delete,
	UseInterceptors
} from '@nestjs/common';
import { HiddenProjectRows, HiddenProjectsInterceptor } from '../../organization-project/hidden-projects.interceptor';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DeleteResult, FindOneOptions, UpdateResult } from 'typeorm';
import { FeatureFlag } from '@gauzy/common';
import {
	FeatureEnum,
	IActivityLog,
	ITimeLog,
	ITimeLogProjectMismatchPage,
	ITimeLogRefileResult,
	ITimeLogSplitResult,
	PermissionsEnum,
	ID,
	IManualTimeInput,
	IPagination
} from '@gauzy/contracts';
import {
	BulkExecutor,
	BulkOperation,
	BulkResult,
	IBulkCreateRequest,
	applyAsSingleCreate,
	assertSingleRouteGuard,
	bulkCreateRequest,
	bulkOptionsOf,
	singleRouteBody
} from './../../api';
import { Idempotent } from './../../idempotency/idempotent.decorator';
import { TimeLog } from './time-log.entity';
import { TimeLogService } from './time-log.service';
import { OrganizationPolicyTarget, Permissions } from './../../shared/decorators';
import {
	FeatureFlagGuard,
	OrganizationPermissionGuard,
	PermissionGuard,
	TenantBaseGuard,
	EmployeeTrackedDataGuard
} from './../../shared/guards';
import { UUIDValidationPipe, UseValidationPipe, ReservedKeyValidationPipe } from './../../shared/pipes';
import {
	CreateManualTimeLogDTO,
	DeleteTimeLogDTO,
	RefileTimeLogsDTO,
	SplitTimeLogDTO,
	UpdateManualTimeLogDTO,
	UpdateTimeLogTagsDTO
} from './dto';
import {
	GetTimeLogConflictQueryDTO,
	TimeLogBudgetQueryDTO,
	TimeLogLimitQueryDTO,
	TimeLogHistoryOrganizationQueryDTO,
	TimeLogHistoryQueryDTO,
	TimeLogDailyReportQueryDTO,
	TimeLogListQueryDTO,
	TimeLogProjectMismatchQueryDTO,
	TimeLogQueryDTO
} from './dto/query';
import { TimeLogBodyTransformPipe } from './pipes';
import { TimeLogConflictAccessGuard } from './guards/time-log-conflict-access.guard';
import { TimeLogHistoryService } from './time-log-history.service';
import { TimeLogProjectMismatchService } from './time-log-project-mismatch.service';

@ApiTags('TimeLog')
@UseGuards(TenantBaseGuard, PermissionGuard)
@Permissions(PermissionsEnum.TIME_TRACKER, PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ALL_ORG_VIEW)
@UseInterceptors(HiddenProjectsInterceptor)
@Controller('/timesheet/time-log')
export class TimeLogController {
	constructor(
		private readonly _timeLogService: TimeLogService,
		private readonly bulkExecutor: BulkExecutor,
		private readonly organizationPermissionGuard: OrganizationPermissionGuard,
		private readonly _timeLogHistoryService?: TimeLogHistoryService,
		private readonly _timeLogProjectMismatchService?: TimeLogProjectMismatchService
	) {}

	/**
	 * Get conflicting timer logs based on the provided entity.
	 * @param entity The entity with information for checking conflicts.
	 * @returns An array of conflicting timer logs.
	 */
	@ApiOperation({ summary: 'Get Timer Logs Conflict' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved conflicting timer logs',
		isArray: true
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input. The response body may contain clues as to what went wrong.'
	})
	@UseGuards(TimeLogConflictAccessGuard)
	@Get('conflict')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getConflict(@Query() request: GetTimeLogConflictQueryDTO): Promise<ITimeLog[]> {
		// Goes through the service, never the command bus directly: the command uses `employeeId`,
		// `organizationId` and `tenantId` exactly as given, and this route is reachable by any
		// TIME_TRACKER holder — i.e. every ordinary employee.
		return await this._timeLogService.getConflictTimeLogs(request);
	}

	/**
	 * Get daily report for timer logs based on the provided options.
	 * @param options The options for retrieving the daily report.
	 * @returns The daily report for timer logs.
	 */
	@ApiOperation({ summary: 'Find Timer Log by id' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the daily report'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'No records found for the provided options'
	})
	@ApiResponse({
		status: HttpStatus.FORBIDDEN,
		description: 'withClientRates asked by a caller who may not read the client rates of every project asked'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('report/daily')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getDailyReport(@Query() options: TimeLogDailyReportQueryDTO): Promise<any | null> {
		return await this._timeLogService.getDailyReport(options);
	}

	/**
	 * Get chart data for the daily report of timer logs based on the provided options.
	 * @param options The options for retrieving the daily report chart data.
	 * @returns The chart data for the daily report of timer logs.
	 */
	@ApiOperation({ summary: 'Find Timer Log by id' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the chart data for the daily report'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'No records found for the provided options'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('report/daily-chart')
	@UseValidationPipe({ whitelist: true })
	async getDailyReportChartData(@Query() options: TimeLogQueryDTO): Promise<any | null> {
		return await this._timeLogService.getDailyReportCharts(options);
	}

	/**
	 * Get report data for the owed amount based on the provided options.
	 * @param options The options for retrieving the owed amount report data.
	 * @returns The report data for the owed amount.
	 */
	@ApiOperation({ summary: 'Get Owed Amount Report' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the report data for the owed amount'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input. The response body may contain clues as to what went wrong.'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('report/owed-report')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getOwedAmountReport(@Query() options: TimeLogQueryDTO): Promise<any | null> {
		return await this._timeLogService.getOwedAmountReport(options);
	}

	/**
	 * Get chart data for the owed amount report based on the provided options.
	 * @param options The options for retrieving the owed amount report chart data.
	 * @returns The chart data for the owed amount report.
	 */
	@ApiOperation({ summary: 'Get Owed Amount Report Chart Data' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the chart data for the owed amount report'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input. The response body may contain clues as to what went wrong.'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('report/owed-charts')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getOwedAmountReportChartData(@Query() options: TimeLogQueryDTO): Promise<any | null> {
		return await this._timeLogService.getOwedAmountReportCharts(options);
	}

	/**
	 * Get the weekly report for timer logs based on the provided options.
	 * @param options The options for retrieving the weekly report.
	 * @returns The weekly report for timer logs if found, otherwise null.
	 */
	@ApiOperation({ summary: 'Get Weekly Report' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the weekly report for timer logs'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'No records found for the specified options'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('report/weekly')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getWeeklyReport(@Query() options: TimeLogQueryDTO): Promise<any | null> {
		return await this._timeLogService.getWeeklyReport(options);
	}

	/**
	 * The entries of a period filed under another project than their task's, oldest first, 50 a page. The caller sees
	 * the entries the timesheet pages list to them. Answers 404 while the time tracking controls are off.
	 *
	 * @param query The period, and optionally some members, some projects and the page.
	 */
	@ApiOperation({ summary: "The time entries filed under another project than their task's" })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'A page of entries, each with its project and its task (with the project the task belongs to)'
	})
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid input, or QUERY_CURSOR_INVALID' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The time tracking controls are off' })
	@UseGuards(FeatureFlagGuard, EmployeeTrackedDataGuard)
	@FeatureFlag(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS)
	@Get('report/project-mismatch')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getProjectMismatch(@Query() query: TimeLogProjectMismatchQueryDTO): Promise<ITimeLogProjectMismatchPage> {
		return await this._timeLogProjectMismatchService.findMismatches(query);
	}

	/**
	 * Get the time limit report for timer logs based on the provided options.
	 * @param options The options for retrieving the time limit report.
	 * @returns The time limit report for timer logs if found, otherwise null.
	 */
	@ApiOperation({ summary: 'Get Time Limit Report' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the time limit report for timer logs'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'No records found for the specified options'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('time-limit')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getTimeLimitReport(@Query() options: TimeLogLimitQueryDTO): Promise<any | null> {
		return await this._timeLogService.getTimeLimit(options);
	}

	/**
	 * Get project budget limit based on the provided options.
	 * @param options The options for retrieving the project budget limit.
	 * @returns The project budget limit if found, otherwise null.
	 */
	@ApiOperation({ summary: 'Get Project Budget Limit' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the project budget limit.'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Project budget limit not found.'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	// A hidden project keeps the time spent on it; its budget and what is left of it go with its name
	@HiddenProjectRows({ withheldWithProject: ['budgetType', 'budget', 'remainingBudget', 'spentPercentage'] })
	@Get('project-budget-limit')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getProjectBudgetLimit(@Query() options: TimeLogBudgetQueryDTO) {
		return await this._timeLogService.getProjectBudgetLimit(options);
	}

	/**
	 * Retrieve the client budget limit based on the provided options.
	 * @param options The options for retrieving the client budget limit.
	 * @returns The client budget limit if found; otherwise, null.
	 */
	@ApiOperation({ summary: 'Get Client Budget Limit' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the client budget limit.'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Client budget limit not found.'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('client-budget-limit')
	@UseValidationPipe({ whitelist: true, transform: true })
	async clientBudgetLimit(@Query() options: TimeLogBudgetQueryDTO) {
		return await this._timeLogService.getClientBudgetLimit(options);
	}

	/**
	 * Get timer logs based on provided options.
	 * @param options The options for querying timer logs.
	 * @returns An array of timer logs.
	 */
	@ApiOperation({ summary: 'Get Timer Logs' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved timer logs',
		isArray: true
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input. The response body may contain clues as to what went wrong.'
	})
	@ApiResponse({
		status: HttpStatus.FORBIDDEN,
		description: 'withClientRates asked by a caller who may not read the client rates of every project asked'
	})
	@UseGuards(EmployeeTrackedDataGuard)
	@Get()
	@UseValidationPipe({ whitelist: true, transform: true })
	async getLogs(@Query() options: TimeLogListQueryDTO): Promise<ITimeLog[]> {
		return await this._timeLogService.getTimeLogs(options);
	}

	/**
	 * The changes people made to time entries over a period (added by hand, edited, status changed, deleted), newest
	 * first, with the values before and after. Declared before `:id`, which would otherwise take `history` as an id.
	 *
	 * @param query The period, and optionally some members and some kinds of change.
	 */
	@ApiOperation({ summary: 'Changes made to time entries over a period, with the values before and after' })
	@ApiResponse({ status: HttpStatus.OK, description: 'A page of history rows (activity log rows of entity TimeLog)' })
	@UseGuards(EmployeeTrackedDataGuard)
	@Get('history')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getHistory(@Query() query: TimeLogHistoryQueryDTO): Promise<IPagination<IActivityLog>> {
		return await this._timeLogHistoryService.findPeriodHistory(query);
	}

	/**
	 * The history of one time entry, newest first: each change with who made it, when, the values before and after,
	 * and the reason given. Readable by the entry's owner, by people who manage them and by people who may see
	 * everyone's time, in the entry's organization only.
	 *
	 * @param id The time entry.
	 * @param query The organization the entry is read in, one of the caller's.
	 */
	@ApiOperation({ summary: 'The history of one time entry, newest first' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The history rows of the entry' })
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: "The caller may not read this member's time" })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The organization has no such entry' })
	@UseGuards(EmployeeTrackedDataGuard)
	@Get(':id/history')
	@UseValidationPipe({ whitelist: true, transform: true })
	async getEntryHistory(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: TimeLogHistoryOrganizationQueryDTO
	): Promise<IActivityLog[]> {
		return await this._timeLogHistoryService.findEntryHistory(id, query.organizationId);
	}

	/**
	 * Find time log by ID
	 * @param id The ID of the time log.
	 * @param options Additional options for finding the time log.
	 * @returns The found time log.
	 */
	@Get(':id')
	async findById(@Param('id', UUIDValidationPipe) id: ID, @Query() options: FindOneOptions): Promise<ITimeLog> {
		return await this._timeLogService.findOneByIdString(id, options);
	}

	/**
	 * Add manual time
	 * @param entity The data for creating a manual time log.
	 * @returns The created manual time log.
	 */
	@ApiOperation({ summary: 'Add manual time' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'The timer has been successfully On/Off.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input, The response body may contain clues as to what went wrong'
	})
	@ApiResponse({
		status: HttpStatus.CONFLICT,
		description:
			'RUNNING_TIMER_OVERLAP: a timer is running over the range; `runningTimeLog` names it (id, startedAt, source)'
	})
	@Post()
	@UseGuards(OrganizationPermissionGuard)
	@Permissions(PermissionsEnum.ALLOW_MANUAL_TIME)
	async addManualTime(
		@Body(TimeLogBodyTransformPipe, new ReservedKeyValidationPipe({ transform: true, whitelist: true }))
		entity: CreateManualTimeLogDTO
	): Promise<ITimeLog> {
		return await this._timeLogService.addManualTime(entity);
	}

	/**
	 * Add manual time in bulk
	 *
	 * One request records many hand-entered intervals and answers one outcome per item. The batch is the
	 * platform's — `@BulkOperation` declares what this route accepts, the executor is configured from that
	 * declaration, authorises the whole request once and refuses a batch it cannot read before writing
	 * anything.
	 *
	 * **Each item is `POST /timesheet/time-log`**, in the order that route runs:
	 *
	 * 1. the organization-policy guard, asked again with the item as the body — the guard reads the
	 *    organization a body names, and a batch's body names none, so the route's own guard alone would
	 *    judge every item by the caller's organization and none by its own;
	 * 2. the route's own pipes — the one that puts the caller's own employee on an item that names none
	 *    when the caller may not choose one, then the route's validation, which states the log type and the
	 *    source for itself;
	 * 3. the route's handler, `addManualTime`: the employee resolved in the caller's tenant, the refusal
	 *    for an employee the caller may not record time for, the organization's future-date rule, and the
	 *    removal of the time the interval overlaps (an interval over a timer still running is refused, 409).
	 *
	 * The items are applied one after another, so an item's overlap is resolved against the intervals the
	 * items before it recorded — exactly what the same intervals recorded one by one would leave.
	 *
	 * The route carries the guard and the permission the single route carries. A batch records what it can
	 * and reports the rest; **`atomic: true` is refused before item 0** (`BULK_ATOMIC_UNSUPPORTED`, declared
	 * `atomic: false`): each item runs the manual-time create, which writes through its own repositories,
	 * so the batch cannot be rolled back as one. The route declares no dry run and no write mode either (see
	 * `bulkCreateRequest`).
	 *
	 * @param request The batch: the items, each the body `POST /timesheet/time-log` takes.
	 * @returns What applied, what did not, and the counts derived from both.
	 */
	@ApiOperation({ summary: 'Add manual time in bulk' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The batch was applied, with one outcome per item' })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'The request or an item could not be read, or it asked for "atomic" (BULK_ATOMIC_UNSUPPORTED)'
	})
	@ApiResponse({ status: HttpStatus.PAYLOAD_TOO_LARGE, description: 'BULK_LIMIT_EXCEEDED' })
	@ApiResponse({ status: HttpStatus.UNPROCESSABLE_ENTITY, description: 'BULK_ALL_ITEMS_FAILED' })
	@Post('/bulk')
	@UseGuards(OrganizationPermissionGuard)
	@Permissions(PermissionsEnum.ALLOW_MANUAL_TIME)
	@Idempotent({ scope: 'time_log.bulk', required: false, resourceType: 'time_log' })
	@BulkOperation({
		resource: 'time_log',
		// The platform's cap for every resource but the price and stock matrices: an item is one interval,
		// with the slots it overlaps trimmed.
		maxItems: 200,
		permission: PermissionsEnum.ALLOW_MANUAL_TIME,
		// Each item is the manual-time create, which writes through its own repositories: no batch transaction.
		atomic: false
	})
	async bulk(@Body() request: IBulkCreateRequest<IManualTimeInput>): Promise<BulkResult<IManualTimeInput>> {
		const batch = bulkCreateRequest(request);

		return await this.bulkExecutor.execute<IManualTimeInput>(
			batch,
			(item, context) => applyAsSingleCreate(item, context, (body) => this.addManualTimeAsSingleRoute(body)),
			bulkOptionsOf(TimeLogController, 'bulk')
		);
	}

	/**
	 * Records one item of a batch exactly as `POST /timesheet/time-log` records its body: the route's
	 * organization-policy guard on the item, the route's own pipes, then the route's handler.
	 *
	 * @param body The item, as the single route's body.
	 * @returns The time log recorded.
	 */
	private async addManualTimeAsSingleRoute(body: IManualTimeInput): Promise<ITimeLog> {
		await assertSingleRouteGuard(this.organizationPermissionGuard, TimeLogController, 'addManualTime', body);

		return await this.addManualTime(
			await singleRouteBody<CreateManualTimeLogDTO>(TimeLogController, 'addManualTime')(body)
		);
	}

	/**
	 * Files time entries under their task's project, or, in a preview (`preview` left out or true), answers what would
	 * change and writes nothing. Each entry is written on its own, with a row in its history that names the caller: one
	 * that may not be refiled is skipped with the reason, the others go on. Under the update's permission and
	 * organization policy. Answers 404 while the time tracking controls are off.
	 *
	 * @param entity The organization and its entries (at most 1,000), and `preview: false` to write.
	 * @returns One item per entry: refiled, or skipped with the reason.
	 */
	@ApiOperation({ summary: "File time entries under their task's project, or preview it" })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description:
			'One item per entry: REFILED, or SKIPPED with NOT_FOUND, NOT_ALLOWED, NO_TASK_PROJECT, NOTHING_TO_CHANGE, ' +
			'RUNNING, TIMESHEET_APPROVED, TIMESHEET_LOCKED, INVOICED, CHANGED or FAILED'
	})
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid input, such as more than 1,000 entries' })
	@ApiResponse({
		status: HttpStatus.FORBIDDEN,
		description: 'The caller may not change time, or the organization does not allow it'
	})
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The time tracking controls are off' })
	@Post('refile-to-task-project')
	@UseGuards(FeatureFlagGuard, OrganizationPermissionGuard)
	@FeatureFlag(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS)
	@Permissions(PermissionsEnum.ALLOW_MODIFY_TIME)
	// The answer names only the entries and projects its caller may see, so it is replayed to nobody else
	@Idempotent({ scope: 'time_log.refile', required: false, resourceType: 'time_log', perCaller: true })
	async refileToTaskProject(
		@Body(new ReservedKeyValidationPipe({ transform: true, whitelist: true })) entity: RefileTimeLogsDTO
	): Promise<ITimeLogRefileResult> {
		return await this._timeLogProjectMismatchService.refileToTaskProject(entity);
	}

	/**
	 * Update time log
	 * @param id The ID of the time log entry to be updated.
	 * @param entity The updated data for the manual time log.
	 * @returns The updated time log entry.
	 */
	@ApiOperation({ summary: 'Update time log' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'The timer has been successfully On/Off.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input, The response body may contain clues as to what went wrong'
	})
	@ApiResponse({
		status: HttpStatus.CONFLICT,
		description:
			'RUNNING_TIMER_OVERLAP: a timer is running over the range; `runningTimeLog` names it (id, startedAt, source). ' +
			'TIME_LOG_CHANGED (code CONCURRENT_MODIFICATION): the entry changed since `expectedUpdatedAt`; the entry was ' +
			'not saved, and `details.timeLog` is the entry as it is now. A read already stale is refused before the ' +
			'other entries the new range overlaps are trimmed; an entry changed while they are being trimmed is refused ' +
			'after, and the trims stand.'
	})
	@Put(':id')
	@UseGuards(OrganizationPermissionGuard)
	@Permissions(PermissionsEnum.ALLOW_MODIFY_TIME)
	@OrganizationPolicyTarget(TimeLog)
	async updateManualTime(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body(TimeLogBodyTransformPipe, new ReservedKeyValidationPipe({ transform: true, whitelist: true }))
		entity: UpdateManualTimeLogDTO
	): Promise<ITimeLog> {
		return await this._timeLogService.updateManualTime(id, entity);
	}

	/**
	 * Splits a stopped time log in two at a moment of its range: the log ends there, and the rest becomes a second log
	 * that may take another task, project, notes or billable state. Each time slot goes, with its screenshots and
	 * activity, to the part holding its time. Under the update's permission and organization policy.
	 *
	 * @param id The time log to split.
	 * @param entity Where to split it, and what its second part changes.
	 * @returns Both parts.
	 */
	@ApiOperation({ summary: 'Split a time log in two at a moment of its range' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Both parts: the log, ending at the split, and the rest' })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description:
			'TIME_LOG_SPLIT_OUTSIDE, TIME_LOG_SPLIT_TOO_SHORT, TIME_LOG_SPLIT_OFF_BOUNDARY (with the nearest boundaries `before` and `after`), TIME_LOG_SPLIT_REASON_REQUIRED, TIME_LOG_SPLIT_REASON_TOO_LONG, TIME_LOG_SPLIT_BREAK_FIELDS'
	})
	@ApiResponse({
		status: HttpStatus.FORBIDDEN,
		description:
			'An edit the caller may not make, or TIME_LOG_SPLIT_RUNNING, TIME_LOG_SPLIT_APPROVED, TIME_LOG_SPLIT_INVOICED'
	})
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'TIME_LOG_SPLIT_CHANGED: the entry changed meanwhile' })
	@Post(':id/split')
	@UseGuards(OrganizationPermissionGuard)
	@Permissions(PermissionsEnum.ALLOW_MODIFY_TIME)
	@OrganizationPolicyTarget(TimeLog)
	async splitTimeLog(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body(new ReservedKeyValidationPipe({ transform: true, whitelist: true })) entity: SplitTimeLogDTO
	): Promise<ITimeLogSplitResult> {
		return await this._timeLogService.splitTimeLog(id, entity);
	}

	/**
	 * Files a time log under exactly these tags. Nothing else of the log changes, so a running timer's tags change
	 * while it runs.
	 *
	 * @param id The time log.
	 * @param entity The tags it carries from now on.
	 * @returns The log, with its tags.
	 */
	@ApiOperation({ summary: "Change a time log's tags" })
	@ApiResponse({ status: HttpStatus.OK, description: 'The time log, with the tags it carries now.' })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'TIME_LOG_TAG_NOT_FOUND: a tag of another organization or tenant; nothing was written.'
	})
	@Put(':id/tags')
	@UseGuards(OrganizationPermissionGuard)
	@Permissions(PermissionsEnum.ALLOW_MODIFY_TIME)
	@OrganizationPolicyTarget(TimeLog)
	async updateTimeLogTags(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body(new ReservedKeyValidationPipe({ transform: true, whitelist: true })) entity: UpdateTimeLogTagsDTO
	): Promise<ITimeLog> {
		return await this._timeLogService.updateTimeLogTags(id, entity);
	}

	/**
	 * Deletes a time log based on the provided query parameters.
	 *
	 * @param options - The query parameters for deleting time logs, including conditions like log IDs and force delete flag.
	 * @returns A Promise that resolves to either a DeleteResult or UpdateResult, depending on whether it's a soft or hard delete.
	 * @throws BadRequestException if the input is invalid or deletion fails.
	 */
	@ApiOperation({ summary: 'Delete time log' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'The time log has been successfully deleted.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input, The response body may contain clues as to what went wrong.'
	})
	@UseGuards(OrganizationPermissionGuard)
	@Permissions(PermissionsEnum.ALLOW_DELETE_TIME)
	// The ids to delete live in the query, and the service filters the rows it deletes by the QUERY
	// organizationId; resolve the organization of every addressed log so a body organizationId cannot
	// decide the verdict for rows of another organization (GHSA-rmq9-85v7-f365).
	@OrganizationPolicyTarget(TimeLog, 'logIds', 'query')
	@Delete()
	@UseValidationPipe({ transform: true })
	async deleteTimeLog(@Query() options: DeleteTimeLogDTO): Promise<DeleteResult | UpdateResult> {
		return await this._timeLogService.deleteTimeLogs(options);
	}
}
