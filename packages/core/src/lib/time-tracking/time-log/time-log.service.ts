import {
	Injectable,
	BadRequestException,
	ConflictException,
	ForbiddenException,
	HttpException,
	Inject,
	Logger,
	NotAcceptableException,
	NotFoundException,
	Optional
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
	SelectQueryBuilder,
	Brackets,
	WhereExpressionBuilder,
	DeleteResult,
	UpdateResult,
	FindOptionsWhere,
	LessThan,
	Not
} from 'typeorm';
import { chain, pluck } from 'underscore';
import {
	IManualTimeInput,
	ITimeLogTagsInput,
	PermissionsEnum,
	IDateRange,
	IGetTimeLogConflictInput,
	IGetTimeLogReportInput,
	ITag,
	ITimeLog,
	ITimeLogStoredRates,
	ITimeSlot,
	TimeLogType,
	IAmountOwedReport,
	OwedRateSource,
	IGetTimeLimitReportInput,
	ITimeLimitReport,
	IProjectBudgetLimitReport,
	OrganizationProjectBudgetTypeEnum,
	OrganizationContactBudgetTypeEnum,
	IClientBudgetLimitReport,
	ReportGroupFilterEnum,
	IOrganizationProject,
	IDeleteTimeLog,
	IOrganizationContact,
	IEmployee,
	IOrganization,
	IPaginationParam,
	ID,
	ITimeLogSplitInput,
	ITimeLogSplitResult,
	RolesEnum
} from '@gauzy/contracts';
import { environment as env } from '@gauzy/config';
import { isEmpty, isNotEmpty } from '@gauzy/utils';
import { TenantAwareCrudService } from './../../core/crud';
import {
	DeleteTimeSpanCommand,
	GetTimeLogGroupByClientCommand,
	GetTimeLogGroupByDateCommand,
	GetTimeLogGroupByEmployeeCommand,
	GetTimeLogGroupByProjectCommand,
	IGetConflictTimeLogCommand,
	TimeLogCreateCommand,
	TimeLogDeleteCommand,
	TimeLogSplitPartChanges,
	TimeLogUpdateCommand,
	TimeLogUpdateOptions
} from './commands';
import { ITimeSlotDurationRecalculateInput, TimeSlotDurationRecalculateCommand } from '../time-slot/commands';
import { timeSlotIdsReachedBy } from '../time-slot/utils';
import {
	getDateRangeFormat,
	getDaysBetweenDates,
	MultiORMEnum,
	parseFindOptionsRelations,
	resolveRequestedPage,
	resolveTimeZone
} from './../../core/utils';
import { RequestContext } from '../../core/context';
import { moment } from './../../core/moment-extend';
import { addDecimalStrings } from '../../money/decimal';
import { calculateAverage, calculateAverageActivity, calculateDuration } from './time-log.utils';
import { prepareSQLQuery as p } from './../../database/database.helper';
import {
	loadTimeLogTags,
	mikroOrmTimeLogTagsKey,
	replaceTimeLogTags,
	sentTagIds,
	timeLogTagsCondition,
	tagsToLink,
	timeLogTagsOf
} from './time-log-tags';
import { TypeOrmTimeLogRepository } from './repository/type-orm-time-log.repository';
import { isTrackerSource } from './tracker-source';
import { MikroOrmTimeLogRepository } from './repository/mikro-orm-time-log.repository';
import { TypeOrmEmployeeRepository } from '../../employee/repository/type-orm-employee.repository';
import { TypeOrmOrganizationProjectRepository } from '../../organization-project/repository/type-orm-organization-project.repository';
import { TypeOrmOrganizationContactRepository } from '../../organization-contact/repository/type-orm-organization-contact.repository';
import { ManagedEmployeeService } from '../../employee/managed-employee.service';
import { Organization } from '../../organization/organization.entity';
import { Timesheet } from '../timesheet/timesheet.entity';
import { assertTimeLogReferencesOfTenant } from './time-log-references';
import { splitRefusal, TIME_LOG_SPLIT_CHANGED } from './time-log-split-rule';
import { findStoredPayRates, isPayRateSet, mayReadPayRateOf, StoredPayRate } from '../../employee/pay-rate';
import { TimeLog } from './time-log.entity';
import {
	amountsOf,
	billedRateOf,
	billingRateOfLog,
	budgetCostOf,
	budgetLogsNeedDefaultRate,
	OwedLogRate,
	owedLinesOf,
	owedRateOfLog,
	PricedRate,
	storesRates,
	totalsByCurrencyOf
} from './time-log-pricing';
import { findStoredRatesOf } from './time-log-rates';
import { assertMayReadClientRates, withKeptClientRates } from './time-log-client-rates';
import type { TimeLogHistoryOptions } from './time-log-history.writer';
import { DefaultBillRate, defaultBillRateOf } from './default-bill-rate';
import {
	mikroOrmNotOnLiveInvoiceKey,
	NOT_ON_LIVE_INVOICE_PARAMETERS,
	notOnLiveInvoice
} from '../../invoice-item/invoice-item-billed-time';
import {
	IManualTimeEntry,
	assertRequiredContext,
	assertTaskInProject,
	projectIdFollowingTask,
	refuseTaskProjectMismatch,
	projectIdForEntry,
	requirementsUnderControls,
	teamIdForEntry
} from './organization-tracking-requirements';
import { FeatureService } from '../../feature/feature.service';
import { billableOfProject } from './project-billable';
import {
	assertBreakOverlapsNothing,
	assertBreaksAllowedIn,
	assertBreakTypeKept,
	assertWorkOverlapsNoBreak,
	isBreak
} from './break-rules';
import { assertTimeLogUnchangedSince, timeLogExpectedUpdatedAtOf } from './time-log-precondition';
import {
	assertWriteAllowed,
	ITimeLogCreateCheck,
	ITimeLogDeleteCheck,
	ITimeLogUpdateCheck,
	ITimeLogWriteGuard,
	TIME_LOG_WRITE_GUARD,
	TimeLogUpdateKind
} from '../time-tracking.ports';

/** The code of the refusal of manual time over a timer that is still running (409). */
export const RUNNING_TIMER_OVERLAP = 'RUNNING_TIMER_OVERLAP';

/** How a report read treats breaks (time logs of type BREAK, #11920). */
export interface ITimeLogReadOptions {
	/**
	 * The read lists entries (the entry list, the daily chart): it keeps breaks, with their type, when the request asks
	 * for them (`includeBreaks`) or names their type. Every other read is a total of worked time.
	 */
	listsEntries?: boolean;
	/**
	 * The read also answers the worked time logs that hold no time slot. Only the entry list sets it, when the request
	 * asks (`includeSlotless`): every other read keeps to the logs with a slot, so no report or total changes.
	 */
	listsSlotless?: boolean;
}

/** The body of a RUNNING_TIMER_OVERLAP refusal (409). */
export interface IRunningTimerOverlap {
	message: string;
	code: typeof RUNNING_TIMER_OVERLAP;
	/** The timer in the way, so a client can show which one it is. */
	runningTimeLog: {
		id: ID;
		/** When it started (ISO 8601), or null for a log stored without a start. */
		startedAt: string | null;
		source: ITimeLog['source'] | null;
	};
}

/**
 * When a log started, in milliseconds since the epoch; a log stored without a valid start comes last.
 *
 * @param log The log.
 */
