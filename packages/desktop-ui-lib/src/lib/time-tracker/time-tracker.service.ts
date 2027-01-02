import { HttpClient, HttpContext, HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import {
	IGetTasksStatistics,
	IOrganizationContact,
	IOrganizationContactCreateInput,
	IOrganizationProject,
	IOrganizationProjectCreateInput,
	IOrganizationTeam,
	IOrganizationTeamEmployee,
	IPagination,
	ITask,
	ITaskPriority,
	ITaskSize,
	ITaskSizeFindInput,
	ITasksStatistics,
	ITaskStatus,
	ITaskStatusFindInput,
	ITaskUpdateInput,
	ITimeLog,
	ITimeSlot,
	PermissionsEnum,
	TimeLogSourceEnum,
	TimeLogType
} from '@gauzy/contracts';
import { toParams } from '@gauzy/ui-core/common';
import * as moment from 'moment';
import { firstValueFrom, Observable, of, throwError } from 'rxjs';
import { catchError, map, shareReplay, tap } from 'rxjs/operators';
import { API_PREFIX } from '../constants';
import { LoggerService } from '../electron/services';
import { SKIP_ERROR_NOTIFICATION } from '../interceptors/skip-error-notification.token';
import { isApiForbidden, SKIP_FORBIDDEN_NOTIFICATION } from '../interceptors/skip-forbidden-notification.token';
import { isApiNotFound, SKIP_NOT_FOUND_NOTIFICATION } from '../interceptors/skip-not-found-notification.token';
import {
	ClientCacheService,
	EmployeeCacheService,
	ProjectCacheService,
	Store,
	TaskCacheService,
	TaskPriorityCacheService,
	TaskSizeCacheService,
	TaskStatisticsCacheService,
	TaskStatusCacheService,
	TeamsCacheService,
	TimeLogCacheService,
	TimeSlotCacheService,
	TimeTrackerDateManager
} from '../services';
import { UserOrganizationService } from './organization-selector/user-organization.service';

export interface IScreenshotUploadContext {
	timeSlotId: string;
	tenantId: string;
	organizationId: string;
	recordedAt: Date | string;
};

export interface IImageCreatePayload {
	b64Img: string,
	fileName: string
}

/** For a lookup whose caller takes a 404 for "deleted": no generic error toast for it (other errors still show one). */
const notFoundIsAnAnswer = (): HttpContext => new HttpContext().set(SKIP_NOT_FOUND_NOTIFICATION, true);

/** For a list the member's role may not read: the API's 403 is an empty list, with no generic error toast. */
const forbiddenIsEmpty = (): HttpContext => new HttpContext().set(SKIP_FORBIDDEN_NOTIFICATION, true);

/** How a list is read. */
export interface IListReadOptions {
	/** A read the user did not ask for: it reads past the cache (which keeps its answer), and a failure shows no message. */
	background?: boolean;
}

/** The request of a list: a background read's failure is nothing to tell the user. */
const listRead = (options?: IListReadOptions): HttpContext =>
	new HttpContext().set(SKIP_ERROR_NOTIFICATION, !!options?.background);

/** The empty client lists given for the API's 403, so the read that gets one knows to drop the client cache. */
const refusedClientAnswers = new WeakSet<object>();

@Injectable({
	providedIn: 'root'
})
export class TimeTrackerService {
	token = '';
	userId = '';
	employeeId = '';

	/**
	 * Promise-chain mutex that serializes timer state mutations.
	 * toggleApiStart / toggleApiStop / updateTimeLog / addTimeLog all funnel
	 * through _timerMutex so no two of them can run concurrently.  Without this
	 * guard, an offline-sync stop and an online session start can reach the server
	 * simultaneously, causing stopPreviousRunningTimers to override stoppedAt and
	 * trigger cascade deletion of adjacent timelogs.
	 */
	private _timerMutex: Promise<unknown> = Promise.resolve();

	/**
	 * Failsafe timeout for a single enqueued operation.
	 * Set to 2× the HTTP layer timeout so legitimate slow requests are never
	 * killed early, while a genuinely hung call still releases the chain.
	 */
	private static readonly _OP_TIMEOUT_MS = 120_000;

	/**
	 * Enqueue a timer API operation onto the serialization chain.
	 *
	 * Guarantees:
	 *  - Operations execute one at a time, in call order.
	 *  - A per-operation timeout (_OP_TIMEOUT_MS) releases the chain if the
	 *    underlying HTTP call never settles, preventing a permanent deadlock.
	 *  - Errors thrown by `fn` propagate to the caller unchanged; the mutex
	 *    chain itself never gets stuck regardless of failures.
	 *
	 * @param label  Short human-readable name logged at start / end / error.
	 * @param fn     Factory that returns the Promise to await.
	 */
	private _serialized<T>(label: string, fn: () => Promise<T>): Promise<T> {
		const result: Promise<T> = this._timerMutex.then(async () => {
			this._loggerService.info(`[TimerMutex] ▶ ${label}`);

			let timeoutId: ReturnType<typeof setTimeout> | undefined;

			const timeoutRace = new Promise<never>((_, reject) => {
				timeoutId = setTimeout(
					() =>
						reject(
							new Error(
								`[TimerMutex] "${label}" timed out after ${TimeTrackerService._OP_TIMEOUT_MS}ms — mutex released`
							)
						),
					TimeTrackerService._OP_TIMEOUT_MS
				);
			});

			try {
				return await Promise.race([fn(), timeoutRace]);
			} catch (error) {
				this._loggerService.error(`[TimerMutex] ✖ ${label}`, error);
				throw error;
			} finally {
				clearTimeout(timeoutId);
				this._loggerService.info(`[TimerMutex] ■ ${label} done`);
			}
		});

		// Absorb rejection on the mutex chain so the next queued operation is
		// never blocked by the failure of a previous one.  The caller receives
		// the real rejection via `result`.
		this._timerMutex = result.catch(() => {});
		return result;
	}

	constructor(
		private readonly http: HttpClient,
		private readonly _clientCacheService: ClientCacheService,
		private readonly _taskCacheService: TaskCacheService,
		private readonly _taskStatisticsCacheService: TaskStatisticsCacheService,
		private readonly _projectCacheService: ProjectCacheService,
		private readonly _timeSlotCacheService: TimeSlotCacheService,
		private readonly _employeeCacheService: EmployeeCacheService,
		private readonly _userOrganizationService: UserOrganizationService,
		private readonly _timeLogService: TimeLogCacheService,
		private readonly _loggerService: LoggerService,
		private readonly _store: Store,
		private readonly _taskStatusCacheService: TaskStatusCacheService,
		private readonly _teamsCacheService: TeamsCacheService,
		private readonly _taskPriorityCacheService: TaskPriorityCacheService,
		private readonly _taskSizeCacheService: TaskSizeCacheService
	) {}

	createAuthorizationHeader(headers: Headers) {
		headers.append('Authorization', 'Basic ' + btoa('username:password'));
	}

	async getTasks(values) {
		const request = {
			where: {
				organizationId: values.organizationId,
				tenantId: values.tenantId,
				...(values.projectId
					? {
							projectId: values.projectId
						}
					: {}),
				...(values.organizationTeamId && {
					teams: {
						id: values.organizationTeamId
					}
				})
			},
			relations: [
				'project',
				'tags',
				'teams',
				'teams.members',
				'teams.members.employee',
				'teams.members.employee.user',
				'organizationSprint',
				'taskStatus',
				'taskSize',
				'taskPriority'
			],
			join: {
				alias: 'task',
				leftJoinAndSelect: {
					members: 'task.members',
					user: 'members.user'
				}
			}
		};
		let tasks$ = this._taskCacheService.getValue(request);
		if (!tasks$) {
			tasks$ = this.http
				.get(`${API_PREFIX}/tasks/employee/${values.employeeId}`, {
					params: toParams(request)
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);
			this._taskCacheService.setValue(tasks$, request);
		}
		return firstValueFrom(tasks$) as Promise<ITask[]>;
	}

	async getPaginatedTasks(
		values: {
			organizationId: string;
			tenantId: string;
			projectId?: string;
			organizationTeamId?: string;
			employeeId: string;
			take: number;
			skip: number;
			searchTerm: string;
		},
		options?: IListReadOptions
	): Promise<IPagination<ITask>> {
		const {
			organizationId,
			tenantId,
			projectId,
			organizationTeamId,
			employeeId,
			take,
			skip,
			searchTerm: title
		} = values;

		const request = {
			where: {
				organizationId,
				tenantId,
				...(projectId && { projectId }),
				...(organizationTeamId && { teams: [organizationTeamId] }),
				...(title && { title }),
				members: { id: employeeId }
			},
			relations: [
				'members',
				'members.user',
				'project',
				'tags',
				'teams',
				'teams.members',
				'teams.members.employee',
				'teams.members.employee.user',
				'organizationSprint',
				'taskStatus',
				'taskSize',
				'taskPriority'
			],
			join: {
				alias: 'task',
				leftJoin: {
					members: 'task.members',
					user: 'members.user'
				}
			},
			order: { updatedAt: 'DESC' },
			take,
			skip
		};

		let tasks$ = options?.background ? null : this._taskCacheService.getValue(request);

		if (!tasks$) {
			tasks$ = this.http
				.get<IPagination<ITask>>(`${API_PREFIX}/tasks/pagination`, {
					params: toParams(request),
					context: listRead(options)
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);

			this._taskCacheService.setValue(tasks$, request);
		}

		return firstValueFrom(tasks$) as Promise<IPagination<ITask>>;
	}

	/**
	 * Fetch tasks statistics via POST request
	 *
	 * @param values
	 * @param options
	 * @returns
	 */
	public async getTasksStatistics(values: IGetTasksStatistics, options?: IListReadOptions) {
		const request: IGetTasksStatistics = {
			organizationId: values.organizationId,
			tenantId: values.tenantId,
			taskIds: values.taskIds,
			startDate: moment(0).utc().toISOString(),
			endDate: TimeTrackerDateManager.endToday,
			todayStart: TimeTrackerDateManager.startToday,
			todayEnd: TimeTrackerDateManager.endToday,
			...(values.projectId ? { projectId: values.projectId } : {})
		};

		const cacheReference = {
			taskIds: values.taskIds,
			projectId: values.projectId
		};
		let tasksStatistics$ = options?.background ? null : this._taskStatisticsCacheService.getValue(cacheReference);

		if (!tasksStatistics$) {
			// Fetch tasks statistics
			tasksStatistics$ = this.http
				.post<ITasksStatistics[]>(`${API_PREFIX}/timesheet/statistics/tasks`, request, {
					context: listRead(options)
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);

			// Set the tasks statistics in the cache
			this._taskStatisticsCacheService.setValue(tasksStatistics$, cacheReference);
		}

		// Return the tasks statistics
		return firstValueFrom(tasksStatistics$) as Promise<ITasksStatistics[]>;
	}

	async getEmployees(values) {
		const params = {
			data: JSON.stringify({
				relations: ['user'],
				findInput: {
					organization: {
						id: values.organizationId
					}
				}
			})
		};
		let employee$ = this._employeeCacheService.getValue(params);
		if (!employee$) {
			employee$ = this.http
				.get(`${API_PREFIX}/employee/${values.employeeId}`, {
					params: toParams(params)
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);
			this._employeeCacheService.setValue(employee$, params);
		}
		return firstValueFrom(employee$);
	}

	async getProjects(values) {
		const params = {
			organizationId: values.organizationId,
			employeeId: values.employeeId,
			tenantId: values.tenantId,
			...(values.organizationContactId
				? {
						organizationContactId: values.organizationContactId
					}
				: {}),
			...(values.organizationTeamId && {
				organizationTeamId: values.organizationTeamId
			})
		};
		let projects$ = this._projectCacheService.getValue(params);
		if (!projects$) {
			projects$ = this.http
				.get(`${API_PREFIX}/organization-projects/employee/${values.employeeId}`, {
					params: toParams(params)
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);
			this._projectCacheService.setValue(projects$, params);
		}
		return firstValueFrom(projects$) as Promise<IOrganizationProject[]>;
	}

	async getPaginatedProjects(values, options?: IListReadOptions) {
		const { organizationId, tenantId, employeeId, organizationTeamId, organizationContactId, skip, take, name } =
			values;

		// Prepare the parameters
		const params = {
			where: {
				organizationId,
				tenantId,
				...(employeeId && { members: { employeeId } }),
				...(organizationContactId && { organizationContactId }),
				...(organizationTeamId && { teams: { id: organizationTeamId } }),
				...(name && { name })
			},
			skip,
			take
		};

		// Check for cached projects
		let projects$ = options?.background ? null : this._projectCacheService.getValue(params);
		if (!projects$) {
			// If not cached, make HTTP request and cache result
			projects$ = this.http
				.get<IPagination<IOrganizationProject>>(`${API_PREFIX}/organization-projects/pagination`, {
					params: toParams(params),
					context: listRead(options)
				})
				.pipe(shareReplay(1));

			this._projectCacheService.setValue(projects$, params);
		}

		// Return the first emitted value from the observable
		return firstValueFrom(projects$) as Promise<IPagination<IOrganizationProject>>;
	}

	/**
	 * Whether the member may read the organization's clients (ORG_CONTACT_VIEW). A role may track time without it, and
	 * the timer then shows no client rather than an error. Until the role's permissions are known the API is asked, and
	 * its refusal is read as no client too.
	 */
	private _mayReadClients(): boolean {
		const permissions = this._store.userRolePermissions;
		if (!permissions?.length) {
			return true;
		}
		return this._store.hasPermission(PermissionsEnum.ORG_CONTACT_VIEW);
	}

	/**
	 * Takes the API's own 403 on a client list for the empty list, for the caller and for the client cache's copy alike
	 * (the cache also stores the answer in local storage by reading it), so no subscriber gets an error for it. Any
	 * other error still fails.
	 */
	private _emptyOnRefusal<T extends object>(empty: () => T) {
		return catchError<T, Observable<T>>((error: unknown) => {
			if (!isApiForbidden(error)) {
				return throwError(() => error);
			}
			const answer = empty();
			refusedClientAnswers.add(answer);
			return of(answer);
		});
	}

	/**
	 * Reads a client list. A refused read is not kept: the client cache is cleared before the caller gets the empty
	 * list, so a read right after asks the API again and picks up a permission granted since. The cache subscribed
	 * first, so it has stored the refused answer by then, and the clearing removes that copy too.
	 */
	private async _readClients<T extends object>(clients$: Observable<T>): Promise<T> {
		const answer = await firstValueFrom(clients$);
		if (refusedClientAnswers.has(answer)) {
			this._clientCacheService.clear();
		}
		return answer;
	}

	async getClient(values): Promise<IOrganizationContact[]> {
		if (!this._mayReadClients()) {
			return [];
		}
		const params = {
			organizationId: values.organizationId
		};
		let clients$ = this._clientCacheService.getValue(params);
		if (!clients$) {
			clients$ = this.http
				.get(`${API_PREFIX}/organization-contact/employee/${values.employeeId}`, {
					params,
					context: forbiddenIsEmpty()
				})
				.pipe(
					map((response: any) => response),
					this._emptyOnRefusal<IOrganizationContact[]>(() => []),
					shareReplay(1)
				);
			this._clientCacheService.setValue(clients$, params);
		}
		return this._readClients(clients$ as Observable<IOrganizationContact[]>);
	}

	async getPaginatedClients(values): Promise<IPagination<IOrganizationContact>> {
		if (!this._mayReadClients()) {
			return { items: [], total: 0 };
		}
		const params = toParams(values);
		let clients$ = this._clientCacheService.getValue(params);
		if (!clients$) {
			clients$ = this.http
				.get<IPagination<IOrganizationContact>>(`${API_PREFIX}/organization-contact/pagination`, {
					params,
					context: forbiddenIsEmpty()
				})
				.pipe(
					this._emptyOnRefusal<IPagination<IOrganizationContact>>(() => ({ items: [], total: 0 })),
					shareReplay(1)
				);
			this._clientCacheService.setValue(clients$, params);
		}
		return this._readClients(clients$ as Observable<IPagination<IOrganizationContact>>);
	}

	/** The current user, with the organization's tracking settings; `fresh` reads them past the cache. */
	getUserDetail(options?: { fresh?: boolean }) {
		return this._userOrganizationService.detail(options);
	}

	async getTimeLogs() {
		const {
			organizationId,
			tenantId,
			user: {
				employee: { id: employeeId }
			}
		} = this._store;

		let timeLogs$ = this._timeLogService.getValue('counts');
		if (!timeLogs$) {
			timeLogs$ = this.http
				.get(`${API_PREFIX}/timesheet/statistics/counts`, {
					params: toParams({
						tenantId,
						organizationId,
						employeeIds: [employeeId],
						todayStart: TimeTrackerDateManager.startToday,
						todayEnd: TimeTrackerDateManager.endToday,
						startDate: TimeTrackerDateManager.startWeek,
						endDate: TimeTrackerDateManager.endWeek
					})
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);
			this._timeLogService.setValue(timeLogs$, 'counts');
		}
		return firstValueFrom(timeLogs$);
	}

	/**
	 * The time log, or null when the server no longer has it (deleted from another place, or straight from the
	 * database): callers decide what a missing log means instead of every refresh and sync failing with a 404.
	 */
	async getTimeLogById(timeLogId: string): Promise<ITimeLog | null> {
		const timeLog$ = this.http
			.get<ITimeLog>(`${API_PREFIX}/timesheet/time-log/${timeLogId}`, { context: notFoundIsAnAnswer() })
			.pipe(
				map((response: any) => response),
				shareReplay(1)
			);
		try {
			return await firstValueFrom(timeLog$);
		} catch (error) {
			if (isApiNotFound(error)) {
				this._loggerService.log.warn(`WARN: Time log ${timeLogId} no longer exists on the server`);
				return null;
			}
			throw error;
		}
	}

	/**
	 * The time slot with its screenshots, or null when the server no longer has it (deleted since it was captured).
	 */
	async getTimeSlot(values: { timeSlotId: string }): Promise<ITimeSlot | null> {
		const { timeSlotId } = values;
		if (!timeSlotId) {
			this._loggerService.log.warn('WARN: Time Slot ID should not be empty');
			return null;
		}
		this._loggerService.log.info(`Get Time Slot: ${moment().format()}`);
		const { tenantId, organizationId } = this._store;
		const params = toParams({
			tenantId,
			organizationId,
			relations: ['screenshots'],
			order: {
				createdAt: 'DESC',
				screenshots: {
					recordedAt: 'DESC'
				}
			}
		});
		let timeSlots$ = this._timeSlotCacheService.getValue(timeSlotId);
		if (!timeSlots$) {
			timeSlots$ = this.http
				.get<ITimeSlot>(`${API_PREFIX}/timesheet/time-slot/${timeSlotId}`, {
					params,
					context: notFoundIsAnAnswer()
				})
				.pipe(
					map((response: any) => response),
					shareReplay(1)
				);
			this._timeSlotCacheService.setValue(timeSlots$, timeSlotId);
		}
		try {
			return await firstValueFrom(timeSlots$);
		} catch (error) {
			// Deleted since it was captured: nothing to show or to attach screenshots to, which is not an error.
			if (isApiNotFound(error)) {
				this._loggerService.log.warn(`WARN: Time slot ${timeSlotId} no longer exists on the server`);
				return null;
			}
			throw error;
		}
	}

	/**
	 * Most recent time slot of the current employee that carries screenshots, read from the API.
	 *
	 * The desktop timer normally shows the screenshots of the last capture it stored locally; a fresh
	 * install has none yet, so this looks the slot up on the server instead (#8348). The search is
	 * limited to the last two days to keep the request small; the list endpoint answers oldest first.
	 */
	async getLatestTimeSlotWithScreenshots(): Promise<ITimeSlot | null> {
		const { tenantId, organizationId, user } = this._store;
		const employeeId = user?.employee?.id;
		if (!employeeId) {
			return null;
		}
		const params = toParams({
			tenantId,
			organizationId,
			employeeIds: [employeeId],
			startDate: TimeTrackerDateManager.startOfDaysAgo(1),
			endDate: TimeTrackerDateManager.endToday,
			relations: ['screenshots']
		});
		const timeSlots = await firstValueFrom(
			this.http.get<ITimeSlot[]>(`${API_PREFIX}/timesheet/time-slot`, { params })
		);
		const latest = [...(timeSlots ?? [])].reverse().find((timeSlot) => timeSlot?.screenshots?.length > 0);
		if (!latest) {
			return null;
		}
		// Newest screenshot first, like getTimeSlot() asks the API for, since the caller shows the first one.
		return {
			...latest,
			screenshots: [...latest.screenshots].sort(
				(a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
			)
		};
	}

	pingAw(host) {
		return firstValueFrom(this.http.get(host, { responseType: 'text' }));
	}

	toggleApiStart(values) {
		const options = {
			headers: new HttpHeaders({ timeout: `${15 * 1000}` })
		};
		const body = {
			description: values.description,
			isBillable: true,
			logType: TimeLogType.TRACKED,
			projectId: values.projectId,
			taskId: values.taskId,
			source: TimeLogSourceEnum.DESKTOP,
			manualTimeSlot: values.manualTimeSlot,
			organizationId: values.organizationId,
			tenantId: values.tenantId,
			organizationContactId: values.organizationContactId,
			isRunning: true,
			version: values.version,
			startedAt: moment(values.startedAt).utc().toISOString(),
			organizationTeamId: values.organizationTeamId
		};
		this._loggerService.log.info(`Toggle Start Timer Request: ${moment().format()}`, body);
		return this._serialized('toggleApiStart', () =>
			firstValueFrom(this.http.post(`${API_PREFIX}/timesheet/timer/start`, { ...body }, options))
		);
	}

	toggleApiStop(values) {
		const TIMEOUT = 15000;
		const API_URL = `${API_PREFIX}/timesheet/timer/stop`;

		// Destructuring with defaults
		const {
			organizationContactId = null,
			organizationTeamId = null,
			manualTimeSlot = null,
			description = null,
			projectId = null,
			version = null,
			taskId = null,
			organizationId,
			tenantId,
			startedAt,
			stoppedAt
		} = values;

		const options = {
			headers: new HttpHeaders({ timeout: TIMEOUT.toString() })
		};

		const body = {
			description,
			isBillable: true,
			logType: TimeLogType.TRACKED,
			source: TimeLogSourceEnum.DESKTOP,
			projectId,
			taskId,
			manualTimeSlot,
			organizationId,
			tenantId,
			organizationContactId,
			isRunning: false,
			version,
			startedAt: moment(startedAt).utc().toISOString(),
			stoppedAt: moment(stoppedAt).utc().toISOString(),
			organizationTeamId
		};

		// Log request details
		this._loggerService.info<any>(`Toggle Stop Timer Request: ${moment().format()}`, body);

		return this._serialized('toggleApiStop', () => {
			try {
				return firstValueFrom(this.http.post<ITimeLog>(API_URL, body, options));
			} catch (error) {
				this._loggerService.error<any>(`Error stopping timer: ${moment().format()}`, {
					error,
					requestBody: body
				});
				throw error;
			}
		});
	}

	updateTimeLog(timeLogId: string, payload: Partial<ITimeLog>) {
		const TIMEOUT = 15000;
		const API_URL = `${API_PREFIX}/timesheet/time-log/${timeLogId}`;

		// Guard: a null organizationId causes the server to silently move the timelog to a
		// null-org timesheet, making it invisible in the dashboard without any error or deletion.
		if (!this._store.organizationId || !this._store.tenantId) {
			const msg = `updateTimeLog aborted for ${timeLogId}: organizationId or tenantId is null in store`;
			this._loggerService.log.warn(msg);
			throw new Error(msg);
		}

		const timeLogPayload: Partial<ITimeLog> = {
			...(payload.startedAt ? { startedAt: moment(payload.startedAt).utc().toDate() } : {}),
			stoppedAt: moment(payload.stoppedAt).utc().toDate(),
			...(payload.isRunning !== undefined ? { isRunning: payload.isRunning } : {}),
			isBillable: true,
			logType: TimeLogType.TRACKED,
			source: TimeLogSourceEnum.DESKTOP,
			tenantId: this._store.tenantId,
			organizationId: this._store.organizationId,
			employeeId: this._store.user?.employee?.id,
			...(payload.organizationContactId ? { organizationContactId: payload.organizationContactId } : {}),
			...(payload.description ? { description: payload.description } : {}),
			...(payload.taskId ? { taskId: payload.taskId } : {}),
			...(payload.projectId ? { projectId: payload.projectId } : {})
		};
		const options = {
			headers: new HttpHeaders({ timeout: TIMEOUT.toString() })
		};
		this._loggerService.log.info(`Update Time Log Request: ${timeLogId} ${moment().format()}`, timeLogPayload);
		return this._serialized(`updateTimeLog:${timeLogId}`, () =>
			firstValueFrom(this.http.put<ITimeLog>(API_URL, timeLogPayload, options))
		);
	}

	addTimeLog(payload: Partial<ITimeLog>) {
		const TIMEOUT = 15000;
		const API_URL = `${API_PREFIX}/timesheet/time-log`;

		// Guard: a null organizationId causes the server to silently move the timelog to a
		// null-org timesheet, making it invisible in the dashboard without any error or deletion.
		if (!this._store.organizationId || !this._store.tenantId) {
			const msg = `addTimeLog aborted: organizationId or tenantId is null in store`;
			this._loggerService.log.warn(msg);
			throw new Error(msg);
		}

		const timeLogPayload: Partial<ITimeLog> = {
			startedAt: moment(payload.startedAt).utc().toDate(),
			stoppedAt: moment(payload.stoppedAt).utc().toDate(),
			isBillable: true,
			logType: TimeLogType.TRACKED,
			source: TimeLogSourceEnum.DESKTOP,
			tenantId: this._store.tenantId,
			organizationId: this._store.organizationId,
			employeeId: this._store.user?.employee?.id,
			...(payload.organizationContactId ? { organizationContactId: payload.organizationContactId } : {}),
			...(payload.description ? { description: payload.description } : {}),
			...(payload.taskId ? { taskId: payload.taskId } : {}),
			...(payload.projectId ? { projectId: payload.projectId } : {})
		};

		const options = {
			headers: new HttpHeaders({ timeout: TIMEOUT.toString() })
		};
		this._loggerService.log.info(`Add Time Log Request: ${moment().format()}`, timeLogPayload);
		return this._serialized('addTimeLog', () =>
			firstValueFrom(this.http.post<ITimeLog>(API_URL, timeLogPayload, options))
		);
	}

	deleteTimeSlot(values) {
		const params = toParams({
			ids: [values.timeSlotId],
			tenantId: values.tenantId,
			organizationId: values.organizationId
		});

		return firstValueFrom(
			this.http.delete(`${API_PREFIX}/timesheet/time-slot`, {
				params
			})
		);
	}

	deleteTimeSlots(values) {
		const params = toParams({
			ids: [...values.timeslotIds],
			tenantId: values.tenantId,
			organizationId: values.organizationId
		});

		return firstValueFrom(
			this.http.delete(`${API_PREFIX}/timesheet/time-slot`, {
				params
			})
		);
	}

	getInvalidTimeLog(values) {
		return firstValueFrom(
			this.http.get(`${API_PREFIX}/timesheet/time-log/`, {
				params: {
					tenantId: values.tenantId,
					organizationId: values.organizationId,
					employeeId: values.employeeId,
					source: TimeLogSourceEnum.DESKTOP
				}
			})
		);
	}

	deleteInvalidTimeLog(values) {
		const params = toParams({
			logIds: values.timeLogIds
		});

		return firstValueFrom(
			this.http.delete(`${API_PREFIX}/timesheet/time-log`, {
				params
			})
		);
	}

	getTimerStatus(values) {
		return firstValueFrom(
			this.http.get(`${API_PREFIX}/timesheet/timer/status`, {
				params: {
					tenantId: values.tenantId,
					organizationId: values.organizationId,
					relations: ['employee', 'employee.user'],
					todayStart: TimeTrackerDateManager.startToday,
					todayEnd: TimeTrackerDateManager.endToday
				}
			})
		);
	}

	pushToTimeSlot(values) {
		console.log('✅ - TimeSlot', values);
		const params = {
			employeeId: values.employeeId,
			projectId: values.projectId,
			duration: values.duration,
			keyboard: values.keyboard,
			mouse: values.mouse,
			overall: values.overall,
			startedAt: values.startedAt,
			activities: values.activities,
			timeLogId: values.timeLogId,
			organizationId: values.organizationId,
			tenantId: values.tenantId,
			organizationContactId: values.organizationContactId,
			recordedAt: moment(values.recordedAt).utc().toISOString(),
			...(values.timesheetId && { timesheetId: values.timesheetId })
		};

		console.log('Params', params);

		return firstValueFrom(
			this.http.post(`${API_PREFIX}/timesheet/time-slot`, params).pipe(
				catchError((error) => {
					error.error = {
						...error.error,
						params: JSON.stringify(params)
					};
					return throwError(() => new Error(error));
				})
			)
		);
	}

	uploadImages(values: IScreenshotUploadContext, img: IImageCreatePayload): Promise<any> {
		const TIMEOUT = 60 * 1000; // Max 60 sec to upload images
		const formData = new FormData();
		const contentType = 'image/png';
		const b64Data = img.b64Img;
		const blob = this.b64toBlob(b64Data, contentType);
		formData.append('file', blob, img.fileName);
		formData.append('timeSlotId', values.timeSlotId);
		formData.append('tenantId', values.tenantId);
		formData.append('organizationId', values.organizationId);
		formData.append('recordedAt', moment(values.recordedAt).utc().toISOString());

		const options = {
			headers: new HttpHeaders({ timeout: TIMEOUT.toString() })
		};

		return firstValueFrom(
			this.http.post(`${API_PREFIX}/timesheet/screenshot`, formData, options).pipe(
				catchError((error) => {
					error.error = {
						...error.error,
						params: JSON.stringify(formData)
					};
					return throwError(() => new Error(error));
				})
			)
		);
	}

	b64toBlob = (b64Data, contentType = '', sliceSize = 512) => {
		const byteCharacters = atob(b64Data);
		const byteArrays = [];

		for (let offset = 0; offset < byteCharacters.length; offset += sliceSize) {
			const slice = byteCharacters.slice(offset, offset + sliceSize);

			const byteNumbers = new Array(slice.length);
			for (let i = 0; i < slice.length; i++) {
				byteNumbers[i] = slice.charCodeAt(i);
			}

			const byteArray = new Uint8Array(byteNumbers);
			byteArrays.push(byteArray);
		}

		const blob = new Blob(byteArrays, { type: contentType });
		return blob;
	};

	convertToSlug(text: string) {
		return text
			.toString()
			.toLowerCase()
			.replace(/\s+/g, '-') // Replace spaces with -
			.replace(/\-\-+/g, '-') // Replace multiple - with single -
			.replace(/^-+/, '') // Trim - from start of text
			.replace(/-+$/, ''); // Trim - from end of text
	}

	async pingServer(values) {
		try {
			await this.pingApi(values);
			return true;
		} catch (error) {
			if (error.status === 404) {
				return true;
			}
			return false;
		}
	}

	pingApi(values) {
		return firstValueFrom(this.http.get(values.apiHost));
	}

	saveNewTask(values, payload) {
		return firstValueFrom(
			this.http.post(`${API_PREFIX}/tasks`, payload).pipe(
				tap(() => this._taskCacheService.clear()),
				catchError((error) => {
					error.error = {
						...error.error
					};
					return throwError(() => new Error(error));
				})
			)
		);
	}

	createNewProject(createInput: IOrganizationProjectCreateInput, data): Promise<IOrganizationProject> {
		return firstValueFrom(
			this.http
				.post<IOrganizationProject>(`${API_PREFIX}/organization-projects`, createInput)
				.pipe(tap(() => this._projectCacheService.clear()))
		);
	}

	createNewContact(input: IOrganizationContactCreateInput, values): Promise<IOrganizationContact> {
		return firstValueFrom(
			this.http.post<IOrganizationContact>(`${API_PREFIX}/organization-contact`, input).pipe(
				tap(() => this._clientCacheService.clear()),
				catchError((error) => {
					error.error = {
						...error.error
					};
					return throwError(() => new Error(error));
				})
			)
		);
	}

	public async updateTask(id: string, taskUpdateInput: ITaskUpdateInput) {
		return firstValueFrom(
			this.http.put<IOrganizationContact>(`${API_PREFIX}/tasks/${id}`, taskUpdateInput).pipe(
				tap(() => this._taskCacheService.clear()),
				tap(() => this._taskStatusCacheService.clear()),
				catchError((error) => {
					error.error = {
						...error.error
					};
					return throwError(() => new Error(error));
				})
			)
		);
	}

	public async statuses(params: ITaskStatusFindInput): Promise<ITaskStatus[]> {
		let taskStatuses$ = this._taskStatusCacheService.getValue(params);
		if (!taskStatuses$) {
			taskStatuses$ = this.http
				.get<IPagination<ITaskStatus>>(`${API_PREFIX}/task-statuses`, {
					params: toParams({ ...params })
				})
				.pipe(
					map((res) => res.items),
					shareReplay(1)
				);
			this._taskStatusCacheService.setValue(taskStatuses$, params);
		}
		return firstValueFrom(taskStatuses$);
	}

	public async updateOrganizationTeamEmployee(
		employeeId: string,
		values: Partial<IOrganizationTeamEmployee>
	): Promise<any> {
		const params = {
			organizationId: values.organizationId,
			activeTaskId: values.activeTaskId,
			organizationTeamId: values.organizationTeamId,
			tenantId: values.tenantId
		};
		return firstValueFrom(
			this.http.put(`${API_PREFIX}/organization-team-employee/${employeeId}/active-task`, params)
		);
	}

	public async getTeams(values?: any): Promise<IOrganizationTeam[]> {
		const params = {
			where: {
				organizationId: this._store.organizationId,
				tenantId: this._store.tenantId,
				...(values?.projectId && {
					projects: {
						id: values.projectId
					}
				})
			},
			relations: ['projects']
		};
		let teams$ = this._teamsCacheService.getValue(params);
		if (!teams$) {
			teams$ = this.http
				.get<IPagination<IOrganizationTeam>>(`${API_PREFIX}/organization-team/me`, {
					params: toParams({ ...params })
				})
				.pipe(
					map((res) => res.items),
					shareReplay(1)
				);
			this._teamsCacheService.setValue(teams$, params);
		}
		return firstValueFrom(teams$) as Promise<IOrganizationTeam[]>;
	}

	public async getPaginatedTeams(values?: any): Promise<IPagination<IOrganizationTeam>> {
		const { employeeId, projectId, skip, take, name } = values ?? {};

		// Prepare the query parameters
		const params = {
			where: {
				organizationId: this._store.organizationId,
				tenantId: this._store.tenantId,
				...(employeeId && { members: { employeeId } }),
				...(projectId && { projects: { id: projectId } }),
				...(name && { name })
			},
			relations: ['projects', 'members.role', 'members.employee.user'],
			skip,
			take
		};

		// Retrieve cached teams if available
		let teams$ = this._teamsCacheService.getValue(params);
		if (!teams$) {
			// If not cached, make HTTP request and cache the result
			teams$ = this.http
				.get<IPagination<IOrganizationTeam>>(`${API_PREFIX}/organization-team/pagination`, {
					params: toParams(params)
				})
				.pipe(shareReplay(1));

			this._teamsCacheService.setValue(teams$, params);
		}

		// Return the first emitted value from the observable
		return firstValueFrom(teams$) as Promise<IPagination<IOrganizationTeam>>;
	}

	public async taskSizes(): Promise<ITaskSize[]> {
		const params: ITaskSizeFindInput = {
			organizationId: this._store.organizationId,
			tenantId: this._store.tenantId
		};
		let taskSizes$ = this._taskSizeCacheService.getValue(params);
		if (!taskSizes$) {
			taskSizes$ = this.http
				.get<IPagination<ITaskSize>>(`${API_PREFIX}/task-sizes`, {
					params: toParams({ ...params })
				})
				.pipe(
					map((res) => res.items),
					shareReplay(1)
				);
			this._taskSizeCacheService.setValue(taskSizes$, params);
		}
		return firstValueFrom(taskSizes$);
	}

	public async taskPriorities(): Promise<ITaskPriority[]> {
		const params: ITaskSizeFindInput = {
			organizationId: this._store.organizationId,
			tenantId: this._store.tenantId
		};
		let taskPriorities$ = this._taskPriorityCacheService.getValue(params);
		if (!taskPriorities$) {
			taskPriorities$ = this.http
				.get<IPagination<ITaskPriority>>(`${API_PREFIX}/task-priorities`, {
					params: toParams({ ...params })
				})
				.pipe(
					map((res) => res.items),
					shareReplay(1)
				);
			this._taskPriorityCacheService.setValue(taskPriorities$, params);
		}
		return firstValueFrom(taskPriorities$);
	}
}