function startTimeOf(log: ITimeLog): number {
	const time = log.startedAt ? new Date(log.startedAt).getTime() : Number.NaN;
	return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/**
 * What a split's second part changes, from the route's body: only the fields the body names, so every field left out
 * keeps the log's value. `null` clears the task or the project.
 *
 * @param input - The body of the split route.
 */
function splitPartChanges(input: ITimeLogSplitInput): TimeLogSplitPartChanges {
	const changes: TimeLogSplitPartChanges = {};
	if (input.taskId !== undefined) {
		changes.taskId = input.taskId;
	}
	if (input.projectId !== undefined) {
		changes.projectId = input.projectId;
	}
	if (input.description !== undefined) {
		changes.description = input.description;
	}
	if (input.isBillable !== undefined) {
		changes.isBillable = input.isBillable;
	}
	return changes;
}

/**
 * Manual time as a write guard is asked about it: the fields it records, without the tag ids the body names (a time
 * entry carries its tags as records).
 *
 * @param input - The body of the manual time route.
 */
function guardedFieldsOf(input: IManualTimeInput): Partial<ITimeLog> {
	const fields: Omit<IManualTimeInput, 'tags'> = { ...input };
	delete (fields as IManualTimeInput).tags;
	return fields;
}

@Injectable()
export class TimeLogService extends TenantAwareCrudService<TimeLog> {
	private readonly logger = new Logger(TimeLogService.name);

	constructor(
		readonly typeOrmTimeLogRepository: TypeOrmTimeLogRepository,
		readonly mikroOrmTimeLogRepository: MikroOrmTimeLogRepository,
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		readonly typeOrmOrganizationProjectRepository: TypeOrmOrganizationProjectRepository,
		readonly typeOrmOrganizationContactRepository: TypeOrmOrganizationContactRepository,
		private readonly commandBus: CommandBus,
		private readonly _managedEmployeeService: ManagedEmployeeService,
		// Asked before time is added, changed or deleted, when a feature binds it; unbound, nothing is asked.
		@Optional() @Inject(TIME_LOG_WRITE_GUARD) private readonly writeGuard?: ITimeLogWriteGuard,
		// Tells whether the time tracking controls are on; a service built without it applies none of them.
		@Optional() private readonly _features?: FeatureService
	) {
		super(typeOrmTimeLogRepository, mikroOrmTimeLogRepository);
	}

	/**
	 * Refuses time about to be added when the bound guard refuses it (422 with its code).
	 *
	 * @param check - The entry, as it will be written.
	 */
	private async assertCreateAllowed(check: ITimeLogCreateCheck): Promise<void> {
		const verdict = await this.writeGuard?.beforeCreate?.(check);
		assertWriteAllowed(verdict);
	}

	/**
	 * Refuses a change of a stored entry when the bound guard refuses it (422 with its code).
	 *
	 * @param check - The entry as stored, and the change.
	 */
	private async assertUpdateAllowed(check: ITimeLogUpdateCheck): Promise<void> {
		const verdict = await this.writeGuard?.beforeUpdate?.(check);
		assertWriteAllowed(verdict);
	}

	/**
	 * Refuses the deletion of stored entries when the bound guard refuses it (422 with its code).
	 *
	 * @param check - The entries.
	 */
	private async assertDeleteAllowed(check: ITimeLogDeleteCheck): Promise<void> {
		const verdict = await this.writeGuard?.beforeDelete?.(check);
		assertWriteAllowed(verdict);
	}

	/**
	 * Time logs are personal: a caller without CHANGE_SELECTED_EMPLOYEE and without an employee record
	 * of their own (a custom role holding TIME_TRACKER, say) must not fall back to the tenant-wide scope
	 * of the CRUD reads and deletes (GHSA-6qvm-3wg4-26w4). They match nothing instead.
	 */
	protected findConditionsWithoutOwnEmployee(): FindOptionsWhere<TimeLog> {
		return this.neverMatchingEmployeeCondition();
	}

	/**
	 * Retrieves time logs based on the provided input.
	 * @param request The input parameters for fetching time logs, with an optional page (`take`, and
	 * `skip` as a 1-based page number). Without `take` every matching log is returned. With `withClientRates`, each
	 * log also states the client rates it keeps, for a caller who may read them (see time-log-client-rates.ts). With
	 * `includeSlotless`, the logs that hold no time slot are listed too, as the budget reports count them.
	 * @returns A Promise that resolves to an array of time logs.
	 */
	async getTimeLogs(request: IGetTimeLogReportInput & Pick<IPaginationParam, 'take' | 'skip'>): Promise<ITimeLog[]> {
		const statesClientRates = request.withClientRates === true;
		if (statesClientRates) {
			await assertMayReadClientRates(this.typeOrmRepository.manager, request);
		}
		const logs = await this.findTimeLogs(request);
		if (!statesClientRates) {
			return logs;
		}
		return await withKeptClientRates(this.typeOrmRepository.manager, logs, RequestContext.currentTenantId());
	}

	/** The time logs of a list read (see {@link getTimeLogs}). */
	private async findTimeLogs(
		request: IGetTimeLogReportInput & Pick<IPaginationParam, 'take' | 'skip'>
	): Promise<ITimeLog[]> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(request);

		const page = resolveRequestedPage(request);

		// A plain `timeSlots` relation is read for its activity figures (the Teams dashboard sums
		// `overall` over `duration`): load just those columns, as the weekly report does, instead
		// of whole slots with their raw keyboard / mouse / location / custom activity. A request for
		// relations below the slots (`timeSlots.screenshots`, …) keeps whole slots.
		const askedRelations = request.relations ?? [];
		// The tags are read apart, once the logs are (`loadTimeLogTags`): the live ones, as a chip shows them, the same
		// through both ORMs (ever-co/ever-gauzy#12029)
		const readsTags = askedRelations.includes('tags');
		const relations = askedRelations.filter((relation) => relation !== 'tags');
		const slotActivityOnly =
			relations.includes('timeSlots') && !relations.some((relation) => relation.startsWith('timeSlots.'));

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request, { listsEntries: true });
				const populate = [
					'employee',
					'employee.user',
					'timeSlots',
					'project',
					'task',
					'organizationContact',
					...relations
				];
				// `fields` is a whitelist for loading AND serializing, so everything else is named in full:
				// every time-log column (`*`) and every other populated relation (`<path>.*`).
				const fields = slotActivityOnly
					? [
							'*',
							...[...new Set(populate)].filter((path) => path !== 'timeSlots').map((path) => `${path}.*`),
							'timeSlots.id',
							'timeSlots.overall',
							'timeSlots.duration'
					  ]
					: undefined;
				const items = await this.mikroOrmRepository.find(where, {
					populate: populate as any[],
					...(fields ? { fields: fields as any[] } : {}),
					orderBy: { startedAt: 'ASC' as any, ...(page ? { id: 'ASC' as const } : {}) },
					...(page ? { limit: page.limit, offset: page.offset } : {})
				});
				const logs = items.map((e) => this.serialize(e)) as ITimeLog[];
				if (readsTags) {
					await loadTimeLogTags(this.typeOrmRepository.manager, logs);
				}
				return logs;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

				// Inner join with the employee. The time slots are NOT joined here: a log qualifies when it has a
				// slot (in the activity range, if one is given), which `getFilterTimeLogQuery` asks with an EXISTS
				// sub-query (see `requireTimeSlot`). Joined, the slots multiplied every log by its slot count — and
				// by it again when the caller also asked for the `timeSlots` relation.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set up the find options for the query
				query.setFindOptions({
					select: {
						project: {
							id: true,
							name: true,
							imageUrl: true,
							membersCount: true,
							color: true
						},
						...(slotActivityOnly ? { timeSlots: { id: true, overall: true, duration: true } } : {}),
						task: TimeLogService.TASK_SELECT_FIELDS,
						organizationContact: {
							id: true,
							name: true,
							imageUrl: true
						},
						employee: {
							id: true,
							isAway: true,
							isOnline: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								imageUrl: true
							}
						}
					},
					relations: parseFindOptionsRelations([...relations]),
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC',
						// On a page, the id breaks ties so that no log repeats or goes missing between pages
						...(page ? { id: 'ASC' as const } : {})
					},
					...(page ? { skip: page.offset, take: page.limit } : {})
				});

				// Apply filters to the query
				await this.getFilterTimeLogQuery(query, request, {
					listsEntries: true,
					listsSlotless: request.includeSlotless === true
				});

				const timeLogs = await query.getMany();
				if (readsTags) {
					await loadTimeLogTags(this.typeOrmRepository.manager, timeLogs);
				}
				return timeLogs;
			}
		}
	}

	/**
	 * The days a report covers and the time zone its rows are grouped by, resolved together.
	 *
	 * They have to come from one and the same zone: the day list is what the response is keyed by, so a
	 * grouping key built in another zone lands in a bucket nobody reads. A request that names no zone falls
	 * back to the server zone rather than formatting an undefined moment.
	 *
	 * @param request The report input.
	 * @returns The day list and the zone that produced it.
	 */
	private reportDateRange(request: IGetTimeLogReportInput): { days: string[]; timeZone: string } {
		const timeZone = resolveTimeZone(request.timeZone);
		return { days: getDaysBetweenDates(request.startDate, request.endDate, timeZone), timeZone };
	}

	/**
	 * Fetches time logs for a weekly report based on the provided input.
	 * @param request The input parameters for fetching time logs.
	 * @returns A Promise that resolves to an array of weekly report data.
	 */
	async getWeeklyReport(request: IGetTimeLogReportInput) {
		let logs: ITimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request);
				const items = await this.mikroOrmRepository.find(where, {
					// The organization brings its default billing rate, which prices the week of a member without a rate
					populate: ['employee', 'employee.user', 'timeSlots', 'organization'] as any[],
					orderBy: { startedAt: 'ASC' as any }
				});
				logs = items.map((e) => this.serialize(e)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder('time_log');

				// Inner join with the employee. The slots are not joined: joined onto the logs they multiplied every log into
				// one row per slot (and, where the slots were also loaded as a relation, per slot squared), tens of
				// thousands of wide rows for a month; `getFilterTimeLogQuery` requires a slot in the activity range with
				// an EXISTS sub-query instead, which answers the same set of logs.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set find options for the query
				query.setFindOptions({
					select: {
						// Selected fields for the result
						id: true,
						employeeId: true,
						startedAt: true,
						stoppedAt: true,
						// The rate each log stores prices its time (see time-log-pricing.ts)
						billRateValue: true,
						billRateCurrency: true,
						ratesStored: true,
						employee: {
							id: true,
							userId: true,
							isAway: true,
							isOnline: true,
							// The rate a log that stores none is priced at, as the owed-amount report reads it
							billRateValue: true,
							billRateCurrency: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								imageUrl: true
							}
						},
						// The default billing rate, which prices the week of a member without a rate, and its currency
						organization: {
							id: true,
							currency: true,
							defaultBillRateValue: true,
							defaultBillRateCurrency: true
						}
					},
					relations: {
						// Related entities to be included in the result (the slots' figures are loaded apart, see below)
						employee: {
							user: true
						},
						organization: true
					},
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC'
					}
				});
				// Apply additional conditions to the query based on request filters
				await this.getFilterTimeLogQuery(query, request);

				// Execute the query and retrieve time logs, then the figures of their slots the activity is averaged from
				logs = await query.getMany();
				await this.loadTimeSlotFigures(logs);
				break;
			}
		}

		// Each log of the week states the tags its entry is filed under, as the daily report's rows do
		// (ever-co/ever-gauzy#12029)
		await loadTimeLogTags(this.typeOrmRepository.manager, logs);

		// The days the report covers, and the zone its rows are grouped by
		const { days, timeZone } = this.reportDateRange(request);

		// A rate that states no currency is in the organization's, as the report page shows it; read only when needed
		const organizationCurrency = await this.findCurrencyForRatesWithoutOne(logs, request.organizationId);

		// The organization's default billing rate, read with the logs: it prices the week of a member without a rate
		const defaultRate = defaultBillRateOf(logs.find((log) => log.organization)?.organization);

		// The organization was read for its default only: the logs are answered without it (MikroORM populates it whole)
		for (const log of logs) {
			delete log.organization;
		}

		// Process weekly logs using lodash and Moment.js
		const weeklyLogs = chain(logs)
			.groupBy('employeeId')
			.map((logs: ITimeLog[]) => {
				// Calculate average duration for specific employee.
				const weeklyDuration = calculateAverage(pluck(logs, 'duration'));

				// Calculate average weekly activity for specific employee.
				const weeklyActivity = calculateAverageActivity(chain(logs).pluck('timeSlots').flatten(true).value());

				const byDate = chain(logs)
					.groupBy((log: ITimeLog) => moment.utc(log.startedAt).tz(timeZone).format('YYYY-MM-DD'))
					.mapObject((logs: ITimeLog[]) => {
						// Calculate average duration of the employee for specific date range.
						const sum = calculateAverage(pluck(logs, 'duration'));
						return { sum, logs };
					})
					.value();

				// Retrieve employee details
				const employee = logs.length > 0 ? logs[0].employee : null;

				const dates: Record<string, any> = {};
				days.forEach((date) => {
					dates[date] = byDate[date] || 0;
				});

				// What the week's time costs, each log at the billing rate it stores (the organization's default for a
				// member without a rate), one amount per currency; `spent` and `currency` state it while it is in one
				// currency, as before, and are null without any rate
				const spentByCurrency = amountsOf(logs, (log) => billedRateOf(log, organizationCurrency, defaultRate));
				const isInOneCurrency = spentByCurrency.length === 1;
				let spent: number | null = null;
				let currency: string | null = null;
				if (isInOneCurrency) {
					spent = spentByCurrency[0].amount;
					currency = spentByCurrency[0].currency || null;
				}

				// Return the processed weekly logs data
				return {
					employee,
					dates,
					sum: weeklyDuration || null,
					activity: parseFloat(parseFloat(weeklyActivity + '').toFixed(2)),
					spent,
					currency,
					spentByCurrency
				};
			})
			.value();

		return weeklyLogs;
	}

	/**
	 * Whether an employee has a bill rate but states no currency for it.
	 *
	 * @param employee - The employee, as a report loaded it.
	 */
	private hasRateWithoutCurrency(rate: PricedRate): boolean {
		return !rate.currency && Number(rate.rate) > 0;
	}

	/**
	 * The currency of the rates that state none: the organization's, read only when the billing rate that prices
	 * some log states none.
	 *
	 * @param logs - The logs a report prices, each with the rate it stores and its employee.
	 * @param organizationId - The organization the report is about.
	 * @returns The currency, or null when no rate needs one or the organization states none.
	 */
	private async findCurrencyForRatesWithoutOne(
		logs: ITimeLog[],
		organizationId: ID | undefined
	): Promise<string | null> {
		const needsIt = logs.some((log) => this.hasRateWithoutCurrency(billingRateOfLog(log)));
		if (!needsIt) {
			return null;
		}
		return await this.findOrganizationCurrency(organizationId);
	}

	/**
	 * What the owed-amount report and its chart owe for an employee's day: one line per currency, each log at the
	 * rate it stores, the time of one rate priced once, in exact decimals, as the weekly report prices a week (see
	 * `owedLinesOf`). An employee without a rate is owed nothing, which both surfaces declare as a number.
	 *
	 * @param logs - The employee's logs of the day.
	 * @param owedAt - What each log's time is owed at.
	 */
	private owedLinesOfDay(
		logs: ITimeLog[],
		owedAt: (log: ITimeLog) => OwedLogRate
	): Array<{
		employee: IEmployee | null;
		amount: number;
		duration: number;
		rateSource: OwedRateSource;
		currency: string | null;
	}> {
		const employee = logs[0]?.employee ?? null;
		return owedLinesOf(logs, owedAt).map((line) => ({
			employee,
			amount: line.amount,
			duration: line.duration,
			rateSource: line.rateSource,
			currency: line.currency
		}));
	}

	/**
	 * What the time of each log is owed at: the pay rate the log stores once a rate editor set one, else the billing
	 * rate it stores; a log that stores no rate, the employee's current rates, as before rates were stored on time
	 * logs. A pay rate is read only for the employees whose pay rate the caller may read: an amount over a duration
	 * would otherwise tell a manager a teammate's pay rate, so the others' time is priced at their billing rate.
	 *
	 * @param logs - The logs the report prices, each with its employee.
	 * @param organizationId - The organization the report is about.
	 */
	private async owedRatesOf(logs: ITimeLog[], organizationId?: ID): Promise<(log: ITimeLog) => OwedLogRate> {
		const storedPayRates = await this.findStoredPayRatesOf(logs);
		const logsWithoutRates = logs.filter((log) => !storesRates(log));
		const livePayRates = await this.findPayRatesOf(logsWithoutRates, organizationId);
		const owedAt = (log: ITimeLog, organizationCurrency: string | null) =>
			owedRateOfLog(log, storedPayRates.get(log.id), livePayRates.get(log.employeeId), organizationCurrency);

		// A rate that states no currency is in the organization's, read only when some rate needs it
		const needsOrganizationCurrency = logs.some((log) => this.needsOrganizationCurrency(owedAt(log, null)));
		let organizationCurrency: string | null = null;
		if (needsOrganizationCurrency) {
			organizationCurrency = await this.findOrganizationCurrency(organizationId);
		}
		return (log: ITimeLog) => owedAt(log, organizationCurrency);
	}

	/** Whether an owed rate is in the organization's currency: a set pay rate, or a billing rate above zero, naming none. */
	private needsOrganizationCurrency(owed: OwedLogRate): boolean {
		if (owed.currency) {
			return false;
		}
		if (owed.rateSource === 'pay') {
			return isPayRateSet(owed.rate);
		}
		return Number(owed.rate) > 0;
	}

	/**
	 * The pay rates the given logs store, for the logs that store their rates and whose employee's pay rate the caller
	 * may read (their own, or anyone's for a holder of ORG_EMPLOYEES_EDIT). Read by name: no generic read selects them.
	 */
	private async findStoredPayRatesOf(logs: ITimeLog[]): Promise<Map<ID, ITimeLogStoredRates>> {
		const tenantId = RequestContext.currentTenantId();
		const readableLogs = logs.filter((log) => storesRates(log) && mayReadPayRateOf(log.employeeId));
		const hasNothingToRead = !tenantId || readableLogs.length === 0;
		if (hasNothingToRead) {
			return new Map();
		}
		const timeLogIds = readableLogs.map((log) => log.id);
		return await findStoredRatesOf(this.typeOrmRepository.manager, timeLogIds, tenantId);
	}

	/**
	 * The pay rates a rate editor set for the employees whose logs a report prices, by employee id: only the ones the
	 * caller may read (their own, or anyone's for a holder of ORG_EMPLOYEES_EDIT). An amount over a duration would
	 * otherwise tell a manager a teammate's pay rate, so the others' time is priced at their billing rate.
	 */
	private async findPayRatesOf(logs: ITimeLog[], organizationId?: ID): Promise<Map<ID, StoredPayRate>> {
		const payRates = new Map<ID, StoredPayRate>();
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return payRates;
		}
		const loggedEmployeeIds = logs.map((log) => log.employeeId);
		const knownEmployeeIds = loggedEmployeeIds.filter(Boolean);
		const readableEmployeeIds = knownEmployeeIds.filter((employeeId) => mayReadPayRateOf(employeeId));
		const employeeIds = Array.from(new Set(readableEmployeeIds));
		const rows = await findStoredPayRates(this.typeOrmRepository.manager, employeeIds, tenantId, organizationId);
		for (const row of rows) {
			if (isPayRateSet(row.payRateValue)) {
				payRates.set(row.id, row);
			}
		}
		return payRates;
	}

	/**
	 * The currency of an organization of the current tenant.
	 *
	 * @param organizationId - The organization.
	 * @returns Its currency, or null when it is not set or there is no organization to read.
	 */
	private async findOrganizationCurrency(organizationId: ID | undefined): Promise<string | null> {
		const organization = await this.findOrganizationPricing(organizationId, RequestContext.currentTenantId());
		return organization?.currency || null;
	}

	/**
	 * The organization's default billing rate, which prices the time of a member without a rate of their own.
	 *
	 * @param organizationId - The organization.
	 * @param tenantId - The tenant it belongs to.
	 * @returns The default with its currency, or null when the organization sets none or there is none to read.
	 */
	private async findDefaultBillRate(
		organizationId: ID | undefined,
		tenantId: ID | undefined
	): Promise<DefaultBillRate | null> {
		const organization = await this.findOrganizationPricing(organizationId, tenantId);
		return defaultBillRateOf(organization);
	}

	/**
	 * What prices an organization's amounts: its currency and its default billing rate.
	 *
	 * @param organizationId - The organization.
	 * @param tenantId - The tenant it belongs to.
	 * @returns Those columns, or null when there is no organization to read.
	 */
	private async findOrganizationPricing(
		organizationId: ID | undefined,
		tenantId: ID | undefined
	): Promise<Pick<IOrganization, 'currency' | 'defaultBillRateValue' | 'defaultBillRateCurrency'> | null> {
		if (!organizationId || !tenantId) {
			return null;
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmRepository
					.getEntityManager()
					.findOne(Organization, { id: organizationId, tenantId });
			case MultiORMEnum.TypeORM:
			default:
				return await this.typeOrmRepository.manager.findOne(Organization, {
					where: { id: organizationId, tenantId },
					select: { id: true, currency: true, defaultBillRateValue: true, defaultBillRateCurrency: true }
				});
		}
	}

	/**
	 * Fetches daily time logs for chart reports based on the provided input.
	 * @param request The input parameters for fetching daily time logs.
	 * @returns An array of daily time log chart reports.
	 */
	async getDailyReportCharts(request: IGetTimeLogReportInput) {
		let logs: ITimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request, { listsEntries: true });
				const items = await this.mikroOrmRepository.find(where, {
					populate: ['employee', 'timeSlots'] as any[],
					orderBy: { startedAt: 'ASC' as any }
				});
				logs = items.map((e) => this.serialize(e)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder('time_log');

				// Inner join with the employee. The slots are not joined: joined onto the logs they multiplied every log into
				// one row per slot (and, where the slots were also loaded as a relation, per slot squared), tens of
				// thousands of wide rows for a month; `getFilterTimeLogQuery` requires a slot in the activity range with
				// an EXISTS sub-query instead, which answers the same set of logs.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set find options for the query
				query.setFindOptions({
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC'
					}
				});
				// Apply additional conditions to the query based on request filters
				await this.getFilterTimeLogQuery(query, request, { listsEntries: true });

				// Execute the query and retrieve time logs
				logs = await query.getMany();
				break;
			}
		}

		// The days the report covers, and the zone its rows are grouped by
		const { days, timeZone } = this.reportDateRange(request);

		// A BREAK figure joins the day only when the period holds a break, so a read without breaks answers as before
		const hasBreaks = logs.some((log) => isBreak(log));

		// Group time logs by date and calculate tracked, manual, idle, and resumed durations
		const byDate = chain(logs)
			.groupBy((log: ITimeLog) => moment.utc(log.startedAt).tz(timeZone).format('YYYY-MM-DD'))
			.mapObject((logs: ITimeLog[], date) => {
				const tracked = calculateDuration(logs, TimeLogType.TRACKED); //
				const manual = calculateDuration(logs, TimeLogType.MANUAL); //
				const ideal = calculateDuration(logs, TimeLogType.IDLE); //
				const resumed = calculateDuration(logs, TimeLogType.RESUMED); //

				const value: Record<string, number> = {
					[TimeLogType.TRACKED]: parseFloat((tracked / 3600).toFixed(1)),
					[TimeLogType.MANUAL]: parseFloat((manual / 3600).toFixed(1)),
					[TimeLogType.IDLE]: parseFloat((ideal / 3600).toFixed(1)),
					[TimeLogType.RESUMED]: parseFloat((resumed / 3600).toFixed(1))
				};
				if (hasBreaks) {
					value[TimeLogType.BREAK] = parseFloat((calculateDuration(logs, TimeLogType.BREAK) / 3600).toFixed(1));
				}
				return { date, value };
			})
			.value();

		// Map the calculated values to each date, ensuring no missing dates
		const dates = days.map((date) => {
			return (
				byDate[date] || {
					date,
					value: {
						[TimeLogType.TRACKED]: 0,
						[TimeLogType.MANUAL]: 0,
						[TimeLogType.IDLE]: 0,
						[TimeLogType.RESUMED]: 0,
						...(hasBreaks && { [TimeLogType.BREAK]: 0 })
					}
				}
			);
		});

		// Return the array of daily time log chart reports
		return dates;
	}

	/**
	 * Retrieves a daily time logs report based on the provided input parameters.
	 * @param request - Input parameters for querying the daily time logs report.
	 * @returns A report containing time logs grouped by specified filters.
	 */
	async getDailyReport(request: IGetTimeLogReportInput) {
		// Extract timezone from the request
		const { timeZone } = request;
		const statesTeam = request.includeTimeWithoutTeam === true;
		// Each row then states the client rates its log keeps, for a caller who may read them
		const statesClientRates = request.withClientRates === true;
		if (statesClientRates) {
			await assertMayReadClientRates(this.typeOrmRepository.manager, request);
		}

		let logs: ITimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request);
				const items = await this.mikroOrmRepository.find(where, {
					populate: [
						'employee',
						'employee.user',
						'timeSlots',
						'project',
						'project.organizationContact',
						'task',
						'task.taskStatus',
						'organizationContact'
					] as any[],
					orderBy: { startedAt: 'ASC' as any }
				});
				logs = items.map((e) => this.serialize(e)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder('time_log');

				// Inner join with the employee. The slots are not joined: joined onto the logs they multiplied every log into
				// one row per slot (and, where the slots were also loaded as a relation, per slot squared), tens of
				// thousands of wide rows for a month; `getFilterTimeLogQuery` requires a slot in the activity range with
				// an EXISTS sub-query instead, which answers the same set of logs.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set find options for the query
				query.setFindOptions({
					select: {
						// Selected fields for the result
						id: true,
						employeeId: true,
						startedAt: true,
						stoppedAt: true,
						description: true,
						projectId: true,
						taskId: true,
						organizationContactId: true,
						organizationTeamId: statesTeam,
						// Each row states the billing rate that prices its entry (see time-log-pricing.ts)
						billRateValue: true,
						billRateCurrency: true,
						ratesStored: true,
						project: {
							id: true,
							name: true,
							imageUrl: true,
							membersCount: true,
							organizationContact: {
								id: true,
								name: true,
								imageUrl: true
							}
						},
						task: TimeLogService.TASK_SELECT_FIELDS,
						organizationContact: {
							id: true,
							name: true,
							imageUrl: true
						},
						employee: {
							id: true,
							userId: true,
							isAway: true,
							isOnline: true,
							// The rate a row of a log that stores none states, as the weekly report reads it
							billRateValue: true,
							billRateCurrency: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								imageUrl: true
							}
						}
					},
					relations: {
						// Related entities to be included in the result
						project: { organizationContact: true },
						task: { taskStatus: true },
						organizationContact: true,
						employee: { user: true }
					},
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC'
					}
				});
				// Apply additional conditions to the query based on request filters
				await this.getFilterTimeLogQuery(query, request);

				// Execute the query and retrieve time logs, then the figures of their slots the activity is averaged from
				logs = await query.getMany();
				await this.loadTimeSlotFigures(logs);
				break;
			}
		}
		if (statesClientRates) {
			await withKeptClientRates(this.typeOrmRepository.manager, logs, RequestContext.currentTenantId());
		}

		// Each row states the tags its entry is filed under (ever-co/ever-gauzy#12029)
		await loadTimeLogTags(this.typeOrmRepository.manager, logs);

		// Group time logs based on the specified 'groupBy' filter
		let dailyLogs: any;
		switch (request.groupBy) {
			case ReportGroupFilterEnum.employee:
				dailyLogs = await this.commandBus.execute(
					new GetTimeLogGroupByEmployeeCommand(logs, timeZone, statesTeam)
				);
				break;
			case ReportGroupFilterEnum.project:
				dailyLogs = await this.commandBus.execute(
					new GetTimeLogGroupByProjectCommand(logs, timeZone, statesTeam)
				);
				break;
			case ReportGroupFilterEnum.client:
				dailyLogs = await this.commandBus.execute(
					new GetTimeLogGroupByClientCommand(logs, timeZone, statesTeam)
				);
				break;
			default:
				dailyLogs = await this.commandBus.execute(new GetTimeLogGroupByDateCommand(logs, timeZone, statesTeam));
				break;
		}

		// Return the generated daily time logs report
		return dailyLogs;
	}

	/**
	 * Fetches an owed amount report based on the provided input.
	 * @param request The input parameters for fetching the owed amount report.
	 * @returns A Promise that resolves to an array of owed amount report data.
	 */
	async getOwedAmountReport(request: IGetTimeLogReportInput): Promise<IAmountOwedReport[]> {
		// The zone the rows are grouped by; a request without one would format an undefined moment
		const timeZone = resolveTimeZone(request.timeZone);

		let timeLogs: ITimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request);
				const items = await this.mikroOrmRepository.find(where, {
					populate: ['employee', 'employee.user'] as any[],
					orderBy: { startedAt: 'ASC' as any }
				});
				timeLogs = items.map((e) => this.serialize(e)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder('time_log');

				// Inner join with the employee. The slots are not joined: joined onto the logs they multiplied every log into
				// one row per slot (and, where the slots were also loaded as a relation, per slot squared), tens of
				// thousands of wide rows for a month; `getFilterTimeLogQuery` requires a slot in the activity range with
				// an EXISTS sub-query instead, which answers the same set of logs.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set up the find options for the query
				query.setFindOptions({
					select: {
						employee: {
							id: true,
							userId: true,
							isAway: true,
							isOnline: true,
							billRateValue: true,
							// The currency the amounts grid prints the amount in
							billRateCurrency: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								imageUrl: true
							}
						}
					},
					relations: {
						// Related entities to be included in the result
						employee: {
							user: true
						}
					},
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC'
					}
				});

				// Apply additional conditions to the query based on request filters
				await this.getFilterTimeLogQuery(query, request);

				// Execute the query and retrieve time logs
				timeLogs = await query.getMany();
				break;
			}
		}

		// What each log is owed at: the rate it stores, a rate that states no currency in the organization's
		const owedAt = await this.owedRatesOf(timeLogs, request.organizationId);

		const dailyLogs: any = chain(timeLogs)
			.groupBy((log) => moment.utc(log.startedAt).tz(timeZone).format('YYYY-MM-DD'))
			.map((byDateLogs: ITimeLog[], date: string) => {
				// One line per employee, or one per currency when the rates of their day are in several
				const byEmployee = chain(byDateLogs)
					.groupBy('employeeId')
					.map((byEmployeeLogs: ITimeLog[]) => this.owedLinesOfDay(byEmployeeLogs, owedAt))
					.flatten(true)
					.value();

				return {
					date,
					employees: byEmployee
				};
			})
			.value();

		return dailyLogs;
	}

	/**
	 * Fetches owed amount report data for charts based on the provided input.
	 * @param request The input parameters for fetching owed amount report charts.
	 * @returns An array of owed amount report chart data.
	 */
	async getOwedAmountReportCharts(request: IGetTimeLogReportInput) {
		let timeLogs: ITimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request);
				const items = await this.mikroOrmRepository.find(where, {
					populate: ['employee', 'employee.user'] as any[],
					orderBy: { startedAt: 'ASC' as any }
				});
				timeLogs = items.map((e) => this.serialize(e)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Step 1: Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder('time_log');

				// Inner join with the employee. The slots are not joined: joined onto the logs they multiplied every log into
				// one row per slot (and, where the slots were also loaded as a relation, per slot squared), tens of
				// thousands of wide rows for a month; `getFilterTimeLogQuery` requires a slot in the activity range with
				// an EXISTS sub-query instead, which answers the same set of logs.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set find options for the query
				query.setFindOptions({
					select: {
						// Selected fields for the result
						employee: {
							id: true,
							billRateValue: true,
							// The currency sets the decimals the amount is rounded to
							billRateCurrency: true,
							userId: true,
							isAway: true,
							isOnline: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								imageUrl: true
							}
						}
					},
					relations: {
						employee: {
							user: true
						}
					},
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC'
					}
				});
				// Apply additional conditions to the query based on request filters
				await this.getFilterTimeLogQuery(query, request);

				// Execute the query and retrieve time logs
				timeLogs = await query.getMany();
				break;
			}
		}

		// The days the report covers, and the zone its rows are grouped by
		const { days, timeZone } = this.reportDateRange(request);

		// What each log is owed at, as on the owed-amount report
		const owedAt = await this.owedRatesOf(timeLogs, request.organizationId);

		const byDate: any = chain(timeLogs)
			.groupBy((log: ITimeLog) => moment.utc(log.startedAt).tz(timeZone).format('YYYY-MM-DD'))
			.mapObject((byDateLogs: ITimeLog[], date) => {
				const byEmployee = chain(byDateLogs)
					.groupBy('employeeId')
					.map((byEmployeeLogs: ITimeLog[]) => this.owedLinesOfDay(byEmployeeLogs, owedAt))
					.flatten(true)
					.value();

				// The total owed for all employees on a specific date, added exactly: as doubles, 1.1 + 2.2 is
				// 3.3000000000000003
				const value = byEmployee.reduce((total: number, item: any) => {
					return Number(addDecimalStrings(total, item.amount));
				}, 0);

				// The same total per currency: `value` adds every amount as it always did, whatever its currency
				const valueByCurrency = totalsByCurrencyOf(byEmployee);

				return { date, value, valueByCurrency };
			})
			.value();

		// Map the result to an array of owed amount report chart data
		const dates = days.map((date) => ({
			date,
			value: byDate[date]?.value || 0,
			valueByCurrency: byDate[date]?.valueByCurrency ?? []
		}));

		// Return the array of owed amount report chart data
		return dates;
	}

	/**
	 * It retrieves time log data, processes it, and calculates time limits for each employee based on the specified duration (day, month, etc.).
	 * @param request - An object containing input parameters for the time limit report.
	 * @returns An array of ITimeLimitReport containing information about time limits and durations for each date and employee.
	 */
	async getTimeLimit(request: IGetTimeLimitReportInput) {
		// Set a default duration ('day') if not provided in the request.
		if (!request.duration) {
			request.duration = 'day';
		}

		let timeLogs: ITimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where = await this.buildMikroOrmTimeLogWhere(request);
				const items = await this.mikroOrmRepository.find(where, {
					populate: ['employee', 'employee.user'] as any[],
					orderBy: { startedAt: 'ASC' as any }
				});
				timeLogs = items.map((e) => this.serialize(e)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the TimeLog entity
				const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

				// Inner join with the employee. The slots are not joined: joined onto the logs they multiplied every log into
				// one row per slot (and, where the slots were also loaded as a relation, per slot squared), tens of
				// thousands of wide rows for a month; `getFilterTimeLogQuery` requires a slot in the activity range with
				// an EXISTS sub-query instead, which answers the same set of logs.
				query.innerJoin(`${query.alias}.employee`, 'employee');

				// Set find options for the query
				query.setFindOptions({
					select: {
						// Specify the fields to be selected in the query result.
						employee: {
							id: true,
							reWeeklyLimit: true,
							userId: true,
							isOnline: true,
							isAway: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								imageUrl: true
							}
						}
					},
					relations: {
						employee: {
							user: true
						}
					},
					order: {
						// Order results by the 'startedAt' field in ascending order
						startedAt: 'ASC'
					}
				});
				// Apply additional conditions to the query based on request filters
				await this.getFilterTimeLogQuery(query, request);

				// Execute the query and retrieve time logs
				timeLogs = await query.getMany();
				break;
			}
		}

		// The days the report covers, and the zone its rows are grouped by
		const { days, timeZone } = this.reportDateRange(request);

		// Process time log data and calculate time limits for each employee and date
		const byDate: any = chain(timeLogs)
			.groupBy((log) => moment.utc(log.startedAt).tz(timeZone).startOf(request.duration).format('YYYY-MM-DD'))
			.mapObject((byDateLogs: ITimeLog[], date) => {
				const byEmployee = chain(byDateLogs)
					.groupBy('employeeId')
					.map((byEmployeeLogs: ITimeLog[]) => {
						// Calculate average duration for specific employee.
						const durationSum = calculateAverage(pluck(byEmployeeLogs, 'duration'));

						// Retrieve employee details
						const employee = byEmployeeLogs.length > 0 ? byEmployeeLogs[0].employee : null;

						let limit = employee ? employee.reWeeklyLimit * 60 * 60 : 0;

						// Define a mapping object for duration multipliers
						const multipliers = {
							day: 1 / 5,
							month: 4
						};

						// Check if the requested duration is in the mapping object
						if (request.duration in multipliers) {
							const durationMultiplier = multipliers[request.duration];

							// Update the limit using the corresponding multiplier
							limit *= durationMultiplier;
						}

						// Calculate duration percentage, handling the case where limit is 0
						const durationPercentage = limit !== 0 ? (durationSum * 100) / limit : 0;

						return {
							employee,
							duration: durationSum,
							durationPercentage: Number.isFinite(durationPercentage) ? durationPercentage.toFixed(2) : 0,
							limit
						};
					})
					.value();

				return { date, employees: byEmployee };
			})
			.value();

		// Create an array of ITimeLimitReport for each date.
		const dates = days.map((date) => (byDate[date] ? byDate[date] : { date, employees: [] }));

		// Return the final result as an array of ITimeLimitReport.
		return dates as ITimeLimitReport[];
	}

	/**
	 * Fetches project budget limit report data based on the provided input.
	 * @param request The input parameters for fetching project budget limit report data.
	 * @returns An array of project budget limit report data.
	 */
	async getProjectBudgetLimit(request: IGetTimeLogReportInput) {
		const { organizationId, employeeIds = [], projectIds = [], startDate, endDate } = request;
		const tenantId = RequestContext.currentTenantId() || request.tenantId;

		let organizationProjects: IOrganizationProject[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				organizationProjects = await this.getMikroOrmBudgetTargets(
					{
						table: 'organization_project',
						timeLogKey: 'projectId',
						columns: ['id', 'name', 'budget', 'budgetType', 'imageUrl', 'membersCount', 'currency', 'color']
					},
					{ tenantId, organizationId, employeeIds, projectIds, startDate, endDate }
				);
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Step 1: Create a query builder for the OrganizationProject entity
				const query = this.typeOrmOrganizationProjectRepository.createQueryBuilder('organization_project');

				// The project's columns the report answers. Set before the joins below: find options replace the
				// selection, so a join selected before them would be joined and not loaded.
				query.setFindOptions({
					select: {
						id: true,
						name: true,
						budget: true,
						budgetType: true,
						imageUrl: true,
						membersCount: true,
						currency: true,
						color: true
					}
				});

				// Its time logs with their employee: joined once, filtered by the conditions below, and selected, so
				// the logs loaded, which Spent adds up, are exactly the logs the request selects. Asked for as a
				// find-options relation (`relations: { timeLogs: ... }`), TypeORM joined the logs a second time, apart
				// from this filtered join: the conditions only decided which projects are listed, and Spent covered
				// every live log of each, whatever the range, the type or the employee.
				query.innerJoinAndSelect(`${query.alias}.timeLogs`, 'timeLogs');
				query.innerJoinAndSelect(`timeLogs.employee`, 'employee');

				query.andWhere(
					new Brackets((qb: WhereExpressionBuilder) => {
						qb.andWhere(p(`"${query.alias}"."organizationId" =:organizationId`), {
							organizationId
						});
						qb.andWhere(p(`"${query.alias}"."tenantId" =:tenantId`), {
							tenantId
						});
					})
				);
				query.andWhere(
					new Brackets((qb: WhereExpressionBuilder) => {
						qb.andWhere(p(`"employee"."organizationId" =:organizationId`), {
							organizationId
						});
						qb.andWhere(p(`"employee"."tenantId" =:tenantId`), {
							tenantId
						});
						if (isNotEmpty(employeeIds)) {
							qb.andWhere(p(`"employee"."id" IN (:...employeeIds)`), {
								employeeIds
							});
						}
					})
				);
				query.andWhere(
					new Brackets((qb: WhereExpressionBuilder) => {
						qb.andWhere(p(`"timeLogs"."organizationId" =:organizationId`), {
							organizationId
						});
						qb.andWhere(p(`"timeLogs"."tenantId" =:tenantId`), { tenantId });

						// Date range condition
						const { start, end } = getDateRangeFormat(moment.utc(startDate), moment.utc(endDate));
						qb.andWhere(p(`"timeLogs"."startedAt" >= :startDate AND "timeLogs"."startedAt" < :endDate`), {
							startDate: start,
							endDate: end
						});
						// A break is never spent time (#11920)
						qb.andWhere(p(`"timeLogs"."logType" <> :breakType`), { breakType: TimeLogType.BREAK });

						if (isNotEmpty(employeeIds)) {
							qb.andWhere(p(`"timeLogs"."employeeId" IN (:...employeeIds)`), {
								employeeIds
							});
						}
						if (isNotEmpty(projectIds)) {
							qb.andWhere(p(`"timeLogs"."projectId" IN (:...projectIds)`), {
								projectIds
							});
						}
					})
				);

				// Execute the query and retrieve organization projects
				organizationProjects = await query.getMany();
				break;
			}
		}

		// The organization's default billing rate prices a cost budget's time of a member without a rate; read only then
		let defaultRate: DefaultBillRate | null = null;
		const needsDefaultRate = budgetLogsNeedDefaultRate(organizationProjects, OrganizationProjectBudgetTypeEnum.HOURS);
		if (needsDefaultRate) {
			defaultRate = await this.findDefaultBillRate(organizationId, tenantId);
		}

		const projects = organizationProjects.map(
			(organizationProject: IOrganizationProject): IProjectBudgetLimitReport => {
				const { budgetType, timeLogs = [] } = organizationProject;
				const budget = organizationProject.budget || 0;

				let spent = 0;
				let spentPercentage = 0;
				let remainingBudget = 0;

				if (budgetType == OrganizationProjectBudgetTypeEnum.HOURS) {
					spent = timeLogs.reduce(
						(totalDuration: number, log: ITimeLog) => totalDuration + log.duration / 3600,
						0
					);
				} else {
					spent = timeLogs.reduce(
						(totalAmount: number, log: ITimeLog) => totalAmount + budgetCostOf(log, defaultRate),
						0
					);
				}

				spentPercentage = (spent * 100) / budget;
				remainingBudget = Math.max(budget - spent, 0);

				// Remove timeLogs property from the organizationProject object
				const { timeLogs: _, ...projectWithoutTimeLogs } = organizationProject;

				return {
					project: projectWithoutTimeLogs,
					budgetType,
					budget,
					spent: parseFloat(spent.toFixed(2)),
					remainingBudget: Number.isFinite(remainingBudget) ? parseFloat(remainingBudget.toFixed(2)) : 0,
					spentPercentage: Number.isFinite(spentPercentage) ? parseFloat(spentPercentage.toFixed(2)) : 0
				};
			}
		);

		return projects;
	}

	/**
	 * MikroORM side of the project / client budget reports: the budget targets (projects or contacts) that
	 * have time logged in the range, each with those time logs and the employee bill rate.
	 *
	 * Raw knex bypasses MikroORM's soft-delete filter, so every table read excludes soft-deleted rows itself,
	 * as TypeORM's query builder does in the other branch.
	 */
	private async getMikroOrmBudgetTargets(
		target: { table: string; timeLogKey: string; columns: string[] },
		filters: {
			tenantId: string;
			organizationId: string;
			employeeIds: string[];
			projectIds: string[];
			startDate: Date | string;
			endDate: Date | string;
		}
	): Promise<any[]> {
		const { table, timeLogKey, columns } = target;
		const { tenantId, organizationId, employeeIds, projectIds, startDate, endDate } = filters;
		const knex = (this.mikroOrmTimeLogRepository as any).getKnex();
		const { start, end } = getDateRangeFormat(moment.utc(startDate), moment.utc(endDate));

		// Time logs of the tenant / organization in the range, from non-deleted employees
		const scopeTimeLogs = (query: any) => {
			query = query
				.where('time_log.tenantId', tenantId)
				.andWhere('time_log.organizationId', organizationId)
				.andWhere('time_log.startedAt', '>=', start)
				.andWhere('time_log.startedAt', '<', end)
				// A break is never spent time (#11920)
				.andWhere('time_log.logType', '<>', TimeLogType.BREAK)
				.whereNull('time_log.deletedAt')
				.whereNull('employee.deletedAt');
			if (isNotEmpty(employeeIds)) query = query.whereIn('time_log.employeeId', employeeIds);
			if (isNotEmpty(projectIds)) query = query.whereIn('time_log.projectId', projectIds);
			return query;
		};

		// Step 1: Distinct targets with matching time logs
		const matched = await scopeTimeLogs(
			knex(table)
				.innerJoin('time_log', `${table}.id`, `time_log.${timeLogKey}`)
				.innerJoin('employee', 'time_log.employeeId', 'employee.id')
				.select(`${table}.id as id`)
				.andWhere(`${table}.tenantId`, tenantId)
				.andWhere(`${table}.organizationId`, organizationId)
				.andWhere('employee.tenantId', tenantId)
				.andWhere('employee.organizationId', organizationId)
				.whereNull(`${table}.deletedAt`)
				.groupBy(`${table}.id`)
		);
		const matchedIds = matched.map((row: any) => row.id);
		if (matchedIds.length === 0) {
			return [];
		}

		// Step 2: Target details
		const rows = await knex(table).select(...columns).whereIn('id', matchedIds).whereNull('deletedAt');

		// Step 3: Their time logs with the employee bill rate
		const timeLogRows = await scopeTimeLogs(
			knex('time_log')
				.innerJoin('employee', 'time_log.employeeId', 'employee.id')
				.select(
					'time_log.id as id',
					'time_log.startedAt as startedAt',
					'time_log.stoppedAt as stoppedAt',
					`time_log.${timeLogKey} as targetId`,
					'time_log.billRateValue as billRateValue',
					'time_log.billRateCurrency as billRateCurrency',
					'time_log.ratesStored as ratesStored',
					'employee.billRateValue as employee_billRateValue'
				)
				.whereIn(`time_log.${timeLogKey}`, matchedIds)
		);

		// Step 4: Attach the time logs to their target
		const timeLogsByTarget: Record<string, any[]> = {};
		for (const row of timeLogRows) {
			const timeLogs = timeLogsByTarget[row.targetId] || [];
			timeLogs.push({
				id: row.id,
				// No column holds a log's duration: the entity works it out when it loads, and this read loads none
				duration: moment.utc(row.stoppedAt || new Date()).diff(moment.utc(row.startedAt), 'seconds'),
				billRateValue: row.billRateValue,
				billRateCurrency: row.billRateCurrency,
				ratesStored: row.ratesStored,
				employee: { billRateValue: row.employee_billRateValue }
			});
			timeLogsByTarget[row.targetId] = timeLogs;
		}
		return rows.map((row: any) => ({ ...row, timeLogs: timeLogsByTarget[row.id] || [] }));
	}

	/**
	 * Calculate client budget limit report for a given organization contact.
	 * @param organizationContact The organization contact for which to calculate the budget limit report.
	 * @returns The client budget limit report.
	 */
	async getClientBudgetLimit(request: IGetTimeLogReportInput) {
		const { organizationId, employeeIds = [], projectIds = [], startDate, endDate } = request;
		const tenantId = RequestContext.currentTenantId();

		let organizationContacts: IOrganizationContact[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				organizationContacts = await this.getMikroOrmBudgetTargets(
					{
						table: 'organization_contact',
						timeLogKey: 'organizationContactId',
						columns: ['id', 'name', 'budget', 'budgetType']
					},
					{ tenantId, organizationId, employeeIds, projectIds, startDate, endDate }
				);
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Step 1: Create a query builder for the OrganizationClient entity
				const query = this.typeOrmOrganizationContactRepository.createQueryBuilder('organization_contact');

				// The client's columns the report answers. Set before the joins below: find options replace the
				// selection, so a join selected before them would be joined and not loaded.
				query.setFindOptions({
					select: {
						id: true,
						name: true,
						budget: true,
						budgetType: true
					}
				});

				// Its time logs with their employee: joined once, filtered by the conditions below, and selected, so
				// the logs loaded, which Spent adds up, are exactly the logs the request selects (see the project
				// budget above: loaded as a find-options relation, they were every live log of each client listed).
				query.innerJoinAndSelect(`${query.alias}.timeLogs`, 'timeLogs');
				query.innerJoinAndSelect(`timeLogs.employee`, 'employee');

				query.andWhere(
					new Brackets((qb: WhereExpressionBuilder) => {
						qb.andWhere(p(`"${query.alias}"."organizationId" =:organizationId`), { organizationId });
						qb.andWhere(p(`"${query.alias}"."tenantId" =:tenantId`), { tenantId });
					})
				);
				query.andWhere(
					new Brackets((qb: WhereExpressionBuilder) => {
						qb.andWhere(p(`"employee"."organizationId" =:organizationId`), { organizationId });
						qb.andWhere(p(`"employee"."tenantId" =:tenantId`), { tenantId });

						if (isNotEmpty(employeeIds)) {
							qb.andWhere(p(`"employee"."id" IN (:...employeeIds)`), { employeeIds });
						}
					})
				);
				query.andWhere(
					new Brackets((qb: WhereExpressionBuilder) => {
						qb.andWhere(p(`"timeLogs"."organizationId" =:organizationId`), { organizationId });
						qb.andWhere(p(`"timeLogs"."tenantId" =:tenantId`), { tenantId });

						const { start, end } = getDateRangeFormat(moment.utc(startDate), moment.utc(endDate));
						qb.andWhere(p(`"timeLogs"."startedAt" >= :startDate AND "timeLogs"."startedAt" < :endDate`), {
							startDate: start,
							endDate: end
						});
						// A break is never spent time (#11920)
						qb.andWhere(p(`"timeLogs"."logType" <> :breakType`), { breakType: TimeLogType.BREAK });

						if (isNotEmpty(employeeIds)) {
							qb.andWhere(p(`"timeLogs"."employeeId" IN (:...employeeIds)`), {
								employeeIds
							});
						}

						if (isNotEmpty(projectIds)) {
							qb.andWhere(p(`"timeLogs"."projectId" IN (:...projectIds)`), {
								projectIds
							});
						}
					})
				);

				// Execute the query and retrieve organization contacts
				organizationContacts = await query.getMany();
				break;
			}
		}

		// The organization's default billing rate prices a cost budget's time of a member without a rate; read only then
		let defaultRate: DefaultBillRate | null = null;
		const needsDefaultRate = budgetLogsNeedDefaultRate(organizationContacts, OrganizationContactBudgetTypeEnum.HOURS);
		if (needsDefaultRate) {
			defaultRate = await this.findDefaultBillRate(organizationId, tenantId);
		}

		const clients = organizationContacts.map(
			(organizationContact: IOrganizationContact): IClientBudgetLimitReport => {
				const { budgetType, timeLogs = [], ...contactWithoutTimeLogs } = organizationContact;
				const budget = organizationContact.budget || 0;

				const spent = timeLogs.reduce((total: number, log: ITimeLog) => {
					const amount =
						budgetType === OrganizationContactBudgetTypeEnum.HOURS
							? total + log.duration / 3600
							: total + budgetCostOf(log, defaultRate);
					return amount;
				}, 0);

				const spentPercentage = (spent * 100) / budget;
				const remainingBudget = Math.max(budget - spent, 0);

				return {
					organizationContact: { ...contactWithoutTimeLogs },
					budgetType,
					budget,
					spent: parseFloat(spent.toFixed(2)),
					remainingBudget: Number.isFinite(remainingBudget) ? parseFloat(remainingBudget.toFixed(2)) : 0,
					spentPercentage: Number.isFinite(spentPercentage) ? parseFloat(spentPercentage.toFixed(2)) : 0
				};
			}
		);

		return clients;
	}

	/**
	 * Modifies the provided query to filter TimeLogs based on the given criteria.
	 * @param query - The query to be modified.
	 * @param request - The criteria for filtering TimeLogs.
	 * @returns The modified query.
	 */
	async getFilterTimeLogQuery(
		query: SelectQueryBuilder<TimeLog>,
		request: IGetTimeLogReportInput,
		options: ITimeLogReadOptions = {}
	) {
		const { organizationId, projectIds = [], teamIds = [], taskIds = [] } = request;
		let { employeeIds = [] } = request;

		const tenantId = RequestContext.currentTenantId();
		const user = RequestContext.currentUser();

		// Check if the current user has the permission to change the selected employee
		const hasChangeSelectedEmployeePermission: boolean = RequestContext.hasPermission(
			PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
		);

		// Determine if the request specifies to retrieve data for the current user only
		const isOnlyMeSelected: boolean = request.onlyMe;

		// Set employeeIds based on permissions and request
		if (user.employeeId && isOnlyMeSelected) {
			// Case 1: User explicitly requests "Only Me"
			employeeIds = [user.employeeId];
		} else if (!hasChangeSelectedEmployeePermission && user.employeeId) {
			// Case 2: User doesn't have global permission → Check if manager of requested employees
			if (isNotEmpty(employeeIds)) {
				// Verify if user can manage ALL requested employees in the specified teams
				const canManageAll = await this._managedEmployeeService.canManageEmployees(employeeIds, teamIds);

				if (!canManageAll) {
					// User is NOT manager of all requested employees → Override with currentEmployeeId
					employeeIds = [user.employeeId];
				}
				// Otherwise → Keep the requested employeeIds (no override)
			} else {
				// No specific employeeIds requested → Override with currentEmployeeId
				employeeIds = [user.employeeId];
			}
		}

		// Fail closed for a caller who may not act for other employees and has no employee record of
		// their own: there is no personal scope to narrow to, and every filter below is optional, so the
		// query would return the whole organization (GHSA-6qvm-3wg4-26w4). The CRUD reads already match
		// nothing in that state (findConditionsWithoutOwnEmployee); these hand-built report queries
		// never reach that hook, so they carry the same rule here.
		if (!hasChangeSelectedEmployeePermission && !user.employeeId) {
			query.andWhere('1 = 0');
			return query;
		}

		// Filters records based on the timesheetId.
		if (isNotEmpty(request.timesheetId)) {
			const { timesheetId } = request;
			query.andWhere(p(`"${query.alias}"."timesheetId" = :timesheetId`), { timesheetId });
		}

		// Filters records based on the date range.
		if (isNotEmpty(request.startDate) && isNotEmpty(request.endDate)) {
			const { start: startDate, end: endDate } = getDateRangeFormat(
				moment.utc(request.startDate || moment().startOf('day')),
				moment.utc(request.endDate || moment().endOf('day'))
			);
			query.andWhere(
				new Brackets((qb) => {
					qb.where(p(`"${query.alias}"."startedAt" >= :startDate`), { startDate });
					qb.andWhere(p(`"${query.alias}"."startedAt" < :endDate`), { endDate });
				})
			);
		}

		// Filter by organization employee IDs if used in the request
		if (isNotEmpty(employeeIds)) {
			query.andWhere(p(`"${query.alias}"."employeeId" IN (:...employeeIds)`), { employeeIds });
		}

		// Filter by organization task IDs if used in the request
		if (isNotEmpty(taskIds)) {
			query.andWhere(p(`"${query.alias}"."taskId" IN (:...taskIds)`), { taskIds });
		}

		// Filter by organization project IDs if used in the request
		if (isNotEmpty(projectIds)) {
			query.andWhere(p(`"${query.alias}"."projectId" IN (:...projectIds)`), { projectIds });
		}

		// Filter by organization team IDs if used in the request
		if (isNotEmpty(teamIds)) {
			const memberIdsWithoutTeam = await this.membersCountedWithoutTeam(request, teamIds);
			this.filterByTeams(query, teamIds, memberIdsWithoutTeam);
		}

		// Filters records based on the overall column, representing the activity level.
		/**
		 * Activity Level should be 0-100%
		 * Convert it into a 10-minute time slot by multiplying by 6
		 */
		const activityRange = isNotEmpty(request.activityLevel)
			? { start: request.activityLevel.start * 6, end: request.activityLevel.end * 6 }
			: undefined;

		// The report queries join the slots (`timeSlots`) to read their activity figures, and are filtered on
		// that join; a query that does not join them is filtered with an EXISTS sub-query instead.
		const joinsTimeSlots = this.joinsTimeSlots(query);

		if (activityRange && joinsTimeSlots) {
			query.andWhere(p(`"timeSlots"."overall" BETWEEN :start AND :end`), activityRange);
		}

		// Filters records based on the source column.
		if (isNotEmpty(request.source)) {
			const { source } = request;
			const condition =
				source instanceof Array
					? p(`"${query.alias}"."source" IN (:...source)`)
					: p(`"${query.alias}"."source" = :source`);

			query.andWhere(condition, { source });
		}

		// Filters records based on the logType column.
		if (isNotEmpty(request.logType)) {
			const { logType } = request;
			const condition =
				logType instanceof Array
					? p(`"${query.alias}"."logType" IN (:...logType)`)
					: p(`"${query.alias}"."logType" = :logType`);

			query.andWhere(condition, { logType });
		}

		// A break is never worked time: a total leaves breaks out (#11920)
		if (this.leavesBreaksOut(request, options)) {
			query.andWhere(p(`"${query.alias}"."logType" <> :breakType`), { breakType: TimeLogType.BREAK });
		}

		// The logs that carry one of the tags asked for, or, with `untagged`, none (ever-co/ever-gauzy#12029)
		const tagCondition = timeLogTagsCondition(`"${query.alias}"."id"`, request);
		if (tagCondition) {
			query.andWhere(tagCondition.condition, tagCondition.parameters);
		}

		/**
		 * Apply a condition to the TypeORM query based on the 'isEdited' property in the request.
		 * If 'isEdited' is true, filter rows where the 'editedAt' column is not null.
		 * If 'isEdited' is false, filter rows where the 'editedAt' column is null.
		 * A key present with no value (GraphQL resolvers pass every optional argument, so an omitted
		 * `isEdited` arrives as `undefined`) applies no filter, so edited logs stay in the report.
		 */
		if ('isEdited' in request && request.isEdited !== undefined && request.isEdited !== null) {
			if (request.isEdited) {
				query.andWhere(p(`"${query.alias}"."editedAt" IS NOT NULL`));
			} else {
				query.andWhere(p(`"${query.alias}"."editedAt" IS NULL`));
			}
		}

		// Opt-in: a report that does not ask keeps counting every log, billable or not, as its clients expect.
		if (request.billableOnly === true) {
			query.andWhere(p(`"${query.alias}"."isBillable" = :isBillable`), { isBillable: true });
		}

		// Opt-in, as above: a read that does not ask keeps counting every log, invoiced or not.
		if (request.notInvoiced === true) {
			query.andWhere(notOnLiveInvoice(`"${query.alias}"."invoiceItemId"`), NOT_ON_LIVE_INVOICE_PARAMETERS);
		}

		query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
		query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
		if (joinsTimeSlots) {
			query.andWhere(p(`"timeSlots"."tenantId" = :tenantId`), { tenantId });
			query.andWhere(p(`"timeSlots"."organizationId" = :organizationId`), { organizationId });
		} else if (!this.listsLogsWithoutSlot(options, activityRange)) {
			this.requireTimeSlot(query, { tenantId, organizationId, ...activityRange }, this.keepsBreaks(request, options));
		}

		return query;
	}

	/**
	 * Whether a read answers the logs that hold no time slot as well: the entry list, when asked (`includeSlotless`).
	 * The project and client budgets count such logs (imported or restored time, a timer that has not sent its first
	 * slot), so a list that explains a budget has to hold them too. A request that names an activity range keeps to the
	 * logs with a slot in that range: a log without slots has no activity to match it.
	 *
	 * @param options How the read lists its logs.
	 * @param activityRange The activity range the request names, if any.
	 */
	private listsLogsWithoutSlot(
		options: ITimeLogReadOptions,
		activityRange: { start: number; end: number } | undefined
	): boolean {
		const asksForSlotless = options.listsSlotless === true;
		const namesActivityRange = activityRange !== undefined;
		return asksForSlotless && !namesActivityRange;
	}

	/**
	 * Whether the query joins the log's time slots under the `timeSlots` alias, as the report queries do to
	 * read the slots' activity figures.
	 *
	 * @param query The time-log query.
	 */
	private joinsTimeSlots(query: SelectQueryBuilder<TimeLog>): boolean {
		return (query.expressionMap?.joinAttributes ?? []).some((join) => join.alias?.name === 'timeSlots');
	}

	/**
	 * Keeps the logs that have at least one time slot of the organization — and, given an activity range, one
	 * whose activity lies in it — without joining the slots onto the log rows.
	 *
	 * `getTimeLogs` used to INNER JOIN the slots for this. When the caller also asked for the `timeSlots`
	 * relation, TypeORM joined them a second time for the relation, and every log came back once per
	 * (slot × slot): on production 120 logs became 21,291 rows, 1.6 s in PostgreSQL and a 24 MB sort, before the
	 * API hydrated them (497 calls at 5.8 s mean, 35 s max). The EXISTS sub-query answers the same logs, once
	 * each; the relation, when asked for, still carries every slot of the log, as it did.
	 *
	 * @param query The time-log query.
	 * @param scope The organization the slots must belong to, and the activity range (`overall`, in seconds
	 * of a ten-minute slot) one of them must lie in, if any.
	 */
	/**
	 * Loads, onto each log, the activity figures of its slots (`id`, `overall`, `duration`, and the `percentage` the
	 * subscriber derives on load), which the report groupings average (`calculateAverageActivity`) and the weekly
	 * report answers per log: every slot linked to the log that is not deleted, as the
	 * `timeSlots` relation loaded them when it was joined (the join carried the soft-delete condition only, so the
	 * activity-level range the logs are filtered on does not narrow a log's slots). One query per thousand logs
	 * instead of one row per (log × slot × slot); a log without slots keeps an empty list.
	 *
	 * @param logs - The logs of a report, as read with their other relations.
	 */
	private async loadTimeSlotFigures(logs: ITimeLog[]): Promise<void> {
		const figures = new Map<ID, ITimeSlot[]>();
		const ids = [...new Set(logs.map((log) => log.id))];
		for (let offset = 0; offset < ids.length; offset += TimeLogService.SLOT_FIGURES_CHUNK) {
			const timeLogIds = ids.slice(offset, offset + TimeLogService.SLOT_FIGURES_CHUNK);
			const rows = await this.typeOrmRepository.manager
				.createQueryBuilder()
				.select(p(`"slotLog"."timeLogId"`), 'timeLogId')
				.addSelect(p(`"slot"."id"`), 'id')
				.addSelect(p(`"slot"."overall"`), 'overall')
				.addSelect(p(`"slot"."duration"`), 'duration')
				.from(p('time_slot_time_logs'), p('slotLog'))
				.innerJoin(p('time_slot'), p('slot'), p(`"slot"."id" = "slotLog"."timeSlotId"`))
				.where(p(`"slotLog"."timeLogId" IN (:...timeLogIds)`), { timeLogIds })
				.andWhere(p(`"slot"."deletedAt" IS NULL`))
				.orderBy(p(`"slot"."startedAt"`), 'ASC')
				.addOrderBy(p(`"slot"."id"`), 'ASC')
				.getRawMany<{ timeLogId: ID; id: ID; overall: number; duration: number }>();
			for (const { timeLogId, id, overall, duration } of rows) {
				// `percentage` as `TimeSlotSubscriber.afterEntityLoad` set it on the joined slots (the weekly report
				// answers each log's slots): the slot's activity share, rounded as there, 0 for an empty duration.
				const percentage = duration === 0 ? 0 : parseFloat(Math.round((overall * 100) / duration).toFixed(2));
				if (!figures.has(timeLogId)) figures.set(timeLogId, []);
				figures.get(timeLogId).push({ id, overall, duration, percentage } as ITimeSlot);
			}
		}
		// Assigned once every row is read: a log without slots keeps an empty list
		for (const log of logs) {
			log.timeSlots = figures.get(log.id) ?? [];
		}
	}

	private requireTimeSlot(
		query: SelectQueryBuilder<TimeLog>,
		scope: { tenantId: ID; organizationId: ID; start?: number; end?: number },
		listsBreaks = false
	): void {
		const { tenantId, organizationId, start, end } = scope;
		query.andWhere((qb: SelectQueryBuilder<TimeLog>) => {
			const subQuery = qb
				.subQuery()
				.select('1')
				.from(p('time_slot_time_logs'), p('slotLog'))
				.innerJoin(p('time_slot'), p('slot'), p(`"slot"."id" = "slotLog"."timeSlotId"`))
				.where(p(`"slotLog"."timeLogId" = "${query.alias}"."id"`))
				.andWhere(p(`"slot"."deletedAt" IS NULL`))
				.andWhere(p(`"slot"."tenantId" = :slotTenantId`), { slotTenantId: tenantId })
				.andWhere(p(`"slot"."organizationId" = :slotOrganizationId`), { slotOrganizationId: organizationId });
			if (start !== undefined && end !== undefined) {
				subQuery.andWhere(p(`"slot"."overall" BETWEEN :slotActivityStart AND :slotActivityEnd`), {
					slotActivityStart: start,
					slotActivityEnd: end
				});
			}
			const slotExists = `EXISTS ${subQuery.getQuery()}`;
			if (!listsBreaks) {
				return slotExists;
			}
			// A break holds no slot by design: a read that lists entries keeps it all the same
			query.setParameter('slotlessBreakType', TimeLogType.BREAK);
			return `(${slotExists} OR ${p(`"${query.alias}"."logType" = :slotlessBreakType`)})`;
		});
	}

	/**
	 * Whether a report read leaves breaks out: every total of worked time does, even for a request that names their
	 * type, so a break never reaches a duration, an owed amount or a spent budget. A read that lists entries keeps them
	 * when asked (see `keepsBreaks`).
	 *
	 * @param request The report input.
	 * @param options How the read treats breaks.
	 */
	private leavesBreaksOut(request: IGetTimeLogReportInput, options: ITimeLogReadOptions): boolean {
		return !this.keepsBreaks(request, options);
	}

	/**
	 * The MikroORM condition on the type of a read that leaves breaks out: the types the request names but BREAK, or
	 * any type but BREAK when it names none.
	 *
	 * @param logType The types the request names, if any.
	 */
	private mikroOrmTypesWithoutBreaks(logType: IGetTimeLogReportInput['logType']): Record<string, unknown> {
		const namedTypes: string[] = [].concat(logType ?? []);
		if (namedTypes.length === 0) {
			return { $ne: TimeLogType.BREAK };
		}
		return { $in: namedTypes.filter((type) => type !== TimeLogType.BREAK) };
	}

	/**
	 * Whether a read keeps breaks: a read that lists entries does when the request asks for them (`includeBreaks`) or
	 * names their type. A break holds no time slot, so such a read lets it through without one.
	 *
	 * @param request The report input.
	 * @param options How the read treats breaks.
	 */
	private keepsBreaks(request: IGetTimeLogReportInput, options: ITimeLogReadOptions): boolean {
		const listsEntries = options.listsEntries === true;
		const asksForBreaks = request.includeBreaks === true;
		const namedTypes: string[] = [].concat(request.logType ?? []);
		const namesBreaks = namedTypes.includes(TimeLogType.BREAK);
		const wantsBreaks = asksForBreaks || namesBreaks;
		return listsEntries && wantsBreaks;
	}

	/**
	 * The members whose time logged without a team a team-scoped report also counts: nobody unless the report asks
	 * for it (`includeTimeWithoutTeam`), and then only the members of the requested teams the caller may read as
	 * those teams' (see `ManagedEmployeeService.findMembersOfReadableTeams`), never anyone else's.
	 *
	 * @param request The report input.
	 * @param teamIds The teams the report is scoped to.
	 * @returns The members' employeeIds, empty when the report counts no time without a team.
	 */
	private async membersCountedWithoutTeam(request: IGetTimeLogReportInput, teamIds: ID[]): Promise<ID[]> {
		const includesTimeWithoutTeam = request.includeTimeWithoutTeam === true;
		if (!includesTimeWithoutTeam) {
			return [];
		}
		return await this._managedEmployeeService.findMembersOfReadableTeams(teamIds);
	}

	/**
	 * Narrows a report to the logs of the given teams and, when members are given, to those members' logs without a
	 * team as well.
	 *
	 * @param query The report query.
	 * @param teamIds The teams the report is scoped to.
	 * @param memberIdsWithoutTeam The members whose logs without a team the report also counts.
	 */
	private filterByTeams(query: SelectQueryBuilder<TimeLog>, teamIds: ID[], memberIdsWithoutTeam: ID[]): void {
		const teamCondition = p(`"${query.alias}"."organizationTeamId" IN (:...teamIds)`);
		if (!isNotEmpty(memberIdsWithoutTeam)) {
			query.andWhere(teamCondition, { teamIds });
			return;
		}
		query.andWhere(
			new Brackets((teamOrMember) => {
				teamOrMember.where(teamCondition, { teamIds });
				teamOrMember.orWhere(
					new Brackets((withoutTeam) => {
						withoutTeam.where(p(`"${query.alias}"."organizationTeamId" IS NULL`));
						withoutTeam.andWhere(p(`"${query.alias}"."employeeId" IN (:...memberIdsWithoutTeam)`), {
							memberIdsWithoutTeam
						});
					})
				);
			})
		);
	}

	/**
	 * The MikroORM twin of `filterByTeams`.
	 *
	 * @param teamIds The teams the report is scoped to.
	 * @param memberIdsWithoutTeam The members whose logs without a team the report also counts.
	 * @returns The where conditions on the team.
	 */
	private mikroOrmTeamWhere(teamIds: ID[], memberIdsWithoutTeam: ID[]): Record<string, unknown> {
		const teamCondition = { organizationTeamId: { $in: teamIds } };
		if (!isNotEmpty(memberIdsWithoutTeam)) {
			return teamCondition;
		}
		const withoutTeamCondition = { organizationTeamId: null, employeeId: { $in: memberIdsWithoutTeam } };
		return { $or: [teamCondition, withoutTeamCondition] };
	}

	/**
	 * Builds a MikroORM-compatible where object for filtering TimeLogs.
	 * This mirrors the getFilterTimeLogQuery logic for MikroORM.
	 *
	 * @param request - The criteria for filtering TimeLogs.
	 * @returns A MikroORM-compatible where object.
	 */
	private async buildMikroOrmTimeLogWhere(
		request: IGetTimeLogReportInput,
		options: ITimeLogReadOptions = {}
	): Promise<any> {
		const { organizationId, projectIds = [], teamIds = [], taskIds = [] } = request;
		let { employeeIds = [] } = request;

		const tenantId = RequestContext.currentTenantId();
		const user = RequestContext.currentUser();

		const hasChangeSelectedEmployeePermission: boolean = RequestContext.hasPermission(
			PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
		);
		const isOnlyMeSelected: boolean = request.onlyMe;

		if (user.employeeId && isOnlyMeSelected) {
			employeeIds = [user.employeeId];
		} else if (!hasChangeSelectedEmployeePermission && user.employeeId) {
			if (isNotEmpty(employeeIds)) {
				const canManageAll = await this._managedEmployeeService.canManageEmployees(employeeIds, teamIds);
				if (!canManageAll) {
					employeeIds = [user.employeeId];
				}
			} else {
				employeeIds = [user.employeeId];
			}
		}

		// Fail closed for a caller with neither the permission nor an employee record. See the TypeORM
		// branch in getFilterTimeLogQuery.
		if (!hasChangeSelectedEmployeePermission && !user.employeeId) {
			return { id: { $in: [] } };
		}

		const where: any = { tenantId, organizationId };

		if (isNotEmpty(request.timesheetId)) {
			where.timesheetId = request.timesheetId;
		}

		if (isNotEmpty(request.startDate) && isNotEmpty(request.endDate)) {
			const { start, end } = getDateRangeFormat(
				moment.utc(request.startDate || moment().startOf('day')),
				moment.utc(request.endDate || moment().endOf('day'))
			);
			where.startedAt = { $gte: start, $lt: end };
		}

		if (isNotEmpty(employeeIds)) where.employeeId = { $in: employeeIds };
		if (isNotEmpty(taskIds)) where.taskId = { $in: taskIds };
		if (isNotEmpty(projectIds)) where.projectId = { $in: projectIds };
		if (isNotEmpty(teamIds)) {
			const memberIdsWithoutTeam = await this.membersCountedWithoutTeam(request, teamIds);
			Object.assign(where, this.mikroOrmTeamWhere(teamIds, memberIdsWithoutTeam));
		}

		if (isNotEmpty(request.source)) {
			where.source = request.source instanceof Array ? { $in: request.source } : request.source;
		}
		if (isNotEmpty(request.logType)) {
			where.logType = request.logType instanceof Array ? { $in: request.logType } : request.logType;
		}
		if (this.leavesBreaksOut(request, options)) {
			where.logType = this.mikroOrmTypesWithoutBreaks(request.logType);
		}

		// An `isEdited` key with no value applies no filter, as in getFilterTimeLogQuery.
		if ('isEdited' in request && request.isEdited !== undefined && request.isEdited !== null) {
			where.editedAt = request.isEdited ? { $ne: null } : null;
		}

		if (request.billableOnly === true) {
			where.isBillable = true;
		}

		if (request.notInvoiced === true) {
			where[mikroOrmNotOnLiveInvoiceKey()] = [];
		}

		// The logs that carry one of the tags asked for, or, with `untagged`, none, as in getFilterTimeLogQuery
		const tagsKey = mikroOrmTimeLogTagsKey(request);
		if (tagsKey) {
			where[tagsKey] = [];
		}

		if (isNotEmpty(request.activityLevel)) {
			const { activityLevel } = request;
			where.timeSlots = {
				...(where.timeSlots || {}),
				overall: { $gte: activityLevel.start * 6, $lte: activityLevel.end * 6 }
			};
		}

		return where;
	}

	/**
	 * Returns the time logs of an employee that overlap a date range, for a REQUEST-BORNE input.
	 *
	 * `GET /timesheet/time-log/conflict` used to hand the caller's query straight to
	 * `IGetConflictTimeLogCommand`, which uses `employeeId` and `organizationId` verbatim. The route
	 * only requires the TIME_TRACKER permission — which the default EMPLOYEE role holds — so any
	 * employee could name a colleague's employee id and read that colleague's time logs (start/stop
	 * times, description, source, plus any joined relation) over any date range they liked.
	 *
	 * This wrapper puts the same authorization the report and delete paths already use in front of
	 * it, and is the ONLY entry point the controller should use. `addManualTime` and `updateManualTime`
	 * keep executing the command directly once `assertCanWriteTimeFor` has cleared their `employeeId`,
	 * and the timer service only passes the employee of the log it is stopping.
	 *
	 * @param input The validated conflict query.
	 * @returns The conflicting time logs the caller is allowed to see.
	 */
	async getConflictTimeLogs(input: IGetTimeLogConflictInput): Promise<ITimeLog[]> {
		// Fail closed. The tenant is never taken from the caller's query here: the command falls
		// back to `input.tenantId` when the context has none, which on a request would be a
		// caller-chosen tenant.
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			throw new ForbiddenException('A tenant context is required to read conflicting time logs');
		}

		await this.assertCanReadEmployeeTimeLogs(input.employeeId);

		return await this.commandBus.execute(new IGetConflictTimeLogCommand({ ...input, tenantId }));
	}

	/**
	 * Refuses a read of an employee's time logs unless the caller is that employee, manages them, or
	 * holds CHANGE_SELECTED_EMPLOYEE.
	 *
	 * Shared by `getConflictTimeLogs` and `TimeLogConflictAccessGuard`. The guard is what checks the
	 * `timeLogConflicts` GraphQL field, which dispatches the conflict command without going through this
	 * service.
	 *
	 * @param employeeId The employee whose time logs are read.
	 */
	async assertCanReadEmployeeTimeLogs(employeeId: ID): Promise<void> {
		if (!employeeId) {
			throw new ForbiddenException('An employee is required to read conflicting time logs');
		}

		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			// `currentEmployeeId()` returns null for CHANGE_SELECTED_EMPLOYEE holders by design, so
			// it is only meaningful in this branch; fall back to the user's own employee id.
			const currentEmployeeId = RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId;

			// Own logs are always readable. Otherwise the caller has to actually manage that
			// employee — the same check `getFilterTimeLogQuery` and `deleteTimeLogs` apply. A caller
			// with no employee identity at all matches neither and is refused.
			const isOwnEmployee = !!currentEmployeeId && String(currentEmployeeId) === String(employeeId);
			if (!isOwnEmployee && !(await this._managedEmployeeService.canManageEmployees([employeeId], []))) {
				throw new ForbiddenException('You do not have permission to read time logs for this employee');
			}
		}
	}

	/**
	 * Loads the employee a manual time log is written for, inside the caller's tenant.
	 *
	 * The raw repository has no tenant scoping, and an undefined id would be dropped from the where
	 * clause and match an arbitrary employee, so both a missing id and a missing tenant fail closed
	 * (GHSA-6qvm-3wg4-26w4).
	 *
	 * @param employeeId - The employee from the request.
	 * @param tenantId - The caller's tenant.
	 * @returns The employee, with its organization.
	 */
	private async findEmployeeInTenant(employeeId: ID, tenantId: ID): Promise<IEmployee> {
		const employee =
			employeeId && tenantId
				? await this.typeOrmEmployeeRepository.findOne({
						where: { id: employeeId, tenantId },
						relations: { organization: true }
					})
				: null;
		if (!employee) {
			throw new NotFoundException('The employee was not found');
		}
		return employee;
	}

	/**
	 * Refuses a manual time write for an employee the caller may not act for.
	 *
	 * `TimeLogBodyTransformPipe` only fills a missing `employeeId`, so a named one reaches the service
	 * as sent. The caller must be that employee, hold CHANGE_SELECTED_EMPLOYEE, or manage them in a
	 * team of their organization; anything else is a 403 rather than time booked to someone else.
	 *
	 * @param employeeId - The employee the time is written for, already resolved in the tenant.
	 * @param organizationId - That employee's organization, which anchors the team lookup.
	 */
	private async assertCanWriteTimeFor(employeeId: ID, organizationId: ID): Promise<void> {
		if (!(await this._managedEmployeeService.canManageEmployee(employeeId, undefined, organizationId))) {
			throw new ForbiddenException('You do not have permission to log time for this employee');
		}
	}

	/**
	 * Refuses to move a log whose time slots carry what was captured while its employee was tracked.
	 *
	 * Screenshots name the user whose screen they show, activities the employee whose applications and
	 * pages they list, and the per-minute records are that employee's keyboard and mouse: moving them with
	 * the log would attribute one person's tracked evidence to another. A log without any (manual time, a
	 * browser timer) moves whole — its slots are blank and are recreated for the new employee.
	 *
	 * @param id The time log to move.
	 * @throws ForbiddenException When one of its slots carries screenshots, activities or minute activity.
	 */
	private async assertMovableToAnotherEmployee(id: ID): Promise<void> {
		const timeLog = await this.withoutEmployeeFilter(() =>
			this.findOneByIdString(id, {
				relations: { timeSlots: { screenshots: true, activities: true, timeSlotMinutes: true } }
			})
		);

		const tracked = (timeLog?.timeSlots ?? []).some(
			(slot) =>
				isNotEmpty(slot.screenshots) ||
				isNotEmpty(slot.activities) ||
				isNotEmpty(slot.timeSlotMinutes) ||
				Boolean(slot.keyboard) ||
				Boolean(slot.mouse)
		);

		if (tracked) {
			throw new ForbiddenException(
				'A time log with tracked activity or screenshots cannot be moved to another employee'
			);
		}
	}

	/**
	 * Refuses manual time in an organization whose policy forbids it.
	 *
	 * The rule is `OrganizationPermissionGuard`'s for `ALLOW_MANUAL_TIME`, applied to the organization the log
	 * is written under: the policy must be on — a missing or unset policy refuses, as the guard's query counts
	 * only `allowManualTime = true` — and the guard's one exemption holds here too, a SUPER_ADMIN while the
	 * installation lets that role bypass the organization policy (`allowSuperAdminRole`).
	 *
	 * @param organization The employee's organization, as the employee was read with it.
	 * @throws ForbiddenException When the organization does not allow manual time.
	 */
	private assertManualTimeAllowedIn(organization: IOrganization | undefined): void {
		if (env.allowSuperAdminRole && RequestContext.hasRoles([RolesEnum.SUPER_ADMIN])) {
			return;
		}

		if (!organization?.allowManualTime) {
			throw new ForbiddenException("Manual time is not allowed in the employee's organization");
		}
	}

	/**
	 * Refuses manual time over a timer that is still running.
	 *
	 * The overlap cleanup never cuts a running log (`DeleteTimeSpanHandler`), so recording the time anyway would count
	 * those minutes twice, on the new log and on the running one, whose ten-minute slots the new log would also share.
	 * The request is refused instead, before anything is trimmed or written. The desktop timer and the agent keep an
	 * upload refused this way and send it again at their next sync: their offline time is recorded once that timer stops.
	 *
	 * The refusal names the timer in the way (`runningTimeLog`), so a client can show which one it is: the one that
	 * started first, when several are running over the range. Every lookup is read before it, so none of them hides
	 * an earlier timer the other found.
	 *
	 * @param found The logs the new range overlaps, and the running timers it falls over, as each lookup found them.
	 * @throws ConflictException with the code RUNNING_TIMER_OVERLAP and the body `IRunningTimerOverlap`.
	 */
	private assertNoRunningTimerIn(...found: Array<ITimeLog[] | null | undefined>): void {
		const running = found.flatMap((logs) => logs ?? []).filter((log) => log.isRunning);
		if (!running.length) {
			return;
		}
		const inTheWay = running.reduce((first, log) => (startTimeOf(log) < startTimeOf(first) ? log : first));
		const start = startTimeOf(inTheWay);
		const body: IRunningTimerOverlap = {
			message: 'A timer is running over this time range. Stop it first, or choose a range outside it.',
			code: RUNNING_TIMER_OVERLAP,
			runningTimeLog: {
				id: inTheWay.id,
				// A string, not the Date: every error body is copied on its way out (`toSafeHttpException`), and a
				// Date has no fields of its own to copy, so it would reach the client as `{}`
				startedAt: Number.isFinite(start) ? new Date(start).toISOString() : null,
				source: inTheWay.source ?? null
			}
		};
		throw new ConflictException(body);
	}

	/**
	 * The employee's timers still running that started before `end` (#11886).
	 *
	 * Such a run keeps going until it is stopped, so a manual range ending after its start falls over it, wherever its
	 * stored range ends. The overlap lookup (`IGetConflictTimeLogCommand`) misses those: it matches the stored range,
	 * whose `stoppedAt` is a running log's last heartbeat (its start, for a client that sends none: the web timer, the
	 * API clients), and on TypeORM it only returns logs with time slots.
	 *
	 * A tracker's upload of the time it tracked offline leaves out a tracker's run (the desktop timer and the agent),
	 * as before: that run may have been left open on the server while the tracker was offline, and it keeps the end its
	 * time slots give it, which the overlap lookup reads. Manual time a person adds or edits counts every running timer.
	 *
	 * @param end Where the manual range ends.
	 * @param employeeId The employee the time is for.
	 * @param organizationId Their organization.
	 * @param tenantId Their tenant.
	 * @param ignoreId The log being edited, which never counts.
	 * @param isTrackerUpload Whether a tracker uploads the range (`uploadedByTracker`).
	 */
	private async findRunningTimersStartedBefore(
		end: Date | string,
		employeeId: ID,
		organizationId: ID,
		tenantId: ID,
		ignoreId?: ID,
		isTrackerUpload = false
	): Promise<ITimeLog[]> {
		const before = moment.utc(end).toDate();
		let running: ITimeLog[];
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const items = await this.mikroOrmTimeLogRepository.find({
					employeeId,
					organizationId,
					tenantId,
					isRunning: true,
					startedAt: { $lt: before },
					...(ignoreId ? { id: { $ne: ignoreId } } : {})
				} as any);
				running = items.map((item) => this.serialize(item)) as ITimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default:
				running = await this.typeOrmTimeLogRepository.find({
					where: {
						employeeId,
						organizationId,
						tenantId,
						isRunning: true,
						startedAt: LessThan(before),
						...(ignoreId ? { id: Not(ignoreId) } : {})
					}
				});
		}
		return isTrackerUpload ? running.filter((log) => !isTrackerSource(log.source)) : running;
	}

	/**
	 * The manual entry as it is recorded under its organization's switches: the team and the project filled where they
	 * can be (see `teamIdForEntry` and `projectIdForEntry`), and refused when a required field is still missing, unless
	 * a tracker uploaded it. The employee is the one the time is for, so the team is theirs, not the caller's. Where
	 * the organization files time under the task's project, an entry typed with a task of another project is refused,
	 * and a tracker's upload is filed under its task's project, with the project it was sent with to record.
	 *
	 * @param request The entry as sent.
	 * @param employee The employee the time is for, with their organization.
	 * @param organizationId That employee's organization.
	 * @param tenantId The caller's tenant.
	 * @throws BadRequestException with the code TRACKING_FIELD_REQUIRED or TASK_PROJECT_MISMATCH.
	 */
	private async withRequiredContext(
		request: IManualTimeEntry,
		employee: IEmployee,
		organizationId: ID,
		tenantId: ID
	): Promise<{ entry: IManualTimeInput; refiledFromProjectId?: ID }> {
		const { uploadedByTracker, ...sent } = request;
		const requirements = await requirementsUnderControls(employee.organization, this._features, {
			tenantId,
			organizationId
		});
		const trackedEmployee = { employeeId: employee.id, organizationId, tenantId };
		const manager = this.typeOrmTimeLogRepository.manager;
		const takesTaskProject = false;
		const isTrackerUpload = uploadedByTracker === true;
		// A break is not work: the fields work must name (team, project, task) are not asked of it
		const addsBreak = isBreak(sent);
		const checksWorkFields = !isTrackerUpload && !addsBreak;

		// The task's project is read once: a typed entry naming another project is refused on the read that would file
		// it, so a task that moves between two reads never files a typed entry under its new project
		const filing = addsBreak
			? { projectId: sent.projectId }
			: await projectIdFollowingTask(manager, trackedEmployee, sent, requirements);
		if (checksWorkFields && filing.refiledFromProjectId) {
			await refuseTaskProjectMismatch(manager, trackedEmployee, filing.projectId, filing.refiledFromProjectId);
		}

		const organizationTeamId = await teamIdForEntry(manager, trackedEmployee, sent, requirements);
		const teamContext = { ...sent, organizationTeamId, projectId: filing.projectId };
		const projectId = await projectIdForEntry(
			manager,
			trackedEmployee,
			teamContext,
			requirements,
			takesTaskProject
		);
		const entry = { ...teamContext, projectId };
		if (checksWorkFields) {
			assertRequiredContext(requirements, entry);
		}
		return { entry, refiledFromProjectId: filing.refiledFromProjectId };
	}

	/**
	 * Gives the slots manual time shares with the entries it overlapped the time those entries spend in them, once the
	 * manual entry is saved, or once its save failed after the overlapped entries were cut. Manual time that overlapped
	 * no slot, or failed before any cut, sends nothing. It never throws: its failure is logged, so the error of a failed
	 * save stays the one reported.
	 *
	 * @param input The employee and the slots the overlapped entries held within the manual time.
	 */
	private async recalculateSharedTimeSlots(input: ITimeSlotDurationRecalculateInput | undefined): Promise<void> {
		if (isEmpty(input?.timeSlotsIds)) {
			return;
		}
		try {
			await this.commandBus.execute(new TimeSlotDurationRecalculateCommand(input));
		} catch (error) {
			this.logger.warn(`Error while recalculating the slots manual time shares: ${error?.message ?? error}`, {
				stack: error?.stack
			});
		}
	}

	/**
	 * Adds a manual time log entry.
	 *
	 * @param request The input data for the manual time log.
	 * @returns The created time log entry.
	 */
	async addManualTime(request: IManualTimeEntry): Promise<ITimeLog> {
		// The slots the overlapped entries share with the new one, known once the overlap is read
		let sharedTimeSlots: ITimeSlotDurationRecalculateInput | undefined;
		try {
			const tenantId = RequestContext.currentTenantId();
			const { employeeId, startedAt, stoppedAt } = request;

			// Validate input
			if (!startedAt || !stoppedAt) {
				throw new BadRequestException('Please select valid Date, start time and end time');
			}

			// Retrieve employee information
			const employee: IEmployee = await this.findEmployeeInTenant(employeeId, tenantId);

			// The organization is the EMPLOYEE's, not the body's. The policy consulted right below is
			// `employee.organization`'s, so honouring a different organizationId of the same tenant would
			// judge the write by one organization's rules and then persist it — log, slots and timesheet —
			// under another's. The body value is only a fallback for an employee without an organization.
			const organizationId = employee.organizationId ?? request.organizationId;

			await this.assertCanWriteTimeFor(employeeId, organizationId);

			// The manual-time policy of that same organization. `OrganizationPermissionGuard` judges the
			// organization the request names and the caller's own, never the employee's — and a caller who may
			// choose the employee (CHANGE_SELECTED_EMPLOYEE reaches every employee of the tenant) could name a
			// permissive organization, or none, and record time in an organization whose policy forbids it.
			this.assertManualTimeAllowedIn(employee.organization);

			// A break by hand needs the organization's breaks switch as well
			const addsBreak = isBreak(request);
			if (addsBreak) {
				assertBreaksAllowedIn(employee.organization);
			}

			// Check if future dates are allowed for the organization
			const futureDateAllowed: IOrganization['futureDateAllowed'] = employee.organization.futureDateAllowed;

			// Check if the selected date and time range is allowed for the organization
			const isDateAllow = this.allowDate(startedAt, stoppedAt, futureDateAllowed);
			if (!isDateAllow) {
				throw new BadRequestException('Please select valid Date, start time and end time');
			}

			const { entry, refiledFromProjectId } = await this.withRequiredContext(
				request,
				employee,
				organizationId,
				tenantId
			);

			// Billable as the entry's project is set when the client asks for it, read before any overlapped entry is cut
			// (ever-co/ever-teams#5571)
			let projectBillable: boolean | undefined;
			if (request.billableFromProject === true) {
				const entryEmployee = { employeeId, organizationId, tenantId };
				projectBillable = await billableOfProject(this.typeOrmRepository.manager, entryEmployee, entry);
			}

			// The tags the entry is filed under, checked before any overlapped entry is cut (ever-co/ever-gauzy#12029)
			const tags = await timeLogTagsOf(this.typeOrmRepository.manager, sentTagIds(request.tags) ?? [], {
				tenantId,
				organizationId
			});

			// The entry as it is written, with the billable state it is written with
			const written = { ...entry, organizationId, tags: tagsToLink(tags) };
			if (projectBillable !== undefined) {
				written.isBillable = projectBillable;
			}
			// A break is never billable
			if (addsBreak) {
				written.isBillable = false;
			}

			// Check for conflicts with existing time logs
			const conflicts = await this.commandBus.execute(
				new IGetConflictTimeLogCommand({
					startDate: startedAt,
					endDate: stoppedAt,
					employeeId,
					organizationId,
					tenantId,
					...(request.id && { ignoreId: request.id }) // Simplified ternary check
				})
			);

			// A running timer in the range is refused, never cut, including one the range falls over after its last
			// heartbeat or before its first time slot, which the lookup above misses (#11886). Only a tracker's upload
			// passes over a tracker's run, left open on the server while it was offline
			const isTrackerUpload = request.uploadedByTracker === true;
			this.assertNoRunningTimerIn(
				conflicts,
				await this.findRunningTimersStartedBefore(
					stoppedAt,
					employeeId,
					organizationId,
					tenantId,
					request.id,
					isTrackerUpload
				)
			);

			// A break never cuts the entries it would overlap: it is refused instead. Work over a recorded break is
			// refused too, so the break stays as recorded (a tracker's own upload is left to the tracker's rules)
			if (addsBreak) {
				assertBreakOverlapsNothing(conflicts);
			} else if (!isTrackerUpload) {
				assertWorkOverlapsNoBreak(conflicts);
			}

			// A feature that rules on time entries may refuse it as it is written, once the platform's own overlap rules
			// let it through and before any overlapped entry is cut
			await this.assertCreateAllowed({ entry: { ...written, tenantId }, uploadedByTracker: isTrackerUpload });

			const times: IDateRange = {
				start: new Date(startedAt),
				end: new Date(stoppedAt)
			};
			const timeSlotsIds = timeSlotIdsReachedBy(times, conflicts);
			sharedTimeSlots = { organizationId, employeeId, tenantId, timeSlotsIds };

			// Resolve conflicts: each conflicting time log loses the new entry's time and keeps the rest
			if (conflicts?.length) {
				for (const timeLog of conflicts) {
					await this.commandBus.execute(new DeleteTimeSpanCommand(times, timeLog));
				}
			}

			// Create the new time log entry. The handler reads it back through this service, whose employee
			// filter would not find a log written for a member the caller manages. Time added by a person is
			// recorded in the entry's history; the time a tracker uploads is not, as the time its timer records.
			// A tracker's upload filed under its task's project records the project it was sent with, and says so
			let history: TimeLogHistoryOptions | undefined;
			if (!isTrackerUpload) {
				history = { reason: request.reason ?? null };
			}
			const options = refiledFromProjectId ? { refiledFromProjectId } : undefined;
			const created: ITimeLog = await this.withoutEmployeeFilter(() =>
				this.commandBus.execute(new TimeLogCreateCommand(written, history, options))
			);
			return refiledFromProjectId ? Object.assign(created, { refiledFromProjectId }) : created;
		} catch (error) {
			// Never swallow the reason: a blanket message here hid a real database failure indefinitely.
			if (error instanceof HttpException) {
				throw error;
			}
			throw new BadRequestException(`Failed to add manual time log: ${error?.message ?? error}`);
		} finally {
			// Those slots still count the overlapped time, and the new entry joined them without adding its own. Counted
			// again after a failure too: the entries cut before it no longer hold that time.
			await this.recalculateSharedTimeSlots(sharedTimeSlots);
		}
	}

	/**
	 * Updates a manual time log entry.
	 *
	 * @param id The ID of the time log entry to be updated.
	 * @param request The updated data for the manual time log.
	 * @returns The updated time log entry.
	 */
	async updateManualTime(id: ID, request: IManualTimeInput): Promise<ITimeLog> {
		// The slots the overlapped entries share with the edited one, known once the overlap is read
		let sharedTimeSlots: ITimeSlotDurationRecalculateInput | undefined;
		try {
			const tenantId = RequestContext.currentTenantId();
			const { startedAt, stoppedAt, employeeId } = request;

			// Validate input
			if (!startedAt || !stoppedAt) {
				throw new BadRequestException('Please select valid Date start and end time');
			}

			// Retrieve employee information
			const employee: IEmployee = await this.findEmployeeInTenant(employeeId, tenantId);

			// The employee's organization, never the body's — see `addManualTime`. It must also be the log's own
			// (checked below, once the log is read), and the overlap cleanup runs in the log's organization.
			const organizationId = employee.organizationId ?? request.organizationId;

			await this.assertCanWriteTimeFor(employeeId, organizationId);

			// Check if future dates are allowed for the organization
			const futureDateAllowed: IOrganization['futureDateAllowed'] = employee.organization.futureDateAllowed;

			// Check if the selected date and time range is allowed for the organization
			const isDateAllow = this.allowDate(startedAt, stoppedAt, futureDateAllowed);
			if (!isDateAllow) {
				throw new BadRequestException('Please select valid Date, start time and end time');
			}

			// The stored log, read past this service's own-employee filter: a team manager edits a member's log, and
			// that filter would answer "not found" for any log but the manager's own. `assertCanWriteTimeFor` above
			// has already checked that the caller may write `employeeId`'s time, and the owner check below refuses any
			// other log, so the read reaches nothing the caller could not have edited.
			const timeLog = await this.withoutEmployeeFilter(() => this.findOneByIdString(id));

			// A break stays a break and work stays work; editing a break needs the breaks switch
			assertBreakTypeKept(timeLog, request.logType);
			const editsBreak = isBreak(timeLog);
			if (editsBreak) {
				assertBreaksAllowedIn(employee.organization);
				// A break is never billable, whatever the edit says: written so, and judged so by a write guard
				request.isBillable = false;
			}

			// The update keeps the log's timesheet and time slots, while the conflict cleanup below deletes
			// slots of `employeeId`: naming anyone but the log's owner would move the log without its time
			// and erase that employee's overlapping work. Hence a refusal, before that cleanup runs.
			if (
				!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE) &&
				String(timeLog.employeeId) !== String(employeeId)
			) {
				throw new ForbiddenException('A time log cannot be moved to another employee');
			}

			// A log stays in its organization, for every caller. The update keeps the stored row's organization
			// (`TimeLogUpdateHandler` never takes it from the input), but `employeeId` is not a scope field, and
			// CHANGE_SELECTED_EMPLOYEE reaches every employee of the tenant: an employee of another organization
			// would re-point the log at them across organizations and run the overlap cleanup below in theirs,
			// deleting that organization's time slots under a policy (`allowModifyTime`) judged on the log's.
			if (String(employee.organizationId ?? '') !== String(timeLog.organizationId ?? '')) {
				throw new ForbiddenException('A time log cannot be moved to an employee of another organization');
			}

			// Where the organization files time under the task's project, an edit that leaves work with a task of
			// another project is refused, unless it keeps the task and the project the entry holds. A field the edit
			// leaves out keeps its stored value. A tracker's edit is filed under the task's project instead, as its
			// upload is: the desktop's stop of a timer it ran offline sends the pair its timer started with
			let checkPairUnderLock: TimeLogUpdateOptions['assertBeforeWrite'];
			if (!editsBreak) {
				const requirements = await requirementsUnderControls(employee.organization, this._features, {
					tenantId,
					organizationId: timeLog.organizationId
				});
				const edited = {
					taskId: request.taskId !== undefined ? request.taskId : timeLog.taskId,
					projectId: request.projectId !== undefined ? request.projectId : timeLog.projectId
				};
				const owner = { employeeId: timeLog.employeeId, organizationId: timeLog.organizationId, tenantId };
				const manager = this.typeOrmTimeLogRepository.manager;
				// The app the edit is sent from, as the edit route reads it (`UpdateManualTimeLogDTO.source`)
				const { source } = request as IManualTimeInput & { source?: string };
				if (isTrackerSource(source)) {
					const filing = await projectIdFollowingTask(manager, owner, edited, requirements);
					if (filing.refiledFromProjectId) {
						request.projectId = filing.projectId;
					}
				} else {
					await assertTaskInProject(manager, owner, edited, requirements, timeLog);
					// Checked again on the entry read under its lock: an edit saved meanwhile may have changed the pair
					if (requirements?.timeFollowsTaskProject === true) {
						checkPairUnderLock = async (locked, current) => {
							const pair = {
								taskId: request.taskId !== undefined ? request.taskId : current.taskId,
								projectId: request.projectId !== undefined ? request.projectId : current.projectId
							};
							await assertTaskInProject(locked, owner, pair, requirements, current);
						};
					}
				}
			}

			// An edit made on a read the entry no longer holds (`expectedUpdatedAt`) is refused before anything is cut or
			// written: the overlap cleanup below writes other entries. Only once the checks above let the caller edit the
			// entry, as the refusal carries it. The write checks it again, under the entry's lock, in its own transaction
			// (`TimeLogUpdateHandler`), which the precondition reaches with the request.
			assertTimeLogUnchangedSince(timeLog, timeLogExpectedUpdatedAtOf(request.expectedUpdatedAt));

			// A move within the organization takes the log's timesheet, time slots and hours with it
			// (`TimeLogUpdateHandler`), but never what was captured while the previous employee was tracked.
			if (String(timeLog.employeeId) !== String(employeeId)) {
				await this.assertMovableToAnotherEmployee(id);
			}

			// The tags the update files the entry under, checked before anything is cut or written: left out, the entry
			// keeps its own (ever-co/ever-gauzy#12029)
			const tagIds = sentTagIds(request.tags);
			const changesTags = tagIds !== undefined;
			let checkedTags: ITag[] = [];
			if (changesTags) {
				checkedTags = await timeLogTagsOf(this.typeOrmRepository.manager, tagIds, {
					tenantId,
					organizationId: timeLog.organizationId
				});
			}

			// Check for conflicts with existing time logs — in the log's own organization, which is the employee's.
			const conflicts = await this.commandBus.execute(
				new IGetConflictTimeLogCommand({
					startDate: startedAt,
					endDate: stoppedAt,
					employeeId,
					organizationId: timeLog.organizationId,
					tenantId,
					...(id && { ignoreId: id }) // Simplified check for id
				})
			);

			// A running timer in the range is refused, never cut (the edited log itself is not among the conflicts),
			// including one the range falls over after its last heartbeat or before its first time slot (#11886)
			this.assertNoRunningTimerIn(
				conflicts,
				await this.findRunningTimersStartedBefore(stoppedAt, employeeId, timeLog.organizationId, tenantId, id)
			);

			// A break never cuts the entries it would overlap, and work never moves over a recorded break
			if (editsBreak) {
				assertBreakOverlapsNothing(conflicts);
			} else {
				assertWorkOverlapsNoBreak(conflicts);
			}

			// A feature that rules on time entries may refuse the edit, once the platform's own overlap rules let it
			// through and before anything is cut or written
			await this.assertUpdateAllowed({
				timeLog,
				changes: guardedFieldsOf(request),
				kind: TimeLogUpdateKind.EDIT
			});

			const times: IDateRange = { start: new Date(startedAt), end: new Date(stoppedAt) };
			const timeSlotsIds = timeSlotIdsReachedBy(times, conflicts);
			sharedTimeSlots = { organizationId: timeLog.organizationId, employeeId, tenantId, timeSlotsIds };

			// Resolve conflicts: each conflicting time log loses the edited entry's time and keeps the rest
			if (conflicts?.length) {
				for (const conflict of conflicts) {
					await this.commandBus.execute(new DeleteTimeSpanCommand(times, conflict));
				}
			}

			// Update the last edited date for the manual time log
			request.editedAt = new Date();

			// Execute the command to update the time log, recorded in the entry's history. The tags are no column: the
			// write files the entry under them in the transaction that checks the entry and writes its columns, so an
			// edit refused there writes none, and none written after it replaces a change of them saved meanwhile
			const history = { reason: request.reason ?? null };
			const changes: Omit<IManualTimeInput, 'tags'> = { ...request };
			delete (changes as IManualTimeInput).tags;
			let options: TimeLogUpdateOptions = {};
			if (changesTags) {
				options = { tagIds: checkedTags.map((tag) => tag.id) };
			}
			if (checkPairUnderLock) {
				options = { ...options, assertBeforeWrite: checkPairUnderLock };
			}
			await this.commandBus.execute(
				new TimeLogUpdateCommand(changes, timeLog, undefined, false, history, false, options)
			);

			// Retrieve the updated time log entry (a member's log, for a manager: same scope as the read above)
			const updated = await this.withoutEmployeeFilter(() => this.findOneByIdString(id));
			// Its tags as stored, read after the entry, so never older than the `updatedAt` it is answered with: an edit
			// made on this answer cannot put back the tags a change saved since this edit replaced
			if (updated && changesTags) {
				await loadTimeLogTags(this.typeOrmRepository.manager, [updated]);
			}
			return updated;
		} catch (error) {
			// Never swallow the reason (same blanket catch as `addManualTime`).
			if (error instanceof HttpException) {
				throw error;
			}
			throw new BadRequestException(`Failed to update manual time log: ${error?.message ?? error}`);
		} finally {
			// Those slots still count the overlapped time, and the edited entry joined them without adding its own.
			// Counted again after a failure too: the entries cut before it no longer hold that time.
			await this.recalculateSharedTimeSlots(sharedTimeSlots);
		}
	}

	/**
	 * Splits one stopped time log at a moment of its range (`POST /timesheet/time-log/:id/split`): the log ends there,
	 * and the rest becomes its second part, which may take another task, project, notes or billable state. Each time
	 * slot goes, with its screenshots and activity, to the part holding its time, so tracked time splits on a slot
	 * boundary. The split is the one time saved inside a log already makes (`DeleteTimeSpanCommand`): second part
	 * first, then the cut, with its recovery, so it is whole or not at all, and both parts record it in their history.
	 *
	 * It follows the rules of an edit of the log: the route's `ALLOW_MODIFY_TIME` and the organization's policy, the
	 * caller's own log or a member's they manage, no approved day, a reason where the organization asks for one. The
	 * second part is the same time, so the organization's manual time switch does not apply. A request sent again once
	 * the split went through answers the two parts it made.
	 *
	 * @param id - The time log to split.
	 * @param input - Where to split it, and what its second part changes.
	 * @returns The log, now ending at the split, and its second part.
	 * @throws HttpException With the code of the rule a refused split breaks (see time-log-split-rule.ts).
	 */
	async splitTimeLog(id: ID, input: ITimeLogSplitInput): Promise<ITimeLogSplitResult> {
		const tenantId = RequestContext.currentTenantId();
		const splitAt = new Date(input.splitAt);

		// Read past this service's own-employee filter, as an edit is: a team manager splits a member's log, and the
		// check right after refuses any log the caller may not change.
		const timeLog = await this.withoutEmployeeFilter(() => this.findOneByIdString(id));
		await this.assertCanWriteTimeFor(timeLog.employeeId, timeLog.organizationId);

		// The same request, sent again after it went through: its two parts, nothing written
		const madeBefore = await this.findSplitPartAt(timeLog, splitAt, tenantId);
		const endsAtSplit = moment(timeLog.stoppedAt).isSame(moment(splitAt));
		if (madeBefore && endsAtSplit) {
			return { first: timeLog, second: madeBefore };
		}

		const secondPart = splitPartChanges(input);
		await assertTimeLogReferencesOfTenant(this.typeOrmTimeLogRepository, secondPart, tenantId);

		const manager = this.typeOrmRepository.manager;
		const timesheet = await this.readTimesheetStatus(timeLog.timesheetId, tenantId);
		const organization = await manager.findOne(Organization, {
			where: { id: timeLog.organizationId, tenantId },
			select: { id: true, requireReason: true, allowBreaks: true }
		});
		// A break is edited only where breaks are on, as `updateManualTime` edits one: its second part is a new break
		if (isBreak(timeLog)) {
			assertBreaksAllowedIn(organization);
		}
		const refusal = splitRefusal({
			log: timeLog,
			splitAt,
			holdsTimeSlots: await this.holdsTimeSlots(timeLog.id, tenantId),
			timesheetStatus: timesheet?.status ?? null,
			// A billed timesheet is closed as an approved one is (`isLockedTimeLog`, task.service.ts): the client was
			// charged for its time, which the second part could move to another project or billable state
			isInvoiced: timesheet?.isBilled === true || (await this.isOnLiveInvoice(timeLog, tenantId)),
			organization,
			reason: input.reason,
			secondPart
		});
		if (refusal) {
			const { status, ...body } = refusal;
			throw new HttpException({ statusCode: status, ...body }, status);
		}
		// A feature that rules on time entries may refuse the split, before anything is written
		await this.assertUpdateAllowed({ timeLog, changes: secondPart, kind: TimeLogUpdateKind.SPLIT, splitAt });

		const reason = (input.reason ?? '').trim();
		let historyReason: string | null = null;
		if (reason.length > 0) {
			historyReason = reason;
		}
		const split = await this.commandBus.execute(
			new DeleteTimeSpanCommand({ start: splitAt, end: splitAt }, timeLog as TimeLog, undefined, false, {
				secondPart,
				history: { reason: historyReason }
			})
		);

		// The log is no longer as checked above once the requests before this one settled: another split, an edit or a
		// delete came first, or an invoice billed it or its timesheet was approved since (compared again under the
		// locks those writes take, see `DeleteTimeSpanHandler.splitAtMoment`), and nothing was written
		if (!split) {
			throw new ConflictException({
				code: TIME_LOG_SPLIT_CHANGED,
				message: 'This entry changed while it was being split. Reload it and split it again.'
			});
		}

		const first = await this.withoutEmployeeFilter(() => this.findOneByIdString(id));
		const second = await this.findSplitPartAt(first, splitAt, tenantId);
		return { first, second };
	}

	/**
	 * The second part an earlier split of the log made at `at`: the live log cut from it, starting there, and still the
	 * time of the same member. A part moved to another member since is theirs: the caller was checked against the log
	 * only, so it is not answered.
	 *
	 * @param timeLog - The time log.
	 * @param at - The split moment.
	 * @param tenantId - The tenant of the log.
	 */
	private async findSplitPartAt(timeLog: ITimeLog, at: Date, tenantId: ID): Promise<ITimeLog | null> {
		const { employeeId, organizationId } = timeLog;
		const part = await this.typeOrmTimeLogRepository.findOne({
			where: { splitFromTimeLogId: timeLog.id, tenantId, organizationId, employeeId, startedAt: at }
		});
		return part ?? null;
	}

	/**
	 * The status of the timesheet a log is on, and whether it is billed, if it is on one.
	 *
	 * @param timesheetId - The log's timesheet.
	 * @param tenantId - The tenant of the log.
	 */
	private async readTimesheetStatus(
		timesheetId: ID | undefined,
		tenantId: ID
	): Promise<Pick<Timesheet, 'status' | 'isBilled'> | null> {
		if (!timesheetId) {
			return null;
		}
		return await this.typeOrmRepository.manager.findOne(Timesheet, {
			where: { id: timesheetId, tenantId },
			select: { id: true, status: true, isBilled: true }
		});
	}

	/**
	 * Whether any time slot is linked to the log.
	 *
	 * @param timeLogId - The log.
	 * @param tenantId - The tenant of the log.
	 */
	private async holdsTimeSlots(timeLogId: ID, tenantId: ID): Promise<boolean> {
		const query = this.typeOrmRepository.createQueryBuilder('time_log');
		query.innerJoin(`${query.alias}.timeSlots`, 'time_slot');
		query.where(p(`"${query.alias}"."id" = :timeLogId`), { timeLogId });
		query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
		return (await query.getCount()) > 0;
	}

	/**
	 * Whether a live invoice bills the log: one of its lines names it, and it is neither void nor a rejected estimate.
	 *
	 * @param timeLog - The log.
	 * @param tenantId - The tenant of the log.
	 */
	private async isOnLiveInvoice(timeLog: ITimeLog, tenantId: ID): Promise<boolean> {
		if (!timeLog.invoiceItemId) {
			return false;
		}
		const query = this.typeOrmRepository.createQueryBuilder('time_log');
		query.where(p(`"${query.alias}"."id" = :timeLogId`), { timeLogId: timeLog.id });
		query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
		query.andWhere(notOnLiveInvoice(`"${query.alias}"."invoiceItemId"`), NOT_ON_LIVE_INVOICE_PARAMETERS);
		const notInvoiced = (await query.getCount()) > 0;
		return !notInvoiced;
	}

	/**
	 * Files a time log under exactly these tags (ever-co/ever-gauzy#12029). Nothing else of the log changes: a running
	 * log keeps running, and its range, slots and history stay as they are. The caller must be allowed to write the
	 * log's employee's time, as for a manual edit; a tag of another organization or tenant refuses the change (400) and
	 * nothing is written.
	 *
	 * @param id The time log.
	 * @param input The tags it carries from now on.
	 * @returns The log, with its tags.
	 */
	async updateTimeLogTags(id: ID, input: ITimeLogTagsInput): Promise<ITimeLog> {
		const tenantId = RequestContext.currentTenantId();
		const manager = this.typeOrmRepository.manager;

		// Read past the own-employee filter, as a manual edit reads it: the check below decides who may change it
		const timeLog = await this.withoutEmployeeFilter(() => this.findOneByIdString(id));
		await this.assertCanWriteTimeFor(timeLog.employeeId, timeLog.organizationId);

		const tagIds = sentTagIds(input.tags) ?? [];
		const tags = await timeLogTagsOf(manager, tagIds, { tenantId, organizationId: timeLog.organizationId });
		// A feature that rules on time entries may refuse the change, before the tags are written
		await this.assertUpdateAllowed({ timeLog, changes: { tags }, kind: TimeLogUpdateKind.TAGS });
		await replaceTimeLogTags(
			manager,
			timeLog.id,
			tags.map((tag) => tag.id)
		);

		const updated = await this.withoutEmployeeFilter(() => this.findOneByIdString(id));
		await loadTimeLogTags(manager, [updated]);
		return updated;
	}

	/**
	 * Deletes time logs based on the provided parameters.
	 *
	 * @param params - The parameters for deleting the time logs, including `logIds`, `organizationId`, and `forceDelete`.
	 * @returns A promise that resolves to the result of the delete or soft delete operation.
	 * @throws NotAcceptableException if no log IDs are provided.
	 */
	async deleteTimeLogs(params: IDeleteTimeLog): Promise<DeleteResult | UpdateResult> {
		// Early return if no logIds are provided
		if (isEmpty(params.logIds)) {
			throw new NotAcceptableException('You cannot delete time logs without IDs');
		}

		// Ensure logIds is an array
		const logIds: ID[] = Array.isArray(params.logIds) ? params.logIds : [params.logIds];

		// Get the tenant ID from the request context or the provided tenant ID
		const tenantId = RequestContext.currentTenantId() ?? params.tenantId;
		const { organizationId, forceDelete } = params;

		// Create a query builder for the TimeLog entity
		let timeLogs: TimeLog[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const items = await this.mikroOrmRepository.find(
					{ id: { $in: logIds }, tenantId, organizationId } as any,
					{ populate: ['timeSlots'] as any[] }
				);
				timeLogs = items.map((e) => this.serialize(e)) as TimeLog[];
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const query = this.typeOrmRepository.createQueryBuilder();

				// Set find options for the query
				query.setFindOptions({
					relations: { timeSlots: true }
				});

				// Add where clauses to the query
				query.where(p(`"${query.alias}"."id" IN (:...logIds)`), { logIds });
				query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
				query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });

				// Get the time logs from the database
				timeLogs = await query.getMany();
				break;
			}
		}

		if (isEmpty(timeLogs)) {
			throw new NotAcceptableException('No time logs found with the provided IDs');
		}

		// If user doesn't have permission to change selected employee, check manager access
		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			const currentEmployeeId = RequestContext.currentEmployeeId();

			// Extract unique employeeIds and teamIds from the fetched time logs. The caller's own logs are
			// left out: for logs without a team, `canManageEmployees` has no self case and would refuse them
			// to an employee who manages no team.
			const uniqueEmployeeIds = [...new Set(timeLogs.map((log) => log.employeeId))].filter(
				(employeeId) => !currentEmployeeId || employeeId !== currentEmployeeId
			);
			const uniqueTeamIds = [...new Set(timeLogs.map((log) => log.organizationTeamId).filter(Boolean))];

			// Check if user can manage all employees in the time logs
			const canManageAll = await this._managedEmployeeService.canManageEmployees(
				uniqueEmployeeIds,
				uniqueTeamIds
			);

			if (!canManageAll) {
				throw new NotAcceptableException('You do not have permission to delete time logs for these employees');
			}
		}

		// A feature that rules on time entries may refuse the deletion, before anything is deleted
		await this.assertDeleteAllowed({ timeLogs });

		// Invoke the command bus to delete the time logs, recording what each one held in its history
		return await this.commandBus.execute(new TimeLogDeleteCommand(timeLogs, forceDelete, {}));
	}

	/**
	 * Check if the provided date range is allowed.
	 *
	 * @param start - Start date
	 * @param end - End date
	 * @param organization - Organization object
	 * @returns {boolean} - Returns true if the date range is allowed, otherwise false.
	 */
	private allowDate(start: Date, end: Date, futureDateAllowed: boolean): boolean {
		// Check if the start date is before the end date
		if (!moment.utc(start).isBefore(moment.utc(end))) {
			return false;
		}
		// Check if future dates are allowed for the organization
		if (futureDateAllowed) {
			return true;
		}
		// Check if the end date is on or before the current date
		return moment(end).isSameOrBefore(moment());
	}

	/** Logs per slot-figures query (`loadTimeSlotFigures`): keeps the IN list within every database's limits. */
	private static readonly SLOT_FIGURES_CHUNK = 1000;

	private static readonly TASK_SELECT_FIELDS = {
		id: true,
		isActive: true,
		isArchived: true,
		tenantId: true,
		organizationId: true,
		number: true,
		prefix: true,
		title: true,
		description: true,
		status: true,
		priority: true,
		size: true,
		issueType: true,
		estimate: true,
		dueDate: true,
		startDate: true,
		resolvedAt: true,
		version: true,
		taskStatus: {
			name: true,
			value: true,
			description: true,
			icon: true,
			color: true,
			order: true,
			isCollapsed: true,
			isDefault: true
		}
	} as const;
}
