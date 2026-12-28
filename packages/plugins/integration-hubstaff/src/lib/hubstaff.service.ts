import {
	Injectable,
	BadRequestException,
	ForbiddenException,
	HttpException,
	HttpStatus,
	Logger,
	NotFoundException
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { AsyncLocalStorage } from 'async_hooks';
import { CommandBus, ICommand } from '@nestjs/cqrs';
import { AxiosError, AxiosResponse, isAxiosError } from 'axios';
import { catchError, firstValueFrom, lastValueFrom, map, switchMap } from 'rxjs';
import * as moment from 'moment';
import { Between, EntityManager, FindOneOptions, In, MoreThanOrEqual, Raw } from 'typeorm';
import { environment as env, isBetterSqlite3, isSqlite } from '@gauzy/config';
import { isEmpty, isNotEmpty, isObject } from '@gauzy/utils';
import {
	IIntegrationTenant,
	IntegrationEnum,
	IntegrationEntity,
	IIntegrationMap,
	IIntegrationSetting,
	RolesEnum,
	ContactType,
	CurrenciesEnum,
	ProjectBillingEnum,
	TimeLogSourceEnum,
	IIntegrationEntitySetting,
	IDateRangeActivityFilter,
	ITimeLog,
	ComponentLayoutStyleEnum,
	ActivityType,
	OrganizationProjectBudgetTypeEnum,
	OrganizationContactBudgetTypeEnum,
	IActivity,
	ID,
	ICreateHubstaffIntegrationInput,
	IHubstaffOrganization,
	IHubstaffProject,
	IHubstaffProjectResponse,
	IHubstaffRunIssue,
	IHubstaffTimeSlotActivity,
	IHubstaffLogFromTimeSlots,
	IOrganization,
	IOrganizationCreateInput,
	IOrganizationUpdateInput,
	ActorTypeEnum,
	HubstaffAuthorizationState,
	TimesheetStatus
} from '@gauzy/contracts';
import {
	EmployeeCreateCommand,
	EmployeeGetCommand,
	IntegrationMap,
	IntegrationMapService,
	IntegrationMapSyncActivityCommand,
	IntegrationMapSyncEntityCommand,
	IntegrationMapSyncOrganizationCommand,
	OrganizationCreateCommand,
	OrganizationUpdateCommand,
	IntegrationMapSyncProjectCommand,
	IntegrationMapSyncScreenshotCommand,
	IntegrationMapSyncTaskCommand,
	IntegrationMapSyncTimeLogCommand,
	IntegrationService,
	IntegrationMapSyncTimeSlotCommand,
	IntegrationSettingService,
	UserService,
	RoleService,
	OrganizationService,
	IntegrationTenantService,
	IntegrationTenantSyncService,
	IntegrationTenantUpdateOrCreateCommand,
	TimeLogDeleteCommand,
	TimeLogHistoryActor,
	TimeLogService,
	TimeLogUpdateCommand,
	Timesheet,
	TimesheetRecalculateCommand,
	TimeSlot,
	OrganizationContact,
	OrganizationContactCreateCommand,
	RequestContext,
	DEFAULT_ENTITY_SETTINGS,
	PROJECT_TIED_ENTITIES,
	runOutsideOrganizationBoundary,
	integratedUserPassword
} from '@gauzy/core';
import { HUBSTAFF_AUTHORIZATION_URL } from './hubstaff.config';
import { HubstaffSyncStateService } from './hubstaff-sync-state.service';
import {
	describeHubstaffFailure,
	formatHubstaffFailure,
	HubstaffListTooLongException,
	HubstaffRequestException,
	isHubstaffRefusal,
	keepHubstaffRefusal
} from './hubstaff-error';
import {
	HubstaffAccess,
	HubstaffBearerAccess,
	HubstaffConnectionAccess,
	HubstaffCredentialService,
	IHubstaffAccessTokenResponse
} from './hubstaff-credential.service';
import { HUBSTAFF_MAX_PAGES, HubstaffApiClient, IHubstaffListBound } from './hubstaff-api.client';
import type { IHubstaffSyncedEntities } from './hubstaff-sync-run.definition';
import { HubstaffWaitBudget } from './hubstaff-request-pacer';
import { absentAsNull, HubstaffSingleFlight, IHubstaffRoundedBudget, roundedBudget } from './hubstaff-records';
import {
	activityWindows,
	HubstaffSessionIssue,
	IHubstaffStoredLog,
	planExtension,
	sessionsByProject,
	sessionsFromSlots,
	splitAtWindowEnd,
	uniqueSlots
} from './hubstaff-time-import';
import { clientNameKey, HubstaffClientIssue, HubstaffClientLinking } from './hubstaff-client-linking';

export type { HubstaffAccess, IHubstaffAccessTokenResponse } from './hubstaff-credential.service';

/**
 * The names a Hubstaff run's result members are counted under in the `integration_tenant.synced` fact.
 */
const HUBSTAFF_SYNC_COUNTED: Readonly<Record<string, string>> = {
	projectsMap: 'project',
	tasks: 'task',
	activities: 'activity',
	screenshots: 'screenshot',
	clients: 'client'
};

/**
 * How many records of each kind one automatic run handled, read off what `autoSync` answers.
 *
 * Each entity setting answers an object of arrays — the projects, tasks, time logs, screenshots or clients it
 * synchronised, some of them nested per project — so each member is counted flat, and only counts leave the run.
 *
 * @param results What the run's entity settings answered.
 * @returns The counts, keyed by entity.
 */
export function hubstaffSyncCounts(results: ReadonlyArray<Record<string, unknown> | undefined>): Record<string, number> {
	const counts: Record<string, number> = {};

	for (const result of results ?? []) {
		for (const [member, entity] of Object.entries(HUBSTAFF_SYNC_COUNTED)) {
			const value = result?.[member];

			if (Array.isArray(value)) {
				counts[entity] = (counts[entity] ?? 0) + value.flat(Infinity).filter((item) => item !== undefined && item !== null).length;
			}
		}
	}

	return counts;
}

/** The actor the history of time logs names for what an import changes in them. */
const HUBSTAFF_SYNC_ACTOR: TimeLogHistoryActor = { type: ActorTypeEnum.System, name: 'Hubstaff sync' };

/** A session to store, with the person, project and task it belongs to. */
interface IHubstaffSessionToStore {
	sourceId: string;
	employee: IIntegrationMap;
	projectId: ID;
	taskId: ID | null;
	startedAt: Date;
	stoppedAt: Date;
	timeSlots: IHubstaffTimeSlotActivity[];
}

/** The connection a session is imported through. */
interface IHubstaffImportScope {
	integrationId: ID;
	organizationId: ID;
	tenantId: ID;
}

/** A Hubstaff time log stored for a session's person, with when this connection last imported time into it. */
interface IHubstaffStoredTime {
	log: IHubstaffStoredLog;
	/** The latest write of a map of this connection to the log; none when this connection did not import it. */
	importedAt?: number;
}

/** Thrown when a log to grow was changed or locked since it was read; nothing of the session is written. */
class HubstaffLogChangedSinceRead extends Error {
	constructor(readonly reason: HubstaffSessionIssue) {
		super(`The time log was ${reason} since it was read`);
	}
}

/** Whether a timesheet's time may no longer change: approved, or billed to the client. */
function isLockedTimesheet(timesheet?: { status?: string; isBilled?: boolean } | null): boolean {
	return timesheet?.status === TimesheetStatus.APPROVED || timesheet?.isBilled === true;
}

/** Whether a person changed a log after this connection last imported time into it. */
function isEditedSince(log: { editedAt?: Date | string | null; updatedAt?: Date | string | null }, importedAt?: number): boolean {
	if (log.editedAt) {
		return true;
	}
	return importedAt !== undefined && log.updatedAt != null && new Date(log.updatedAt).getTime() > importedAt;
}

/** The synced projects by their Hubstaff id. */
export function projectsBySourceId(projectsMap: ReadonlyArray<Pick<IIntegrationMap, 'sourceId' | 'gauzyId'>>): Map<string, ID> {
	return new Map(projectsMap.map((project) => [String(project.sourceId), project.gauzyId]));
}

/** Where the records a run leaves go, while a run imports (see `HubstaffService.collectIssues`). */
const RUN_ISSUES = new AsyncLocalStorage<(issue: IHubstaffRunIssue) => void>();

/** Whether, while a run imports, a write of a new record and its map failed (see `HubstaffService.storeWithMap`). */
const RUN_WRITES = new AsyncLocalStorage<{ unmapped: boolean }>();

/**
 * Waits for every one of some imports started together, then fails with the first failure, if any: no import goes on
 * after the step it belongs to failed, while the step is tried again or the run ends. A refusal of Hubstaff's
 * ({@link isHubstaffRefusal}) comes before any other failure, in whichever import: it decides how the run ends (the
 * connection is to be authorized again, a limit waited out), where another failure is tried again.
 *
 * @param work The imports.
 * @returns What each answered, in order.
 */
export async function settledAll<T>(work: Iterable<Promise<T>>): Promise<T[]> {
	const results = await Promise.allSettled(work);
	const failures = results
		.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
		.map(({ reason }) => reason);
	if (failures.length) {
		throw failures.find(isHubstaffRefusal) ?? failures[0];
	}
	return results.map((result) => (result as PromiseFulfilledResult<T>).value);
}

/** A failure a run's step is not to be tried again for (the operation runtime reads `retryable`). */
function notToBeTriedAgain(error: unknown): unknown {
	const failure = error instanceof Error ? error : new Error(String(error));
	return Object.assign(failure, { retryable: false });
}

/** A read that locks its row until the transaction ends, where the database locks rows (not SQLite: one writer). */
function rowLock(): Pick<FindOneOptions, 'lock'> {
	return isSqlite() || isBetterSqlite3() ? {} : { lock: { mode: 'pessimistic_write' } };
}

/** How long one of the platform's time slots lasts: it merges the slots of one person and ten minutes into one. */
const TIME_SLOT_MS = 10 * 60_000;

/**
 * A date column within `(after, upTo]`. SQLite keeps dates as text, in more than one format: they are compared as
 * dates there, as the platform compares them.
 */
function dateWithin(name: string, after: Date, upTo: Date) {
	const sqlite = isSqlite() || isBetterSqlite3();
	return Raw(
		(column) =>
			sqlite
				? `julianday(${column}) > julianday(:${name}After) AND julianday(${column}) <= julianday(:${name}UpTo)`
				: `${column} > :${name}After AND ${column} <= :${name}UpTo`,
		{ [`${name}After`]: after.toISOString(), [`${name}UpTo`]: upTo.toISOString() }
	);
}

/**
 * When a map written after the import changed a log says it was written: never before the log's own `updatedAt`, which
 * the time-log update writes to the millisecond by the application's clock, while a map's own update date is the
 * database's, kept to the second on SQLite and MySQL. Rounded up to the second, it stays after the log's whatever the
 * column keeps, and the next import does not read the log as changed by a person.
 */
function importStampAfter(logUpdatedAt: Date): Date {
	return new Date(Math.ceil(Math.max(Date.now(), logUpdatedAt.getTime()) / 1000) * 1000);
}

/** Whose timesheets a write looks at: a person of an organization. */
type ITimesheetOwner = { employeeId: ID; organizationId: ID; tenantId: ID };

/**
 * The person's timesheets of every week a range reaches, from the start of its first week to the end of its last. The
 * range ends before `stoppedAt`, as a slot's time does: a range up to a week's first instant reaches none of that week.
 */
function timesheetsOfWeeks(
	{ employeeId, organizationId, tenantId }: ITimesheetOwner,
	startedAt: Date,
	stoppedAt: Date
) {
	const lastInstant = stoppedAt.getTime() > startedAt.getTime() ? new Date(stoppedAt.getTime() - 1) : stoppedAt;
	const weeks = Between(
		moment.utc(startedAt).startOf('week').toDate(),
		moment.utc(lastInstant).endOf('week').toDate()
	);
	const person = { employeeId, organizationId, tenantId };
	return [
		{ ...person, startedAt: weeks },
		{ ...person, stoppedAt: weeks }
	];
}

/**
 * Fails a read whose list reached {@link HUBSTAFF_MAX_PAGES}, so an import never ends as complete with part of a list:
 * a shorter range reads fewer records.
 */
function refuseLongList(bound: IHubstaffListBound): never {
	throw new HubstaffListTooLongException(bound.path.split('?')[0], HUBSTAFF_MAX_PAGES);
}

@Injectable()
export class HubstaffService {
	private readonly logger = new Logger(HubstaffService.name);
	/** Employee lookups in hand, so parts of a run that meet one person at once create one employee. */
	private readonly _employeeLookups = new HubstaffSingleFlight<IIntegrationMap>();

	constructor(
		private readonly _httpService: HttpService,
		private readonly _commandBus: CommandBus,
		private readonly _integrationTenantService: IntegrationTenantService,
		private readonly _integrationSettingService: IntegrationSettingService,
		private readonly _integrationMapService: IntegrationMapService,
		private readonly _roleService: RoleService,
		private readonly _organizationService: OrganizationService,
		private readonly _userService: UserService,
		private readonly _integrationService: IntegrationService,
		private readonly _integrationTenantSyncService: IntegrationTenantSyncService,
		private readonly _credentials: HubstaffCredentialService,
		private readonly _api: HubstaffApiClient,
		private readonly _timeLogService: TimeLogService,
		private readonly _syncStates: HubstaffSyncStateService
	) {}

	/**
	 * Fetch data from the Hubstaff API using an HTTP GET request: paced per connection, tried again on a passing
	 * failure, limited to 60 seconds, and waiting for Hubstaff at most as long as the access's budget allows.
	 *
	 * With a connection, its stored access token is used, renewed before it ends and when Hubstaff refuses it; a bare
	 * token (an API client that names no connection) is sent as it is.
	 *
	 * @param url - The path to fetch, relative to the Hubstaff API.
	 * @param token - The connection, or a bearer token.
	 * @returns A promise resolving to the fetched data.
	 */
	async fetchIntegration<T = any>(url: string, token: HubstaffAccess): Promise<any> {
		if (token instanceof HubstaffConnectionAccess) {
			const key = HubstaffApiClient.paceKey(token, '');
			return await this._credentials.withAccessToken(token, (accessToken) =>
				this._api.get<T>(url, accessToken, key, token.budget)
			);
		}
		const bearer = token instanceof HubstaffBearerAccess ? token : new HubstaffBearerAccess(token);
		return await this._api.get<T>(url, bearer.token, HubstaffApiClient.paceKey(undefined, bearer.token), bearer.budget);
	}

	/**
	 * Every record of a Hubstaff list, read page by page (at most 1,000 pages of Hubstaff's largest size). A longer
	 * list fails the read: its first pages are never taken for all of it.
	 *
	 * @param path The list's path, with its own query if any.
	 * @param member The member of the answer the records are in.
	 * @param token The access the pages are read with.
	 * @throws HttpException 422 for a list longer than the bound.
	 */
	private async readAll<T>(path: string, member: string, token: HubstaffAccess): Promise<T[]> {
		const items: T[] = [];
		const read = (pagePath: string) => this.fetchIntegration(pagePath, token);
		for await (const page of this._api.pages<T>(path, member, read, refuseLongList)) {
			items.push(...page.items);
		}
		return items;
	}

	/**
	 * Reads a Hubstaff list page by page and processes each page before the next is read, so a long list is never
	 * held whole.
	 *
	 * @param path The list's path, with its own query if any.
	 * @param member The member of the answer the records are in.
	 * @param token The access the pages are read with.
	 * @param process What to do with one page's records.
	 * @returns What each page's processing answered, in page order.
	 * @throws HttpException 422 for a list longer than 1,000 pages, once its first pages are processed.
	 */
	private async eachPage<T, R>(
		path: string,
		member: string,
		token: HubstaffAccess,
		process: (items: T[]) => Promise<R>
	): Promise<R[]> {
		const results: R[] = [];
		const read = (pagePath: string) => this.fetchIntegration(pagePath, token);
		for await (const page of this._api.pages<T>(path, member, read, refuseLongList)) {
			if (page.items.length) {
				results.push(await process(page.items));
			}
		}
		return results;
	}

	/**
	 * Refresh the access token for the specified integration.
	 *
	 * @param integrationId The ID of the integration.
	 * @returns The new tokens.
	 */
	async refreshToken(integrationId: ID): Promise<IHubstaffAccessTokenResponse> {
		return await this._credentials.refresh(await this._credentials.connection(integrationId));
	}

	/**
	 * The access a request's Hubstaff calls are made with: the stored token of the connection it names, renewed on
	 * the server, whatever token the client sent beside it; without a connection, the token the client sent.
	 *
	 * @param integrationId The connection the request names, if any.
	 * @param token The token the client sent, if any.
	 * @param budget What the request's calls may wait for Hubstaff in total; a sync's two hours by default.
	 * @throws NotFoundException when the caller's tenant has no such connection.
	 */
	async accessFor(
		integrationId: ID | undefined,
		token?: string,
		budget: HubstaffWaitBudget = HubstaffWaitBudget.forSync()
	): Promise<HubstaffAccess> {
		return integrationId
			? await this._credentials.connection(integrationId, { budget })
			: new HubstaffBearerAccess(token, budget);
	}

	/**
	 * The exception a failed sync of one kind of record is answered with: `400` and a fixed message. What was thrown
	 * is logged on the server only, since a database error may repeat the values it was writing.
	 *
	 * @param entity The kind of record synced.
	 * @param organizationId The organization synced into, for the log line.
	 * @param error What was thrown.
	 * @returns The exception to throw.
	 */
	private syncFailure(entity: IntegrationEntity, organizationId: ID, error: unknown): HttpException {
		this.logger.warn(
			`Hubstaff ${entity} sync for organization ${organizationId} failed: ${
				error instanceof Error ? error.message : typeof error
			}`
		);
		return new BadRequestException(`Could not sync the Hubstaff ${entity} records`);
	}

	/**
	 * The exception a failed token request is answered with, logged by status, method and path only.
	 *
	 * Nothing of what was thrown is passed on but a status. A transport error becomes a {@link HubstaffRequestException};
	 * an `HttpException` from a step after it (the save) keeps its status with the message given, because its body,
	 * its message or its cause may repeat the database's error about the values it was writing; anything else becomes
	 * a bare `400` with the message given.
	 *
	 * @param action What was being done, for the log line.
	 * @param error What was thrown.
	 * @param message The message the caller is answered with.
	 * @returns The exception to throw.
	 */
	private tokenFailure(action: string, error: unknown, message: string): HttpException {
		if (error instanceof HttpException) {
			this.logger.warn(`Hubstaff ${action} failed with ${error.getStatus()}`);
			return new HttpException(message, error.getStatus());
		}

		const failure = describeHubstaffFailure(error);

		if (isAxiosError(error)) {
			this.logger.warn(formatHubstaffFailure(action, failure));
			return new HubstaffRequestException(failure, message, HttpStatus.BAD_REQUEST);
		}

		this.logger.warn(`Hubstaff ${action} failed: ${error instanceof Error ? error.name : typeof error}`);
		return new BadRequestException(message);
	}

	/**
	 * Retrieve the Hubstaff access token for a given integration.
	 *
	 * @param integrationId The ID of the integration.
	 * @returns The integration setting containing the access token.
	 * @throws NotFoundException if the access token is not found.
	 */
	async getHubstaffToken(integrationId: ID): Promise<IIntegrationSetting> {
		try {
			return await this._integrationSettingService.findOneByWhereOptions({
				integration: { id: integrationId },
				integrationId,
				settingsName: 'access_token'
			});
		} catch (error) {
			throw new NotFoundException(`Access token for integration ID ${integrationId} not found`);
		}
	}

	/**
	 * Adds a new Hubstaff integration.
	 *
	 * @param body The input data for creating a Hubstaff integration.
	 * @returns The created or updated integration tenant.
	 */
	async addIntegration(body: ICreateHubstaffIntegrationInput): Promise<IIntegrationTenant> {
		const tenantId = RequestContext.currentTenantId();
		const { client_id, client_secret, code, redirect_uri, organizationId } = body;

		// Prepare URL search parameters for the Hubstaff token request.
		const urlParams = new URLSearchParams();
		urlParams.append('client_id', client_id);
		urlParams.append('code', code);
		urlParams.append('grant_type', 'authorization_code');
		urlParams.append('redirect_uri', redirect_uri);
		urlParams.append('client_secret', client_secret);

		// Find the integration by provider.
		const integration = await this._integrationService.findOneByOptions({
			where: { provider: IntegrationEnum.HUBSTAFF }
		});

		// Map project-tied entities with organization and tenant IDs.
		const tiedEntities = PROJECT_TIED_ENTITIES.map((entity) => ({
			...entity,
			organizationId,
			tenantId
		}));

		const entitySettings = DEFAULT_ENTITY_SETTINGS.map((settingEntity) => {
			if (settingEntity.entity === IntegrationEntity.PROJECT) {
				return {
					...settingEntity,
					tiedEntities
				};
			}
			return {
				...settingEntity,
				organizationId,
				tenantId
			};
		}) as IIntegrationEntitySetting[];

		const tokens$ = this._httpService
			.post(`${HUBSTAFF_AUTHORIZATION_URL}/access_tokens`, urlParams, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded'
				}
			})
			.pipe(
				switchMap(({ data }) =>
					this._commandBus.execute(
						new IntegrationTenantUpdateOrCreateCommand(
							{
								name: IntegrationEnum.HUBSTAFF,
								integration: { provider: IntegrationEnum.HUBSTAFF },
								tenantId,
								organizationId
							},
							{
								name: IntegrationEnum.HUBSTAFF,
								integration,
								organizationId,
								tenantId,
								entitySettings: entitySettings,
								settings: [
									{
										settingsName: 'client_id',
										settingsValue: client_id
									},
									{
										settingsName: 'client_secret',
										settingsValue: client_secret
									},
									{
										settingsName: 'access_token',
										settingsValue: data.access_token
									},
									{
										settingsName: 'refresh_token',
										settingsValue: data.refresh_token
									}
								].map((setting) => ({
									...setting,
									tenantId,
									organizationId
								}))
							}
						)
					)
				),
				catchError((error) => {
					// The code exchange's body holds `client_secret` and the code; the save, the issued tokens.
					throw this.tokenFailure('authorization', error, 'Could not connect the Hubstaff integration');
				})
			);

		const connection = await lastValueFrom(tokens$);
		// Authorized again: a connection whose authorization Hubstaff refused to renew reads as authorized at once, not
		// only once a later run succeeds. The connection is authorized whether or not this is written.
		try {
			await this._syncStates.recordAuthorization(connection, HubstaffAuthorizationState.OK);
		} catch (error) {
			const reason = (error as Error)?.name;
			this.logger.warn(
				`Hubstaff connection ${connection?.id} is authorized; its state was not written: ${reason}`
			);
		}
		return connection;
	}

	/**
	 * Fetches and returns a list of organizations from Hubstaff.
	 *
	 * @param {string} token - The access token for authentication with the Hubstaff API.
	 * @returns {Promise<IHubstaffOrganization[]>} - A promise that resolves to an array of Hubstaff organizations.
	 * @throws {Error} - Throws an error if the fetch operation fails.
	 */
	async fetchOrganizations(token: HubstaffAccess): Promise<IHubstaffOrganization[]> {
		try {
			return await this.readAll<IHubstaffOrganization>('organizations', 'organizations', token);
		} catch (error) {
			keepHubstaffRefusal(error);
			// A refused or expired authorization, a limit or Hubstaff's own status keep their answer, never a 500.
			if (error instanceof HttpException) {
				throw error;
			}
			this.logger.warn(`Failed to fetch Hubstaff organizations: ${error?.name}`);
			throw new HttpException('Unable to fetch organizations from Hubstaff', HttpStatus.BAD_GATEWAY);
		}
	}

	/**
	 * Fetches and returns a list of projects for a specified organization from Hubstaff.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.organizationId - The ID of the organization.
	 * @param {string} params.token - The access token for authentication with the Hubstaff API.
	 * @returns {Promise<IHubstaffProject[]>} - A promise that resolves to an array of Hubstaff projects.
	 * @throws {Error} - Throws an error if the fetch operation fails.
	 */
	async fetchOrganizationProjects({
		organizationId,
		token
	}: {
		organizationId: string;
		token: HubstaffAccess;
	}): Promise<IHubstaffProject[]> {
		try {
			return await this.readAll<IHubstaffProject>(
				`organizations/${organizationId}/projects?status=all&include=clients`,
				'projects',
				token
			);
		} catch (error) {
			keepHubstaffRefusal(error);
			if (error instanceof HttpException) {
				throw error;
			}
			this.logger.warn(`Failed to fetch Hubstaff projects: ${error?.name}`);
			throw new HttpException('Unable to fetch projects from Hubstaff', HttpStatus.BAD_GATEWAY);
		}
	}

	/**
	 * Syncs projects from a third-party integration with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {string} params.organizationId - The ID of the organization.
	 * @param {Array<{ sourceId: string }>} params.projects - The list of projects to sync, each containing a sourceId.
	 * @param {string} params.token - The access token for authentication with the Hubstaff API.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integration maps.
	 * @throws {HttpException} - Throws an HTTP exception if the sync operation fails.
	 * @returns
	 */
	async syncProjects({
		integrationId,
		organizationId,
		projects,
		token
	}: {
		integrationId: string;
		organizationId: string;
		projects: Array<{ sourceId: string }>;
		token: HubstaffAccess;
	}): Promise<IIntegrationMap[]> {
		try {
			const tenantId = RequestContext.currentTenantId();
			// One at a time: projects created side by side could take the same number or name check.
			const integrated: IIntegrationMap[] = [];
			for (const { sourceId } of projects) {
				const { project } = await this.fetchIntegration<IHubstaffProjectResponse>(`projects/${sourceId}`, token);
				const budgetType = project.budget ? project.budget.type || OrganizationProjectBudgetTypeEnum.COST : undefined;
				const budget = project.budget ? roundedBudget(project.budget[budgetType]) : undefined;
				this.noteRoundedBudget(IntegrationEntity.PROJECT, sourceId, budget?.rounded);

				/** Third Party Organization Project Map */
				integrated.push(
					await this.storeWithMap(
						new IntegrationMapSyncProjectCommand({
							entity: {
								name: project.name,
								description: project.description,
								billable: project.billable,
								public: true,
								billing: ProjectBillingEnum.RATE,
								currency: env.defaultCurrency as CurrenciesEnum,
								organizationId,
								tenantId,
								/** Set Project Budget Here: budgets are stored as whole numbers */
								...(project.budget
									? {
											budgetType,
											startDate: project.budget.start_date || null,
											budget: budget?.stored
									  }
									: {})
							},
							sourceId,
							integrationId,
							organizationId,
							tenantId
						})
					)
				);
			}
			return integrated;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw this.syncFailure(IntegrationEntity.PROJECT, organizationId, error);
		}
	}

	/**
	 * Syncs organizations from a third-party integration with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {string} params.organizationId - The ID of the local organization.
	 * @param {Array<{ sourceId: string }>} params.organizations - The list of organizations to sync, each containing a sourceId.
	 * @param {string} params.token - The access token for authentication with the Hubstaff API.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integration maps.
	 * @throws {HttpException} - Throws an HTTP exception if the sync operation fails.
	 */
	async syncOrganizations({
		integrationId,
		organizationId,
		organizations,
		token
	}: {
		integrationId: string;
		organizationId: string;
		organizations: Array<{ sourceId: string }>;
		token: HubstaffAccess;
	}): Promise<IIntegrationMap[]> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const integrated: IIntegrationMap[] = [];
			for (const { sourceId } of organizations) {
				const { organization } = await this.fetchIntegration<IHubstaffProjectResponse>(
					`organizations/${sourceId}`,
					token
				);
				const isActive = organization.status === 'active';

				// A Hubstaff organization keeps the organization it was first mapped to, whichever one is selected now,
				// and a re-sync leaves its name, currency and settings as they are here: only whether it is active
				// follows Hubstaff.
				const mapped = await this.mappedOrganization(sourceId, integrationId, tenantId);
				if (mapped?.organization) {
					if (mapped.organization.isActive !== isActive) {
						await this._commandBus.execute(new OrganizationUpdateCommand(mapped.map.gauzyId, { isActive } as IOrganizationUpdateInput));
					}
					integrated.push(mapped.map);
					continue;
				}
				const entity = { name: organization.name, isActive, currency: env.defaultCurrency as CurrenciesEnum };
				if (mapped) {
					// The organization first mapped to was deleted here: it is made again, and that same map points at
					// it. The platform's organization command would look the map up again, without its id or order,
					// and could take a later one, renaming its organization.
					const recreated = await this._commandBus.execute(
						new OrganizationCreateCommand(entity as IOrganizationCreateInput)
					);
					integrated.push(
						await this._commandBus.execute(
							new IntegrationMapSyncEntityCommand({
								id: mapped.map.id,
								gauzyId: recreated.id,
								integrationId,
								sourceId,
								entity: IntegrationEntity.ORGANIZATION,
								organizationId: mapped.map.organizationId
							})
						)
					);
					continue;
				}

				/** Third Party Organization Map: a new organization */
				integrated.push(
					await this._commandBus.execute(
						new IntegrationMapSyncOrganizationCommand({
							entity,
							sourceId,
							integrationId,
							organizationId,
							tenantId
						})
					)
				);
			}
			return integrated;
		} catch (error) {
			keepHubstaffRefusal(error);
			if (error instanceof ForbiddenException) {
				throw error;
			}
			throw this.syncFailure(IntegrationEntity.ORGANIZATION, organizationId, error);
		}
	}

	/**
	 * The first map of a Hubstaff organization in this connection, whichever organization it was mapped from, and its
	 * organization when it is still here. The first map is found outside the caller's organization boundary (only its
	 * id is read there), then read inside it: a later map made from another organization, which the boundary may show
	 * alone, does not replace it.
	 *
	 * @param sourceId The Hubstaff organization.
	 * @param integrationId The connection.
	 * @param tenantId The tenant.
	 * @returns The map, or `null` when the Hubstaff organization was never mapped; a failed lookup throws.
	 * @throws ForbiddenException when the first map is outside the caller's organization boundary.
	 */
	private async mappedOrganization(
		sourceId: string,
		integrationId: string,
		tenantId: string
	): Promise<{ map: IIntegrationMap; organization: IOrganization | null } | null> {
		const where = { entity: IntegrationEntity.ORGANIZATION, sourceId, integrationId, tenantId };
		const first = await runOutsideOrganizationBoundary(() =>
			this._integrationMapService.findOneByOptions({ where, select: { id: true }, order: { createdAt: 'ASC' } })
		).catch(absentAsNull);
		if (!first) {
			return null;
		}
		const map = await this._integrationMapService
			.findOneByOptions({ where: { ...where, id: first.id } })
			.catch(absentAsNull);
		if (!map) {
			// Mapped to an organization outside the caller's boundary: a new organization would be a second one for the
			// same Hubstaff organization, so the sync is refused, and the earlier organization is not reached
			throw new ForbiddenException(
				'This Hubstaff organization is mapped to an organization you cannot reach: ' +
					'ask an administrator to sync it'
			);
		}
		const organization = await this._organizationService
			.findOneByOptions({ where: { id: map.gauzyId, tenantId } })
			.catch(absentAsNull);
		return { map, organization };
	}

	/**
	 * Notes a budget that was rounded to be stored, with both values.
	 *
	 * @param entity What the budget belongs to.
	 * @param sourceId Its Hubstaff id.
	 * @param rounded The budget, when it was rounded.
	 */
	private noteRoundedBudget(entity: IntegrationEntity, sourceId: string, rounded?: IHubstaffRoundedBudget): void {
		if (rounded) {
			this.logger.log(
				`Hubstaff ${entity} ${sourceId}: budget ${rounded.given} stored as ${rounded.stored} (budgets are whole numbers)`
			);
		}
	}

	/**
	 * Syncs clients from a third-party integration with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {string} params.organizationId - The ID of the local organization.
	 * @param {Array<{ id: string, name: string, emails: string[], phone: string, budget?: any }>} params.clients - The list of clients to sync.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integration maps.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncClients({
		integrationId,
		organizationId,
		clients,
		linking = HubstaffClientLinking.CREATE
	}: {
		integrationId: string;
		organizationId: string;
		clients: Array<{ id: string; name: string; emails: string[]; phone: string; budget?: any }>;
		/** What becomes of a client with no contact yet (see `HubstaffClientLinking`): created, by default. */
		linking?: HubstaffClientLinking;
	}): Promise<IIntegrationMap[]> {
		try {
			// One at a time, so a client listed twice in one run is created once; a lookup that fails stops the step
			// rather than create a second client.
			const integrated: IIntegrationMap[] = [];
			const byName = linking === HubstaffClientLinking.BY_NAME;
			const contacts = byName ? await this.linkableContacts(integrationId, organizationId) : null;
			for (const { id, name, emails, phone, budget = {} as any } of clients) {
				const record = await this._integrationMapService
					.findOneByOptions({
						// This connection's map: another connection of the organization importing the same client
						// keeps its own
						where: {
							sourceId: id,
							entity: IntegrationEntity.CLIENT,
							integrationId,
							organizationId
						}
					})
					.catch(absentAsNull);
				if (record) {
					integrated.push(record);
					continue;
				}
				if (linking === HubstaffClientLinking.HOLD) {
					this.noteClientLeft(id, HubstaffClientIssue.LINKING_NOT_CONFIRMED);
					continue;
				}
				const matches = contacts?.get(clientNameKey(name)) ?? [];
				if (matches.length > 1) {
					this.noteClientLeft(id, HubstaffClientIssue.SEVERAL_CONTACTS, matches);
					continue;
				}
				if (matches.length === 1) {
					const [contactId] = matches;
					// The contact was there before: a map that cannot be written fails the step and leaves the contact
					integrated.push(await this.mapClient(contactId, id, integrationId, organizationId));
					this.logger.log(`Hubstaff client ${id} linked to contact ${contactId}, which has its name`);
					// One client per contact: another Hubstaff client of the same name gets a contact of its own
					contacts?.delete(clientNameKey(name));
					continue;
				}

				/**
				 * Set Client Budget Here: budgets are stored as whole numbers
				 */
				let clientBudget = {};
				if (isNotEmpty(budget)) {
					const budgetType = budget.type || OrganizationContactBudgetTypeEnum.COST;
					const amount = roundedBudget(budget[budgetType]);
					this.noteRoundedBudget(IntegrationEntity.CLIENT, id, amount?.rounded);
					clientBudget = { budgetType, budget: amount?.stored };
				}

				const gauzyClient = await this._commandBus.execute(
					new OrganizationContactCreateCommand({
						name,
						organizationId,
						primaryEmail: emails?.[0],
						primaryPhone: phone,
						contactType: ContactType.CLIENT,
						...clientBudget
					})
				);
				try {
					integrated.push(await this.mapClient(gauzyClient.id, id, integrationId, organizationId));
				} catch (error) {
					// Without its map the next try (a run's step is tried again) would create the client a second
					// time: the contact made for it is taken back first
					await this.dropUnmappedClient(gauzyClient);
					throw error;
				}
			}
			return integrated;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync ${IntegrationEntity.CLIENT}`);
		}
	}

	/** Maps a Hubstaff client to its contact for a connection. */
	private mapClient(gauzyId: ID, sourceId: string, integrationId: ID, organizationId: ID): Promise<IIntegrationMap> {
		return this._commandBus.execute(
			new IntegrationMapSyncEntityCommand({
				gauzyId,
				integrationId,
				sourceId,
				entity: IntegrationEntity.CLIENT,
				organizationId
			})
		);
	}

	/**
	 * The organization's client contacts a new Hubstaff client may be linked to, by the key of their names (see
	 * `clientNameKey`): neither archived nor linked to a Hubstaff client of this connection already.
	 */
	private async linkableContacts(integrationId: ID, organizationId: ID): Promise<Map<string, ID[]>> {
		const tenantId = RequestContext.currentTenantId();
		const contacts = await this._timeLogService.typeOrmTimeLogRepository.manager
			.getRepository(OrganizationContact)
			.find({
				where: { tenantId, organizationId, contactType: ContactType.CLIENT },
				select: { id: true, name: true, isArchived: true }
			});
		const maps = await this._integrationMapService.find({
			where: { tenantId, organizationId, integrationId, entity: IntegrationEntity.CLIENT },
			select: { gauzyId: true }
		});
		const linked = new Set(maps.map(({ gauzyId }) => gauzyId));
		const byName = new Map<string, ID[]>();
		for (const { id, name, isArchived } of contacts) {
			const key = clientNameKey(name);
			if (key && !isArchived && !linked.has(id)) {
				byName.set(key, [...(byName.get(key) ?? []), id]);
			}
		}
		return byName;
	}

	/** Logs a Hubstaff client left without a contact, and lists it with the run's issues when a run imports it. */
	private noteClientLeft(sourceId: string, reason: HubstaffClientIssue, contactIds: ID[] = []): void {
		const which = contactIds.length ? `: contacts ${contactIds.join(', ')} have its name` : '';
		this.logger.warn(`Hubstaff client ${sourceId} was not imported (${reason})${which}`);
		RUN_ISSUES.getStore()?.({
			entity: IntegrationEntity.CLIENT,
			sourceId,
			reason,
			...(contactIds.length ? { recordIds: contactIds } : {})
		});
	}

	/**
	 * Syncs screenshots from a third-party integration using timeslot with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {Array<any>} params.screenshots - The list of screenshots to sync.
	 * @param {string} params.token - The access token for authentication with the Hubstaff API.
	 * @param {string} params.organizationId - The ID of the local organization.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integration maps.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncScreenshots({
		integrationId,
		screenshots,
		token,
		organizationId
	}: {
		integrationId: string;
		screenshots: Array<any>;
		token: HubstaffAccess;
		organizationId: string;
	}): Promise<IIntegrationMap[]> {
		try {
			let integratedScreenshots: IIntegrationMap[] = [];
			for await (const screenshot of screenshots) {
				const { id, user_id } = screenshot;
				const employee = await this._getEmployeeByHubstaffUserId(user_id, token, integrationId, organizationId);
				integratedScreenshots.push(
					await this.storeWithMap(
						new IntegrationMapSyncScreenshotCommand({
							entity: {
								employeeId: employee ? employee.gauzyId : null,
								...screenshot
							},
							sourceId: id,
							integrationId,
							organizationId
						})
					)
				);
			}
			return integratedScreenshots;
		} catch (error) {
			keepHubstaffRefusal(error);
			console.error(`Error syncing screenshots:`, error.message);
			throw new BadRequestException(`Can't sync ${IntegrationEntity.SCREENSHOT}`, error.message);
		}
	}

	/**
	 * Syncs tasks from a third-party integration with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {string} params.projectId - The ID of the project to which the tasks belong.
	 * @param {Array<any>} params.tasks - The list of tasks to sync.
	 * @param {string} params.organizationId - The ID of the local organization.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integration maps.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncTasks({
		integrationId,
		projectId,
		tasks,
		organizationId
	}: {
		integrationId: ID;
		projectId: ID;
		tasks: Array<any>;
		organizationId: string;
	}): Promise<IIntegrationMap[]> {
		try {
			// Get current tenant ID from the request context
			const tenantId = RequestContext.currentTenantId();

			// One at a time: tasks created side by side take the same task number.
			const integrated: IIntegrationMap[] = [];
			for (const { summary: title, details = null, id, status, due_at } of tasks) {
				// Step 1: Execute a command to initiate the synchronization process
				const triggeredEvent = false;
				integrated.push(
					await this.storeWithMap(
						new IntegrationMapSyncTaskCommand(
							{
								entity: {
									title,
									projectId,
									description: details,
									status: status.charAt(0).toUpperCase() + status.slice(1),
									// A task without a due date in Hubstaff gets none here.
									...(due_at ? { dueDate: due_at } : {}),
									organizationId,
									tenantId
								},
								sourceId: id,
								integrationId,
								organizationId,
								tenantId
							},
							triggeredEvent
						)
					)
				);
			}
			return integrated;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync ${IntegrationEntity.TASK}`);
		}
	}

	/**
	 * Retrieves an employee entity by their user ID from a third-party integration.
	 *
	 * @param {string} user_id - The ID of the employee in the third-party integration (Hubstaff).
	 * @param {string} token - The access token for authentication with the Hubstaff API.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} organizationId - The ID of the local organization.
	 * @returns {Promise<any>} - A promise that resolves to the found employee entity.
	 */
	private async _getEmployeeByHubstaffUserId(
		user_id: string,
		token: HubstaffAccess,
		integrationId: string,
		organizationId: string
	) {
		const tenantId = RequestContext.currentTenantId();
		// Parts of a run that meet the same person at once wait for one lookup, so one Hubstaff user never becomes two
		// employees. Only a miss leads to creating one: a lookup that fails stops the step.
		return await this._employeeLookups.run(`${tenantId}:${organizationId}:${user_id}`, async () => {
			const employee = await this._integrationMapService
				.findOneByOptions({
					where: {
						sourceId: user_id,
						entity: IntegrationEntity.EMPLOYEE,
						organizationId,
						tenantId
					}
				})
				.catch(absentAsNull);
			if (employee) {
				return employee;
			}
			// If employee is not found in local database, handle the scenario
			return await this._handleEmployee({
				user_id,
				token,
				integrationId,
				organizationId
			});
		});
	}

	/**
	 * Syncs time slot activities from Hubstaff with the local system.
	 *
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} organizationId - The ID of the local organization.
	 * @param {IIntegrationMap} employee - The mapped employee entity from Hubstaff to the local system.
	 * @param {IHubstaffTimeSlotActivity[]} timeSlots - The list of time slot activities to sync.
	 * @returns {Promise<any[]>} - A promise that resolves to an array of mapped time slot activities.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncTimeSlots(
		integrationId: string,
		organizationId: string,
		employee: IIntegrationMap,
		timeSlots: IHubstaffTimeSlotActivity[]
	): Promise<any> {
		try {
			// Wait for every slot mapping. `Array.filter` does not await its callback: the promise it got was
			// always truthy, so every slot was kept, the mappings ran unawaited after the time log was saved,
			// and their failures escaped this try / catch as unhandled rejections.
			// A failed mapping is logged, and its slot is still submitted with the time log, as it always was:
			// the mapping only records the Hubstaff slot id, while the activity (keyboard, mouse, overall)
			// travels in the time log. Dropping the slot would replace its activity with a blank slot, and
			// since the time log is then mapped as imported, the next sync would not bring it back.
			const mapped = await Promise.allSettled(
				timeSlots.map((timeslot: IHubstaffTimeSlotActivity) =>
					this._commandBus.execute(
						new IntegrationMapSyncTimeSlotCommand({
							entity: {
								...timeslot,
								employeeId: employee.gauzyId
							},
							sourceId: timeslot.id.toString(),
							integrationId,
							organizationId
						})
					)
				)
			);
			mapped.forEach((result, index) => {
				if (result.status === 'rejected') {
					console.error(`Error syncing Hubstaff time slot ${timeSlots[index].id}:`, result.reason?.message);
				}
			});
			return timeSlots.map(({ keyboard, mouse, overall, tracked, time_slot }) => ({
				keyboard,
				mouse,
				overall,
				duration: tracked,
				startedAt: time_slot
			}));
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync ${IntegrationEntity.TIME_SLOT}`);
		}
	}

	/**
	 * Syncs time logs from Hubstaff with the local system.
	 *
	 * @param {any[]} timeLogs - The list of time logs to sync.
	 * @param {string} token - The access token for authentication with Hubstaff API.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} organizationId - The ID of the local organization.
	 * @param {string} projectId - The ID of the project related to the time logs.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integrated time logs.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncTimeLogs(
		timeLogs: any,
		token: HubstaffAccess,
		integrationId: string,
		organizationId: string,
		projectId: string
	): Promise<IIntegrationMap[]> {
		try {
			let integratedTimeLogs: IIntegrationMap[] = [];
			const tenantId = RequestContext.currentTenantId();

			for await (const timeLog of timeLogs) {
				const { id, user_id, task_id, logType, startedAt, stoppedAt, timeSlots } = timeLog;
				const employee = await this._getEmployeeByHubstaffUserId(user_id, token, integrationId, organizationId);
				const { record } = await this._integrationMapService.findOneOrFailByOptions({
					where: {
						sourceId: task_id,
						entity: IntegrationEntity.TASK,
						organizationId,
						tenantId
					}
				});

				// The person's Hubstaff time already stored over or next to the session decides what it does: nothing
				// when that time holds it, a grown log, or a log of its own (see `planExtension`)
				const placed = await this.placeSession(
					{
						sourceId: String(id),
						employee,
						projectId,
						taskId: record ? record.gauzyId : null,
						startedAt: new Date(startedAt),
						stoppedAt: new Date(stoppedAt),
						timeSlots
					},
					{ integrationId, organizationId, tenantId }
				);
				if (placed !== undefined) {
					if (placed) {
						integratedTimeLogs.push(placed);
					}
					continue;
				}
				const syncTimeSlots = await this.syncTimeSlots(integrationId, organizationId, employee, timeSlots);
				integratedTimeLogs.push(
					await this._commandBus.execute(
						new IntegrationMapSyncTimeLogCommand({
							entity: {
								projectId,
								employeeId: employee.gauzyId,
								taskId: record ? record.gauzyId : null,
								logType,
								startedAt,
								stoppedAt,
								source: TimeLogSourceEnum.HUBSTAFF,
								organizationId,
								tenantId,
								timeSlots: syncTimeSlots
							},
							sourceId: id,
							integrationId,
							organizationId
						})
					)
				);
			}
			return integratedTimeLogs;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync ${IntegrationEntity.TIME_LOG}`);
		}
	}

	/**
	 * Stores a session in the Hubstaff time already stored for its person, when that time holds it or grows over it,
	 * so the same hours are never stored twice (see `planExtension`). A grown log is changed through the platform's
	 * time-log update, and a log it bridges is deleted through the platform's deletion (soft), both recorded in the
	 * history under the actor "Hubstaff sync". A session whose log a person deleted or moved stays as they left it.
	 *
	 * @returns The session's map to the log that holds it; `null` when the session is listed instead (a log over its
	 * time may not change); `undefined` when the session needs a log of its own.
	 */
	private async placeSession(
		session: IHubstaffSessionToStore,
		scope: IHubstaffImportScope
	): Promise<IIntegrationMap | null | undefined> {
		const own = await this.timeLogMapOf(session.sourceId, scope);
		const stored = await this.storedHubstaffTime(session, scope);
		if (own && !stored.some(({ log }) => log.id === own.gauzyId)) {
			return own;
		}

		const plan = planExtension(session, stored.map(({ log }) => log));
		switch (plan.kind) {
			case 'create':
				return undefined;
			case 'covered': {
				// Nothing is written to the log: its map keeps when the import last wrote it
				const importedAt = stored.find(({ log }) => log.id === plan.log.id)?.importedAt;
				return this.mapSessionTo(session.sourceId, plan.log.id, scope, own, undefined, importedAt);
			}
			case 'skip':
				// Slots an earlier import of the session made and could not take back (a refused growth whose cleanup
				// failed) still count in the timesheet's totals: taken back now, those no log holds
				const left = await this.liveSlotsOf(session.timeSlots, scope);
				await this.dropTimeSlots([...new Set(left.values())], scope);
				this.noteSessionLeft(session, plan.reason, plan.logs.map(({ id }) => id));
				return null;
			default: {
				const keep = plan.kind === 'extend' ? plan.log : plan.keep;
				const remove = plan.kind === 'merge' ? plan.remove.map(({ id }) => id) : [];
				const importedAt = new Map(stored.map(({ log, importedAt }) => [log.id, importedAt]));
				await this.syncTimeSlots(scope.integrationId, scope.organizationId, session.employee, session.timeSlots);
				// Each Hubstaff slot in a live slot: one merged into another counts once, in the slot that holds it now
				const saved = await this.liveSlotsOf(session.timeSlots, scope);
				const sessionSlotIds = [...new Set(saved.values())];
				if (saved.size < new Set(session.timeSlots.map(({ id }) => String(id))).size) {
					// A slot that could not be saved would be missing from the grown log for good: the session would be
					// mapped as imported, and later imports find it held. It is left, with the slots made for it, and the
					// next import tries it again.
					await this.dropTimeSlots(sessionSlotIds, scope);
					this.noteSessionLeft(session, HubstaffSessionIssue.SLOTS_NOT_SAVED, [keep.id, ...remove]);
					return null;
				}
				let grownAt: Date;
				try {
					// The kept log grows first, over the session and every log it bridges, each of them checked under
					// its lock in the growth's transaction: refused, nothing is written. The bridged logs' slots are
					// linked to it there, so its time is whole before they are deleted.
					grownAt = await this.growImportedLog(
						keep.id,
						plan.startedAt,
						plan.stoppedAt,
						importedAt,
						[...sessionSlotIds, ...(await this.timeSlotIdsOfLogs(remove, scope))],
						remove
					);
				} catch (error) {
					// The session's slots no log holds are taken back: such a slot still counts in the timesheet's
					// totals. Those this import made, and those an earlier one could not take back: the cleanup is
					// tried again with every refusal. A growth that went through before it failed holds them, and
					// keeps them: the step is tried again, and finds the session held.
					await this.dropTimeSlots(sessionSlotIds, scope);
					if (!(error instanceof HubstaffLogChangedSinceRead)) {
						throw error;
					}
					this.noteSessionLeft(session, error.reason, [keep.id, ...remove]);
					return null;
				}
				const map = await this.mapSessionTo(session.sourceId, keep.id, scope, own, grownAt);
				if (remove.length) {
					try {
						await this.joinBridgedLogs(remove, keep.id, importedAt, grownAt, scope);
					} catch (error) {
						if (!(error instanceof HubstaffLogChangedSinceRead)) {
							throw error;
						}
						// Changed by a person between the growth and the deletion: their time is also in the kept
						// log. They stay as they are, and are listed: an import joins them once they may change.
						this.noteJoinLeft(session, error.reason, remove, keep.id);
					}
				}
				return map;
			}
		}
	}

	/**
	 * The person's Hubstaff time logs over or next to a session (deleted ones left out), each with what decides whether
	 * an import may change it: whether this connection imported it, and when last; its work; its timesheet; whether a
	 * person changed it since.
	 */
	private async storedHubstaffTime(
		session: IHubstaffSessionToStore,
		scope: IHubstaffImportScope
	): Promise<IHubstaffStoredTime[]> {
		const { integrationId, organizationId, tenantId } = scope;
		// SQLite keeps these columns as text, in more than one format: compared as dates, as the platform compares them
		const sqlite = isSqlite() || isBetterSqlite3();
		const at = (operator: '<=' | '>=', name: string, value: Date) =>
			Raw((column) => (sqlite ? `julianday(${column}) ${operator} julianday(:${name})` : `${column} ${operator} :${name}`), {
				[name]: value.toISOString()
			});
		const rows = await this._timeLogService.typeOrmTimeLogRepository.find({
			where: {
				tenantId,
				organizationId,
				employeeId: session.employee.gauzyId,
				source: TimeLogSourceEnum.HUBSTAFF,
				startedAt: at('<=', 'sessionStoppedAt', session.stoppedAt),
				stoppedAt: at('>=', 'sessionStartedAt', session.startedAt)
			},
			relations: { timesheet: true },
			order: { startedAt: 'ASC' }
		});
		if (!rows.length) {
			return [];
		}
		const maps = await this._integrationMapService.find({
			where: {
				entity: IntegrationEntity.TIME_LOG,
				integrationId,
				organizationId,
				tenantId,
				gauzyId: In(rows.map(({ id }) => id))
			}
		});
		const importedAt = new Map<ID, number>();
		for (const map of maps) {
			// The map's update date says when the import last wrote the log: a map that wrote nothing to it keeps the
			// date of the write before (`mapSessionTo`), so a person's change made since still reads as one
			const written = new Date(map.updatedAt ?? map.createdAt).getTime();
			importedAt.set(map.gauzyId, Math.max(written, importedAt.get(map.gauzyId) ?? 0));
		}
		const sameWork = (row: (typeof rows)[number]) =>
			(row.projectId ?? null) === (session.projectId ?? null) &&
			(row.taskId ?? null) === (session.taskId ?? null);
		const holdsSessionSlots = await this.logsHoldingSessionSlots(
			session,
			rows.filter(
				(row) =>
					importedAt.has(row.id) &&
					!sameWork(row) &&
					new Date(row.startedAt).getTime() <= session.startedAt.getTime() &&
					new Date(row.stoppedAt).getTime() >= session.stoppedAt.getTime()
			).map(({ id }) => id),
			scope
		);
		return rows.map((row) => ({
			importedAt: importedAt.get(row.id),
			log: {
				id: row.id,
				startedAt: new Date(row.startedAt),
				stoppedAt: new Date(row.stoppedAt),
				importedHere: importedAt.has(row.id),
				sameWork: sameWork(row),
				locked: isLockedTimesheet(row.timesheet),
				edited: isEditedSince(row, importedAt.get(row.id)),
				holdsSessionSlots: holdsSessionSlots.has(row.id)
			}
		}));
	}

	/**
	 * Of some logs of other work over a session's time, those that hold every one of the session's time slots as this
	 * connection imported them: the combined logs of imports made before time was kept per person and task. A log this
	 * import stored for another task over the same time holds its own slots, not the session's.
	 */
	private async logsHoldingSessionSlots(
		session: IHubstaffSessionToStore,
		logIds: ID[],
		scope: IHubstaffImportScope
	): Promise<Set<ID>> {
		const holding = new Set<ID>();
		if (!logIds.length) {
			return holding;
		}
		const live = await this.liveSlotsOf(session.timeSlots, scope);
		const sessionSlots = new Set(session.timeSlots.map(({ id }) => String(id))).size;
		if (!live.size || live.size < sessionSlots) {
			return holding;
		}
		const sessionSlotIds = [...new Set(live.values())];
		for (const logId of logIds) {
			const held = new Set(await this.timeSlotIdsOfLogs([logId], scope));
			if (sessionSlotIds.every((id) => held.has(id))) {
				holding.add(logId);
			}
		}
		return holding;
	}

	/**
	 * Grows an imported log to a new range through the platform's time-log update (timesheet and totals, rates and
	 * history apply). Under the log's lock it is checked again that no person changed it and its timesheet is still open
	 * (`assertImportMayChange`), and so is each log it grows over to join, under that log's lock; the slots of the range
	 * are linked to it in the same transaction. Refused, nothing is written; written, the update's recalculation of the
	 * timesheet, after it, counts them, and the person's timesheets of the other weeks the range reaches are
	 * recalculated as well (`recalculateWeeksOf`).
	 *
	 * @param importedAt When this connection last wrote each log, by log.
	 * @param joining The logs it grows over, which a merge deletes after.
	 * @returns When the log was last written, as stored.
	 * @throws HubstaffLogChangedSinceRead when it, or a log it grows over, was changed or locked since it was read.
	 */
	private async growImportedLog(
		id: ID,
		startedAt: Date,
		stoppedAt: Date,
		importedAt: Map<ID, number | undefined>,
		slotIds: ID[],
		joining: ID[] = []
	): Promise<Date> {
		const repository = this._timeLogService.typeOrmTimeLogRepository;
		let person: Partial<ITimesheetOwner> | undefined;
		await this._commandBus.execute(
			new TimeLogUpdateCommand(
				{ startedAt, stoppedAt },
				id,
				// The growth makes no slot of its own (its slots are linked in its checked write): the platform then
				// saves nothing more after that write, where a save of the row it read back would put back what was
				// changed in between
				true,
				false,
				{ actor: HUBSTAFF_SYNC_ACTOR, reason: 'The Hubstaff session continued' },
				false,
				{
					assertBeforeWrite: async (manager, current) => {
						// The platform reads the log with deleted ones: one a person deleted since is not grown back
						if (current.deletedAt) {
							throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.EDITED);
						}
						await this.assertImportMayChange(manager, current, importedAt.get(id));
						// The range grows the log as it was read. A log holding time outside it now grew since, by an
						// import whose stamp can read the same within its second, and the range would shrink it.
						if (new Date(current.startedAt) < startedAt || new Date(current.stoppedAt) > stoppedAt) {
							throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.EDITED);
						}
						await this.assertTimesheetsOpen(manager, current, startedAt, stoppedAt);
						for (const joined of joining) {
							await this.assertLockedImportMayChange(manager, joined, current.tenantId, importedAt.get(joined));
						}
						await this.linkTimeSlots(manager, id, slotIds);
						person = current;
					}
				}
			)
		);
		const grown = await repository.findOne({
			where: { id },
			select: { id: true, updatedAt: true, timesheetId: true }
		});
		await this.recalculateWeeksOf(person, startedAt, stoppedAt, grown?.timesheetId);
		return grown?.updatedAt ? new Date(grown.updatedAt) : new Date();
	}

	/**
	 * Deletes (soft) the imported logs a session bridges, once the log that keeps them has grown over them, through the
	 * platform's deletion and its history. Each one, and the kept log, is checked again under its lock
	 * (`assertImportMayChange`): one a person changed or locked since stops the deletion with nothing deleted. Their
	 * time slots are left, linked to the kept log: the growth linked those it read, and the deletion links, under their
	 * lock, any linked to them since. This connection's maps of them are pointed at it.
	 *
	 * @param grownAt When the kept log grew: changed after, a person changed it.
	 * @throws HubstaffLogChangedSinceRead when one of the logs was changed or locked since it was read.
	 */
	private async joinBridgedLogs(
		remove: ID[],
		keepId: ID,
		importedAt: Map<ID, number | undefined>,
		grownAt: Date,
		scope: IHubstaffImportScope
	): Promise<void> {
		const bridged = await this._timeLogService.typeOrmTimeLogRepository.find({
			where: { id: In(remove), tenantId: scope.tenantId }
		});
		await this._commandBus.execute(
			new TimeLogDeleteCommand(
				bridged,
				false,
				{ actor: HUBSTAFF_SYNC_ACTOR, reason: `Joined into time log ${keepId}` },
				{
					keepTimeSlots: true,
					assertBeforeWrite: async (manager, locked) => {
						// A log a person deleted after the growth is not among those locked: it stays as they left it,
						// with its map, and the join is listed
						const lockedIds = locked.map(({ id }) => id);
						if (remove.some((id) => !lockedIds.includes(id))) {
							throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.EDITED);
						}
						for (const log of locked) {
							await this.assertImportMayChange(manager, log, importedAt.get(log.id));
						}
						const kept = await this.assertLockedImportMayChange(
							manager,
							keepId,
							scope.tenantId,
							grownAt.getTime()
						);
						// A log grown since by another import, whose stamp can read the same within its second,
						// holds time the kept log does not: it is not deleted
						const keptFrom = new Date(kept.startedAt).getTime();
						const keptTo = new Date(kept.stoppedAt).getTime();
						const outside = locked.some(
							({ startedAt, stoppedAt }) =>
								new Date(startedAt).getTime() < keptFrom || new Date(stoppedAt).getTime() > keptTo
						);
						if (outside) {
							throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.EDITED);
						}
						// A slot another import linked to a joined log after the growth read them goes to the kept log
						// too: the deleted log keeps its slots, and the kept log holds every one of them
						const target = this._timeLogService.typeOrmTimeLogRepository.target;
						const joinedSlots: ID[] = [];
						for (const id of lockedIds) {
							const slots = await manager
								.createQueryBuilder()
								.relation(target, 'timeSlots')
								.of(id)
								.loadMany<{ id: ID }>();
							joinedSlots.push(...slots.map((slot) => slot.id));
						}
						await this.linkTimeSlots(manager, keepId, joinedSlots);
						// In the deletion's own write: the logs are deleted and their maps point at the kept log, or
						// neither. A map left on a deleted log would read as a log a person deleted.
						await this.repointTimeLogMaps(manager, lockedIds, keepId, scope);
					}
				}
			)
		);
	}

	/**
	 * Reads a log under its lock in a write's transaction and refuses a change by the import to it, as
	 * `assertImportMayChange` does; a log deleted meanwhile is refused as changed.
	 *
	 * @returns The log as read under its lock.
	 * @throws HubstaffLogChangedSinceRead
	 */
	private async assertLockedImportMayChange(
		manager: EntityManager,
		id: ID,
		tenantId: ID,
		importedAt: number | undefined
	): Promise<ITimeLog> {
		const log = await manager
			.getRepository(this._timeLogService.typeOrmTimeLogRepository.target)
			.findOne({ where: { id, tenantId }, ...rowLock() });
		if (!log) {
			throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.EDITED);
		}
		await this.assertImportMayChange(manager, log, importedAt);
		return log;
	}

	/**
	 * Refuses, in a write's transaction and on a log read there under its lock, a change by the import to a log a person
	 * changed since this connection imported it, or whose timesheet is approved or billed. The timesheet is read under its
	 * own lock, held to the end of the write: an approval made meanwhile is seen, and one made after waits for the write.
	 *
	 * @throws HubstaffLogChangedSinceRead
	 */
	private async assertImportMayChange(
		manager: EntityManager,
		log: { editedAt?: Date | string | null; updatedAt?: Date | string | null; timesheetId?: ID | null },
		importedAt: number | undefined
	): Promise<void> {
		if (isEditedSince(log, importedAt)) {
			throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.EDITED);
		}
		if (!log.timesheetId) {
			return;
		}
		const timesheet = await manager
			.getRepository(Timesheet)
			.findOne({ where: { id: log.timesheetId }, ...rowLock() });
		if (isLockedTimesheet(timesheet)) {
			throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.LOCKED);
		}
	}

	/**
	 * Refuses, in a write's transaction, growing a log into a week whose timesheet of its person is approved or billed:
	 * the week of its new start, under whose timesheet the platform's update files the log (in UTC, as it picks it),
	 * and each later week the range reaches, whose totals count the slots that start in it. Those timesheets are read
	 * under their lock, held to the end of the write.
	 *
	 * @throws HubstaffLogChangedSinceRead when one of them is approved or billed.
	 */
	private async assertTimesheetsOpen(
		manager: EntityManager,
		log: Partial<ITimesheetOwner>,
		startedAt: Date,
		stoppedAt: Date
	): Promise<void> {
		if (!log.employeeId) {
			return;
		}
		const timesheets = await manager.getRepository(Timesheet).find({
			where: timesheetsOfWeeks(log as ITimesheetOwner, startedAt, stoppedAt),
			...rowLock()
		});
		if (timesheets.some(isLockedTimesheet)) {
			throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.LOCKED);
		}
	}

	/**
	 * Recalculates the person's timesheets of the weeks a grown log's range reaches, but its own, which the platform's
	 * update recalculates: a week's totals count the slots that start in it, and a log grown on into the next week
	 * holds slots that count there. After the growth's commit, as the platform's own recalculation: a failure is
	 * logged, and the next recalculation of that timesheet corrects it.
	 */
	private async recalculateWeeksOf(
		person: Partial<ITimesheetOwner> | undefined,
		startedAt: Date,
		stoppedAt: Date,
		ownTimesheetId?: ID | null
	): Promise<void> {
		if (!person?.employeeId) {
			return;
		}
		try {
			const repository = this._timeLogService.typeOrmTimeLogRepository.manager.getRepository(Timesheet);
			const timesheets = await repository.find({
				where: timesheetsOfWeeks(person as ITimesheetOwner, startedAt, stoppedAt),
				select: { id: true }
			});
			for (const { id } of timesheets) {
				if (id !== ownTimesheetId) {
					await this._commandBus.execute(new TimesheetRecalculateCommand(id));
				}
			}
		} catch (error) {
			// The totals are put right by the next recalculation of those weeks, as after any write to them
			this.logger.error(`The timesheets of imported Hubstaff time could not be recalculated: ${error?.message}`);
		}
	}

	/**
	 * Links time slots to a log, in a write's transaction; the ones it holds already are left as they are. The others
	 * are read under their lock first, as the cleanup (`dropTimeSlots`) reads them: one it deleted is not linked, and
	 * the write is refused. A cleanup that comes after sees them held.
	 *
	 * @throws HubstaffLogChangedSinceRead when one of them was deleted.
	 */
	private async linkTimeSlots(manager: EntityManager, logId: ID, slotIds: ID[]): Promise<void> {
		const wanted = [...new Set(slotIds.filter(Boolean))];
		if (!wanted.length) {
			return;
		}
		const target = this._timeLogService.typeOrmTimeLogRepository.target;
		const relation = manager.createQueryBuilder().relation(target, 'timeSlots').of(logId);
		const linked = new Set((await relation.loadMany<{ id: ID }>()).map(({ id }) => id));
		const missing = wanted.filter((id) => !linked.has(id));
		if (missing.length) {
			const live = await manager
				.getRepository(TimeSlot)
				.find({ where: { id: In(missing) }, select: { id: true }, ...rowLock() });
			if (live.length < missing.length) {
				throw new HubstaffLogChangedSinceRead(HubstaffSessionIssue.SLOTS_NOT_SAVED);
			}
			await relation.add(missing);
		}
	}

	/**
	 * The live slot each of some Hubstaff slots is stored in, by the Hubstaff slot's id. The platform merges the slots
	 * of one person and ten minutes (`TimeSlotMergeHandler` keeps the first, moved to the start of its ten minutes, and
	 * deletes the others, leaving their maps as they were): a merged slot is followed to the live slot of the same
	 * person that starts in the ten minutes up to its own start, which holds its time now. A Hubstaff slot with no map,
	 * or whose slot was deleted for good, is left out.
	 */
	private async liveSlotsOf(
		timeSlots: IHubstaffTimeSlotActivity[],
		{ integrationId, organizationId, tenantId }: IHubstaffImportScope
	): Promise<Map<string, ID>> {
		const live = new Map<string, ID>();
		const sourceIds = [...new Set(timeSlots.map(({ id }) => String(id)))];
		if (!sourceIds.length) {
			return live;
		}
		const maps = await this._integrationMapService.find({
			where: { entity: IntegrationEntity.TIME_SLOT, integrationId, organizationId, tenantId, sourceId: In(sourceIds) }
		});
		if (!maps.length) {
			return live;
		}
		const slots = this._timeLogService.typeOrmTimeLogRepository.manager.getRepository(TimeSlot);
		const found = await slots.find({
			where: { id: In(maps.map(({ gauzyId }) => gauzyId)), tenantId },
			withDeleted: true
		});
		const byId = new Map(found.map((slot) => [slot.id as ID, slot]));
		const kept = new Map<ID, ID | undefined>();
		for (const { sourceId, gauzyId } of maps) {
			const slot = byId.get(gauzyId);
			if (slot && !slot.deletedAt) {
				live.set(sourceId, slot.id as ID);
				continue;
			}
			if (slot && !kept.has(slot.id as ID)) {
				const startedAt = new Date(slot.startedAt);
				const into = await slots.findOne({
					where: {
						tenantId,
						organizationId: slot.organizationId,
						employeeId: slot.employeeId,
						startedAt: dateWithin('merged', new Date(startedAt.getTime() - TIME_SLOT_MS), startedAt)
					},
					order: { startedAt: 'DESC' }
				});
				kept.set(slot.id as ID, into?.id as ID | undefined);
			}
			const into = slot ? kept.get(slot.id as ID) : undefined;
			if (into) {
				live.set(sourceId, into);
			}
		}
		return live;
	}

	/** The slots some logs hold. */
	private async timeSlotIdsOfLogs(ids: ID[], { tenantId }: IHubstaffImportScope): Promise<ID[]> {
		if (!ids.length) {
			return [];
		}
		const logs = await this._timeLogService.typeOrmTimeLogRepository.find({
			where: { id: In(ids), tenantId },
			relations: { timeSlots: true }
		});
		return logs.flatMap(({ timeSlots = [] }) => timeSlots.map(({ id }) => id));
	}

	/**
	 * Takes back the slots of a session an import could not store: each slot no log holds is deleted (soft), and this
	 * connection's map of it is removed, so a later import makes it again. A slot a log holds is left with that log's
	 * time: one the platform gave the import from another log, of the same person and start, or one a growth that went
	 * through holds. Once the deletion is committed, the person's timesheets of the deleted slots' weeks are
	 * recalculated, since their totals count every slot that starts in them. A failure here is logged: the import goes
	 * on as it would have.
	 */
	private async dropTimeSlots(ids: ID[], { integrationId, tenantId }: IHubstaffImportScope): Promise<void> {
		if (!ids.length) {
			return;
		}
		let deleted: TimeSlot[] = [];
		try {
			const manager = this._timeLogService.typeOrmTimeLogRepository.manager;
			await manager.transaction(async (transaction) => {
				// Under their lock, as a growth links them (`linkTimeSlots`): one linked meanwhile is seen held
				await transaction
					.getRepository(TimeSlot)
					.find({ where: { id: In(ids), tenantId }, select: { id: true }, ...rowLock() });
				const slots = await transaction.getRepository(TimeSlot).find({
					where: { id: In(ids), tenantId },
					relations: { timeLogs: true }
				});
				const held = new Set(slots.filter(({ timeLogs }) => timeLogs?.length).map(({ id }) => id));
				const free = ids.filter((id) => !held.has(id));
				if (!free.length) {
					return;
				}
				deleted = slots.filter(({ id }) => !held.has(id));
				await transaction.getRepository(IntegrationMap).delete({
					entity: IntegrationEntity.TIME_SLOT,
					integrationId,
					tenantId,
					gauzyId: In(free)
				});
				await transaction.getRepository(TimeSlot).softDelete({ id: In(free), tenantId });
			});
		} catch (error) {
			this.logger.error(`Hubstaff time slots ${ids.join(', ')} could not be taken back: ${(error as Error)?.message}`);
			return;
		}
		await this.recalculateWeeksOfSlots(deleted, tenantId);
	}

	/**
	 * Recalculates each person's timesheets of the weeks some slots start in. A slot counts in the week of its start:
	 * the range ends just after the last start.
	 */
	private async recalculateWeeksOfSlots(slots: TimeSlot[], tenantId: ID): Promise<void> {
		const byPerson = new Map<string, TimeSlot[]>();
		for (const slot of slots) {
			const key = `${slot.employeeId}|${slot.organizationId}`;
			byPerson.set(key, [...(byPerson.get(key) ?? []), slot]);
		}
		for (const ofPerson of byPerson.values()) {
			const starts = ofPerson.map(({ startedAt }) => new Date(startedAt).getTime());
			const { employeeId, organizationId } = ofPerson[0];
			await this.recalculateWeeksOf(
				{ employeeId, organizationId, tenantId },
				new Date(Math.min(...starts)),
				new Date(Math.max(...starts) + 1)
			);
		}
	}

	/**
	 * Deletes (soft) a client contact this import made and could not map, so a later try makes it once. A failure here
	 * is logged, and the import fails as it would have; within a run, its step is not tried again, as for a record
	 * stored with no map (see `storeWithMap`): the contact is still there, and a try would make a second one.
	 */
	private async dropUnmappedClient(contact: { id?: ID; tenantId?: ID }): Promise<void> {
		if (!contact?.id) {
			return;
		}
		try {
			await this._timeLogService.typeOrmTimeLogRepository.manager
				.getRepository(OrganizationContact)
				.softDelete({ id: contact.id, ...(contact.tenantId ? { tenantId: contact.tenantId } : {}) });
		} catch (error) {
			const reason = (error as Error)?.message;
			this.logger.error(`Hubstaff client contact ${contact.id} has no map and could not be removed: ${reason}`);
			const writes = RUN_WRITES.getStore();
			if (writes) {
				writes.unmapped = true;
			}
		}
	}

	/** Points this connection's maps of deleted logs at the log they were joined into, in the deletion's write. */
	private async repointTimeLogMaps(
		manager: EntityManager,
		from: ID[],
		to: ID,
		{ integrationId, organizationId, tenantId }: IHubstaffImportScope
	): Promise<void> {
		await manager
			.getRepository(IntegrationMap)
			.update(
				{ entity: IntegrationEntity.TIME_LOG, integrationId, organizationId, tenantId, gauzyId: In(from) },
				{ gauzyId: to }
			);
	}

	/** This connection's map of a Hubstaff time id, or `null`. */
	private timeLogMapOf(
		sourceId: string,
		{ integrationId, organizationId, tenantId }: IHubstaffImportScope
	): Promise<IIntegrationMap | null> {
		return this._integrationMapService
			.findOneByOptions({
				where: { entity: IntegrationEntity.TIME_LOG, sourceId, integrationId, organizationId, tenantId }
			})
			.catch(absentAsNull);
	}

	/**
	 * Maps a session to the log that holds it. A map it has already is pointed at that log. When the import changed the
	 * log (`grownAt`, when the log was last written), the map is written as after it (`importStampAfter`), so the log
	 * does not read as changed by a person on the next import. When it wrote nothing to the log, the map is written as
	 * at the import's write before (`importedAt`): dated now, it would hide a change a person made to the log since.
	 */
	private async mapSessionTo(
		sourceId: string,
		gauzyId: ID,
		scope: IHubstaffImportScope,
		own: IIntegrationMap | null,
		grownAt?: Date,
		importedAt?: number
	): Promise<IIntegrationMap> {
		const updatedAt = grownAt ? importStampAfter(grownAt) : importedAt !== undefined ? new Date(importedAt) : null;
		const stamp = updatedAt ? { updatedAt } : {};
		if (own) {
			if (own.gauzyId !== gauzyId || grownAt) {
				await this._integrationMapService.update(own.id, { gauzyId, ...stamp });
			}
			return { ...own, gauzyId };
		}
		const map: IIntegrationMap = await this._commandBus.execute(
			new IntegrationMapSyncEntityCommand({
				gauzyId,
				sourceId,
				entity: IntegrationEntity.TIME_LOG,
				...scope
			})
		);
		if (updatedAt && map?.id) {
			await this._integrationMapService.update(map.id, stamp);
		}
		return map;
	}

	/** Lists a session that was not stored: a log over its time may not change, or its slots could not all be saved. */
	private noteSessionLeft(session: IHubstaffSessionToStore, reason: HubstaffSessionIssue, logIds: ID[]): void {
		this.logger.warn(
			`Hubstaff time ${session.sourceId} was not imported (${reason}): time log ${logIds.join(', ')} keeps its time`
		);
		RUN_ISSUES.getStore()?.({ entity: IntegrationEntity.TIME_LOG, sourceId: session.sourceId, reason, recordIds: logIds });
	}

	/**
	 * Runs an import with a sink for the records it leaves: each one is handed to `sink` as it is left, besides the log
	 * line it always gets. Outside it, a left record is logged only.
	 *
	 * @param sink Takes each record left.
	 * @param work The import.
	 */
	collectIssues<T>(sink: (issue: IHubstaffRunIssue) => void, work: () => Promise<T>): Promise<T> {
		const writes = { unmapped: false };
		return RUN_ISSUES.run(sink, () =>
			RUN_WRITES.run(writes, async () => {
				try {
					return await work();
				} catch (error) {
					// A record its import stored may have no map: tried again, the import would store it a second time.
					// A list too long to read whole is as long the next time, and each try reads all its pages again.
					const again = !writes.unmapped && !(error instanceof HubstaffListTooLongException);
					throw again ? error : notToBeTriedAgain(error);
				}
			})
		);
	}

	/**
	 * Sends one of the platform's commands that store a new record, then its map. When it fails, the record may be
	 * stored with no map, and an import tried again would find no map and store it a second time: within a run, the
	 * run's step is not tried again (see `collectIssues`). Projects, tasks, activities and screenshots are stored this
	 * way; a client whose map fails is taken back, and a time log or a person is found again by its time or its email.
	 *
	 * @param command The command.
	 * @returns What it answered.
	 */
	private async storeWithMap<T>(command: ICommand): Promise<T> {
		try {
			return await this._commandBus.execute(command);
		} catch (error) {
			const writes = RUN_WRITES.getStore();
			if (writes) {
				writes.unmapped = true;
			}
			throw error;
		}
	}

	/** Lists logs a session's log grew over but could not join, because a person changed or locked them meanwhile. */
	private noteJoinLeft(session: IHubstaffSessionToStore, reason: HubstaffSessionIssue, logIds: ID[], keptId: ID): void {
		this.logger.error(
			`Hubstaff time ${session.sourceId}: time log ${keptId} grew over time logs ${logIds.join(', ')}, which were not ` +
				`joined into it (${reason}); they keep their time until an import may join them`
		);
		RUN_ISSUES.getStore()?.({
			entity: IntegrationEntity.TIME_LOG,
			sourceId: session.sourceId,
			reason,
			recordIds: [keptId, ...logIds]
		});
	}

	/**
	 * Syncs an employee from a third-party integration with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {object} params.user - The user object representing the employee from the third-party integration.
	 * @param {string} params.organizationId - The ID of the local organization.
	 * @returns {Promise<any>} - A promise that resolves to the synchronized employee entity.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncEmployee({
		integrationId,
		user,
		organizationId
	}: {
		integrationId: string;
		user: any; // Define the type of `user` object based on your schema
		organizationId: string;
	}): Promise<any> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const record = await this._userService
				.findOneByOptions({
					where: {
						email: user.email,
						tenantId
					}
				})
				.catch(absentAsNull);
			let employee;
			if (record) {
				employee = await this._commandBus.execute(new EmployeeGetCommand({ where: { userId: record.id } }));
			} else {
				const [role, organization] = await Promise.all([
					await this._roleService.findOneByOptions({
						where: {
							name: RolesEnum.EMPLOYEE,
							tenantId
						}
					}),
					await this._organizationService.findOneByOptions({
						where: {
							id: organizationId,
							tenantId
						}
					})
				]);
				const [firstName, lastName] = user.name.split(' ');
				const isActive = user.status === 'active' ? true : false;
				employee = await this._commandBus.execute(
					new EmployeeCreateCommand({
						user: {
							email: user.email,
							firstName,
							lastName,
							role,
							tags: null,
							tenantId,
							preferredComponentLayout: ComponentLayoutStyleEnum.TABLE,
							thirdPartyId: user.id
						},
						password: integratedUserPassword(),
						organization,
						startedWorkOn: new Date(moment().format('YYYY-MM-DD HH:mm:ss')),
						isActive,
						tenantId
					})
				);
			}
			return await this._commandBus.execute(
				new IntegrationMapSyncEntityCommand({
					gauzyId: employee.id,
					integrationId,
					sourceId: user.id,
					entity: IntegrationEntity.EMPLOYEE,
					organizationId
				})
			);
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync ${IntegrationEntity.EMPLOYEE}`);
		}
	}

	/**
	 * Handles synchronization of an employee from a third-party integration with the local system.
	 *
	 * @param {object} params - The parameters object.
	 * @param {string} params.user_id - The ID of the user in the third-party integration.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {string} params.token - The access token for authentication with the third-party API.
	 * @param {string} params.organizationId - The ID of the local organization.
	 * @returns {Promise<any>} - A promise that resolves to the synchronized employee entity.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	private async _handleEmployee({
		user_id,
		integrationId,
		token,
		organizationId
	}: {
		user_id: string;
		integrationId: string;
		token: HubstaffAccess;
		organizationId: string;
	}): Promise<any> {
		try {
			const { user } = await this.fetchIntegration(`users/${user_id}`, token);
			return await this.syncEmployee({
				integrationId,
				user,
				organizationId
			});
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t handle ${IntegrationEntity.EMPLOYEE}`);
		}
	}

	/**
	 * Handles synchronization of projects from a third-party integration with the local system.
	 *
	 * @param {string} sourceId - The ID of the organization in the third-party integration.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} gauzyId - The ID of the local organization in Gauzy.
	 * @param {string} token - The access token for authentication with the third-party API.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to the synchronized projects.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	private async _handleProjects(
		sourceId: string,
		integrationId: string,
		gauzyId: string,
		token: HubstaffAccess
	): Promise<IIntegrationMap[]> {
		try {
			const pages = await this.eachPage<any, IIntegrationMap[]>(
				`organizations/${sourceId}/projects?status=all`,
				'projects',
				token,
				(projects) =>
					this.syncProjects({
						integrationId,
						organizationId: gauzyId,
						projects: projects.map(({ name, id, billable, description }) => ({
							name,
							sourceId: id,
							billable,
							description
						})),
						token
					})
			);
			return pages.flat();
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(`Can\'t handle ${IntegrationEntity.PROJECT}`);
		}
	}

	/**
	 * Handles synchronization of clients from a third-party integration with the local system.
	 *
	 * @param {string} sourceId - The ID of the organization in the third-party integration.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} gauzyId - The ID of the local organization in Gauzy.
	 * @param {string} token - The access token for authentication with the third-party API.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to the synchronized clients.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	private async _handleClients(
		sourceId: string,
		integrationId: string,
		gauzyId: string,
		token: HubstaffAccess,
		linking = HubstaffClientLinking.CREATE
	): Promise<IIntegrationMap[]> {
		try {
			const pages = await this.eachPage<any, IIntegrationMap[]>(
				`organizations/${sourceId}/clients?status=active`,
				'clients',
				token,
				(clients) =>
					this.syncClients({
						integrationId,
						organizationId: gauzyId,
						clients,
						linking
					})
			);
			return pages.flat();
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t handle ${IntegrationEntity.CLIENT}`);
		}
	}

	/**
	 * Handles synchronization of tasks from a third-party integration with the local system.
	 *
	 * @param {any[]} projectsMap - Array of projects mapped with sourceId and gauzyId.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} token - The access token for authentication with the third-party API.
	 * @param {string} gauzyId - The ID of the local organization in Gauzy.
	 * @returns {Promise<IIntegrationMap[][]>} - A promise that resolves to an array of synchronized tasks.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	private async _handleTasks(
		projectsMap: any[],
		integrationId: string,
		token: HubstaffAccess,
		gauzyId: string
	): Promise<IIntegrationMap[][]> {
		try {
			// One project at a time, so tasks are created one at a time.
			const tasksMap: IIntegrationMap[][] = [];
			for (const project of projectsMap) {
				const pages = await this.eachPage<any, IIntegrationMap[]>(
					`projects/${project.sourceId}/tasks`,
					'tasks',
					token,
					(tasks) =>
						this.syncTasks({
							integrationId,
							tasks,
							projectId: project.gauzyId,
							organizationId: gauzyId
						})
				);
				tasksMap.push(pages.flat());
			}
			return tasksMap;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t handle ${IntegrationEntity.TASK}`);
		}
	}

	/**
	 * Sync URL activities from a third-party integration with the local system.
	 *
	 * @param {object} param0 - Parameters for synchronization.
	 * @param {string} param0.integrationId - The ID of the integration.
	 * @param {string} param0.projectId - The ID of the project associated with the activities.
	 * @param {object[]} param0.activities - Array of URL activities to sync.
	 * @param {string} param0.token - Access token for authentication with the third-party API.
	 * @param {string} param0.organizationId - The ID of the local organization in Gauzy.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of synchronized integration maps.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncUrlActivities({
		integrationId,
		projectId,
		activities,
		token,
		organizationId
	}): Promise<IIntegrationMap[]> {
		try {
			const tenantId = RequestContext.currentTenantId();
			return await settledAll(
				activities.map(async ({ id, site, tracked, user_id, time_slot, task_id }) => {
					const time = moment(time_slot).format('HH:mm:ss');
					const date = moment(time_slot).format('YYYY-MM-DD');

					const employee = await this._getEmployeeByHubstaffUserId(
						user_id,
						token,
						integrationId,
						organizationId
					);
					const { record: task } = await this._integrationMapService.findOneOrFailByOptions({
						where: {
							sourceId: task_id,
							entity: IntegrationEntity.TASK,
							organizationId,
							tenantId
						}
					});
					const entity: IActivity = {
						title: site,
						duration: tracked,
						type: ActivityType.URL,
						time,
						date,
						projectId,
						employeeId: employee ? employee.gauzyId : null,
						taskId: task ? task.gauzyId : null,
						organizationId,
						activityTimestamp: time_slot
					};
					return await this.storeWithMap(
						new IntegrationMapSyncActivityCommand({
							entity,
							sourceId: id,
							integrationId,
							organizationId
						})
					);
				})
			);
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync URL ${IntegrationEntity.ACTIVITY}`);
		}
	}

	/**
	 * Auto-sync URL activities for separate projects within a specified date range.
	 *
	 * @param {IIntegrationMap[]} projectsMap - Array of projects to sync URL activities for.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} token - Access token for authentication with the third-party API.
	 * @param {string} organizationId - The ID of the local organization in Gauzy.
	 * @param {IDateRangeActivityFilter} dateRange - Date range filter for activities.
	 * @returns {Promise<any[]>} - A promise that resolves to an array of mapped URL activities.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	private async _handleUrlActivities(
		projectsMap: IIntegrationMap[],
		integrationId: string,
		token: HubstaffAccess,
		organizationId: string,
		dateRange: IDateRangeActivityFilter
	) {
		try {
			const start = moment(dateRange.start).format('YYYY-MM-DD');
			const end = moment(dateRange.end).format('YYYY-MM-DD');

			const urlActivitiesMapped = await settledAll(
				projectsMap.map(async (project) => {
					const { gauzyId, sourceId } = project;
					// Each page is stored before the next is read.
					const pages = await this.eachPage<any, any[]>(
						`projects/${sourceId}/url_activities?time_slot[start]=${start}&time_slot[stop]=${end}`,
						'urls',
						token,
						(activities) =>
							this.syncUrlActivities({
								integrationId,
								projectId: gauzyId,
								activities,
								token,
								organizationId
							})
					);
					return pages.flat();
				})
			);
			return urlActivitiesMapped;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t handle URL ${IntegrationEntity.ACTIVITY}`);
		}
	}

	/**
	 * Sync application activities with the local database.
	 *
	 * @param {Object} param0 - Parameters for synchronizing application activities.
	 * @param {string} param0.integrationId - The ID of the integration.
	 * @param {string} param0.projectId - The ID of the project associated with the activities.
	 * @param {any[]} param0.activities - Array of application activities to sync.
	 * @param {string} param0.token - Access token for authentication with the third-party API.
	 * @param {string} param0.organizationId - The ID of the local organization in Gauzy.
	 * @returns {Promise<IIntegrationMap[]>} - A promise that resolves to an array of integration mappings.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	async syncAppActivities({
		integrationId,
		projectId,
		activities,
		token,
		organizationId
	}): Promise<IIntegrationMap[]> {
		try {
			const tenantId = RequestContext.currentTenantId();

			// Map application activities and synchronize them
			return await settledAll(
				activities.map(async ({ id, name, tracked, user_id, time_slot, task_id }) => {
					const time = moment(time_slot).format('HH:mm:ss');
					const date = moment(time_slot).format('YYYY-MM-DD');

					// Fetch employee from local database or sync if not found
					const employee = await this._getEmployeeByHubstaffUserId(
						user_id,
						token,
						integrationId,
						organizationId
					);

					// Fetch task mapping from local database
					const { record: task } = await this._integrationMapService.findOneOrFailByOptions({
						where: {
							sourceId: task_id,
							entity: IntegrationEntity.TASK,
							organizationId,
							tenantId
						}
					});

					// Prepare activity entity to sync
					const entity: IActivity = {
						title: name,
						duration: tracked,
						type: ActivityType.APP,
						time,
						date,
						projectId,
						employeeId: employee ? employee.gauzyId : null,
						taskId: task ? task.gauzyId : null,
						organizationId,
						activityTimestamp: time_slot
					};

					// Execute command to sync activity with local database
					return await this.storeWithMap(
						new IntegrationMapSyncActivityCommand({
							entity,
							sourceId: id,
							integrationId,
							organizationId
						})
					);
				})
			);
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync APP ${IntegrationEntity.ACTIVITY}`);
		}
	}

	/**
	 * Auto sync for application activities for separate projects.
	 *
	 * @param {IIntegrationMap[]} projectsMap - Array of projects to sync application activities for.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} token - Access token for authentication with the third-party API.
	 * @param {string} organizationId - The ID of the local organization in Gauzy.
	 * @param {IDateRangeActivityFilter} dateRange - Date range filter for activities to sync.
	 * @returns {Promise<any[]>} - A promise that resolves to an array of mapped application activities.
	 * @throws {BadRequestException} - Throws a bad request exception if the sync operation fails.
	 */
	private async _handleAppActivities(
		projectsMap: IIntegrationMap[],
		integrationId: string,
		token: HubstaffAccess,
		organizationId: string,
		dateRange: IDateRangeActivityFilter
	): Promise<any[]> {
		try {
			const start = moment(dateRange.start).format('YYYY-MM-DD');
			const end = moment(dateRange.end).format('YYYY-MM-DD');

			// Map application activities for each project and sync
			const appActivitiesMapped = await settledAll(
				projectsMap.map(async (project) => {
					const { gauzyId, sourceId } = project;
					// Each page is stored before the next is read.
					const pages = await this.eachPage<any, any[]>(
						`projects/${sourceId}/application_activities?time_slot[start]=${start}&time_slot[stop]=${end}`,
						'applications',
						token,
						(activities) =>
							this.syncAppActivities({
								integrationId,
								projectId: gauzyId,
								activities,
								token,
								organizationId
							})
					);
					return pages.flat();
				})
			);

			return appActivitiesMapped;
		} catch (error) {
			keepHubstaffRefusal(error);
			console.error(`Error handling APP activities:`, error.message);
			throw new BadRequestException(`Can't handle APP ${IntegrationEntity.ACTIVITY}`, error.message);
		}
	}

	/**
	 * Imports the tracked time of a Hubstaff organization's synced projects.
	 *
	 * Activities are read for the whole Hubstaff organization in windows of at most seven days, each window read page
	 * by page, whatever the range. Each person's slots of one project and task become that person's own sessions: two
	 * people who tracked the same hour, or one person on two tasks, never share a time log. A session still going at the
	 * end of a window is completed with the next window's slots before it is stored.
	 *
	 * @param projectsMap - The synced projects; slots of other projects are left out.
	 * @param integrationId - The ID of the integration.
	 * @param token - The access the activities are read with.
	 * @param organizationId - The ID of the local organization in Gauzy.
	 * @param dateRange - The range to import.
	 * @param hubstaffOrganizationId - The Hubstaff organization the projects belong to.
	 * @returns The integrated time logs.
	 */
	private async _handleActivities(
		projectsMap: IIntegrationMap[],
		integrationId: string,
		token: HubstaffAccess,
		organizationId: string,
		dateRange: IDateRangeActivityFilter,
		hubstaffOrganizationId: string
	): Promise<IIntegrationMap[]> {
		try {
			const start = moment(dateRange.start).format('YYYY-MM-DD');
			const end = moment(dateRange.end).format('YYYY-MM-DD');
			const projects = projectsBySourceId(projectsMap);
			const windows = activityWindows(start, end);

			const integratedTimeLogs: IIntegrationMap[] = [];
			let carried: IHubstaffTimeSlotActivity[] = [];

			for (const [index, window] of windows.entries()) {
				const imported = await this.importTimeWindow({
					projects,
					integrationId,
					token,
					organizationId,
					hubstaffOrganizationId,
					window,
					carried,
					last: index === windows.length - 1
				});
				carried = imported.carried;
				integratedTimeLogs.push(...imported.timeLogs);
			}
			return integratedTimeLogs;
		} catch (error) {
			keepHubstaffRefusal(error);
			if (error instanceof HttpException) {
				// Re-throw HTTP exceptions with original response and status
				throw new HttpException(error.getResponse(), error.getStatus());
			}
			// Throw a BadRequestException with detailed error message
			throw new BadRequestException(`Can't handle ${IntegrationEntity.ACTIVITY}`, error.message);
		}
	}

	/**
	 * Auto sync screenshots activities for separate projects.
	 *
	 * @param {IIntegrationMap[]} projectsMap - Array of projects to sync screenshots activities for.
	 * @param {string} integrationId - The ID of the integration.
	 * @param {string} token - Access token for authentication with the third-party API.
	 * @param {string} organizationId - The ID of the local organization in Gauzy.
	 * @param {IDateRangeActivityFilter} dateRange - Date range filter for screenshots activities to sync.
	 * @returns {Promise<IIntegrationMap[][]>} - A promise that resolves to an array of arrays of integrated screenshots activities.
	 * @throws {BadRequestException} - Throws a bad request exception with a detailed error message if the sync operation fails.
	 */
	private async _handleScreenshots(
		projectsMap: IIntegrationMap[],
		integrationId: string,
		token: HubstaffAccess,
		organizationId: string,
		dateRange: IDateRangeActivityFilter
	): Promise<IIntegrationMap[][]> {
		try {
			const start = moment(dateRange.start).format('YYYY-MM-DD');
			const end = moment(dateRange.end).format('YYYY-MM-DD');

			return await settledAll(
				projectsMap.map(async (project) => {
					const { sourceId } = project;
					// Each page is stored before the next is read.
					const pages = await this.eachPage<any, IIntegrationMap[]>(
						`projects/${sourceId}/screenshots?time_slot[start]=${start}&time_slot[stop]=${end}`,
						'screenshots',
						token,
						(screenshots) =>
							this.syncScreenshots({
								integrationId,
								screenshots,
								token,
								organizationId
							})
					);
					return pages.flat();
				})
			);
		} catch (error) {
			keepHubstaffRefusal(error);
			// Throw a BadRequestException with detailed error message
			throw new BadRequestException(`Can't handle activities ${IntegrationEntity.SCREENSHOT}`, error.message);
		}
	}

	/**
	 * Imports the tracked time of one window of at most seven days (see `activityWindows`): the Hubstaff organization's
	 * slots of the synced projects, read page by page, stored as each person's sessions. A session still going at the
	 * window's end is not stored: its slots are carried into the next window, unless this window is the last.
	 *
	 * @returns The time logs it stored, and the slots it carries.
	 */
	async importTimeWindow({
		projects,
		integrationId,
		token,
		organizationId,
		hubstaffOrganizationId,
		window,
		carried,
		last,
		beforeSync
	}: {
		/** The synced projects: Hubstaff id → project id. */
		projects: Map<string, ID>;
		integrationId: ID;
		token: HubstaffAccess;
		organizationId: ID;
		hubstaffOrganizationId: string;
		window: { start: string; stop: string };
		carried: IHubstaffTimeSlotActivity[];
		last: boolean;
		/** Called with the projects (Hubstaff ids) of the sessions about to be stored, before they are. */
		beforeSync?: (projectSourceIds: string[]) => Promise<void>;
	}): Promise<{ timeLogs: IIntegrationMap[]; carried: IHubstaffTimeSlotActivity[] }> {
		const slots = await this.readAll<IHubstaffTimeSlotActivity>(
			`organizations/${hubstaffOrganizationId}/activities?time_slot[start]=${window.start}&time_slot[stop]=${window.stop}`,
			'activities',
			token
		);
		const ofSyncedProjects = slots.filter((slot) => projects.has(String(slot.project_id)));
		const { ready, open } = splitAtWindowEnd(
			sessionsFromSlots(uniqueSlots([...carried, ...ofSyncedProjects])),
			last ? undefined : window.stop
		);
		const timeLogs: IIntegrationMap[] = [];
		const byProject = sessionsByProject(ready);
		if (byProject.size) {
			await beforeSync?.([...byProject.keys()]);
		}
		for (const [projectSourceId, sessions] of byProject) {
			timeLogs.push(
				...(await this.syncTimeLogs(sessions, token, integrationId, organizationId, projects.get(projectSourceId)))
			);
		}
		return { timeLogs, carried: open.flatMap((session) => session.timeSlots) };
	}

	/**
	 * What a connection imports, by its entity settings, read as the sync of the Hubstaff page reads them: projects and
	 * clients when they have a setting, and tasks, tracked time with its activities, and screenshots when the setting
	 * tied to the projects says to sync them.
	 */
	async syncedEntitiesOf(integrationId: ID): Promise<IHubstaffSyncedEntities> {
		const { entitySettings = [] } = await this._integrationTenantService.findOneByIdString(integrationId, {
			relations: { entitySettings: { tiedEntities: true } }
		});
		const project = entitySettings.find((setting) => setting.entity === IntegrationEntity.PROJECT);
		const tied = (entity: IntegrationEntity) =>
			Boolean(project?.tiedEntities?.some((setting) => setting.entity === entity && setting.sync));
		return {
			projects: Boolean(project),
			tasks: tied(IntegrationEntity.TASK),
			activities: tied(IntegrationEntity.ACTIVITY),
			screenshots: tied(IntegrationEntity.SCREENSHOT),
			clients: entitySettings.some((setting) => setting.entity === IntegrationEntity.CLIENT)
		};
	}

	/** The Hubstaff ids of the records of a kind this connection imported into an organization. */
	async mappedSourceIds(
		integrationId: ID,
		organizationId: ID,
		entity: IntegrationEntity,
		since?: Date
	): Promise<Set<string>> {
		const maps = await this._integrationMapService.find({
			where: {
				integrationId,
				organizationId,
				tenantId: RequestContext.currentTenantId(),
				entity,
				...(since ? { createdAt: MoreThanOrEqual(since) } : {})
			}
		});
		return new Set(maps.map(({ sourceId }) => String(sourceId)));
	}

	/** For a run: the projects of a Hubstaff organization (see `_handleProjects`). */
	importProjects(hubstaffOrganizationId: string, integrationId: ID, organizationId: ID, token: HubstaffAccess) {
		return this._handleProjects(hubstaffOrganizationId, integrationId, organizationId, token);
	}

	/** For a run: the clients of a Hubstaff organization (see `_handleClients`), new ones treated as `linking` says. */
	importClients(
		hubstaffOrganizationId: string,
		integrationId: ID,
		organizationId: ID,
		token: HubstaffAccess,
		linking = HubstaffClientLinking.CREATE
	) {
		return this._handleClients(hubstaffOrganizationId, integrationId, organizationId, token, linking);
	}

	/** For a run: the tasks of the synced projects (see `_handleTasks`). */
	importTasks(projectsMap: IIntegrationMap[], integrationId: ID, organizationId: ID, token: HubstaffAccess) {
		return this._handleTasks(projectsMap, integrationId, token, organizationId);
	}

	/** For a run: the application and URL activities of the synced projects over a range. */
	async importActivities(
		projectsMap: IIntegrationMap[],
		integrationId: ID,
		organizationId: ID,
		token: HubstaffAccess,
		dateRange: IDateRangeActivityFilter
	): Promise<{ application: unknown[]; urls: unknown[] }> {
		return {
			application: await this._handleAppActivities(projectsMap, integrationId, token, organizationId, dateRange),
			urls: await this._handleUrlActivities(projectsMap, integrationId, token, organizationId, dateRange)
		};
	}

	/** For a run: the screenshots of the synced projects over a range (see `_handleScreenshots`). */
	importScreenshots(
		projectsMap: IIntegrationMap[],
		integrationId: ID,
		organizationId: ID,
		token: HubstaffAccess,
		dateRange: IDateRangeActivityFilter
	) {
		return this._handleScreenshots(projectsMap, integrationId, token, organizationId, dateRange);
	}

	/**
	 * Automatically synchronize data for integrated entities based on entity settings.
	 *
	 * @param {Object} params - Parameters object containing integration details and synchronization configurations.
	 * @param {string} params.integrationId - The ID of the integration.
	 * @param {string} params.gauzyId - The ID of the local organization in Gauzy.
	 * @param {string} params.sourceId - The ID of the organization/source in the external system.
	 * @param {string} params.token - Access token for authentication with the third-party API.
	 * @param {IDateRangeActivityFilter} params.dateRange - Date range filter for activities to sync.
	 * @returns {Promise<Object[]>} - A promise that resolves to an array of objects containing synchronized data for each entity.
	 * @throws {BadRequestException} - Throws a bad request exception with a detailed error message if any synchronization operation fails.
	 */
	async autoSync({
		integrationId,
		gauzyId,
		sourceId,
		token,
		dateRange
	}: {
		integrationId: string;
		gauzyId: string;
		sourceId: string;
		token: HubstaffAccess;
		dateRange: IDateRangeActivityFilter;
	}): Promise<Object[]> {
		console.log(`${IntegrationEnum.HUBSTAFF} integration start for ${integrationId}`);
		/**
		 * GET organization tenant integration entities settings
		 */
		const { entitySettings } = await this._integrationTenantService.findOneByIdString(integrationId, {
			relations: {
				entitySettings: {
					tiedEntities: true
				}
			}
		});

		//entities have depended entity. eg to fetch Task we need Project id or Org id, because our Task entity is related to Project, the relation here is same, we need project id to fetch Tasks
		const integratedMaps = await Promise.all(
			entitySettings.map(async (setting) => {
				switch (setting.entity) {
					case IntegrationEntity.PROJECT:
						let tasks, activities, screenshots;
						const projectsMap: IIntegrationMap[] = await this._handleProjects(
							sourceId,
							integrationId,
							gauzyId,
							token
						);

						/**
						 * Tasks Sync
						 */
						const taskSetting: IIntegrationEntitySetting = setting.tiedEntities.find(
							(res) => res.entity === IntegrationEntity.TASK
						);
						if (isObject(taskSetting) && taskSetting.sync) {
							tasks = await this._handleTasks(projectsMap, integrationId, token, gauzyId);
						}

						/**
						 * Activity Sync
						 */
						const activitySetting: IIntegrationEntitySetting = setting.tiedEntities.find(
							(res) => res.entity === IntegrationEntity.ACTIVITY
						);
						if (isObject(activitySetting) && activitySetting.sync) {
							activities = await this._handleActivities(
								projectsMap,
								integrationId,
								token,
								gauzyId,
								dateRange,
								sourceId
							);
							activities.application = await this._handleAppActivities(
								projectsMap,
								integrationId,
								token,
								gauzyId,
								dateRange
							);
							activities.urls = await this._handleUrlActivities(
								projectsMap,
								integrationId,
								token,
								gauzyId,
								dateRange
							);
						}

						/**
						 * Activity Screenshot Sync
						 */
						const screenshotSetting: IIntegrationEntitySetting = setting.tiedEntities.find(
							(res) => res.entity === IntegrationEntity.SCREENSHOT
						);
						if (isObject(screenshotSetting) && screenshotSetting.sync) {
							screenshots = await this._handleScreenshots(
								projectsMap,
								integrationId,
								token,
								gauzyId,
								dateRange
							);
						}
						return { tasks, projectsMap, activities, screenshots };
					case IntegrationEntity.CLIENT:
						const clients = await this._handleClients(sourceId, integrationId, gauzyId, token);
						return { clients };
				}
			})
		);
		console.log(`${IntegrationEnum.HUBSTAFF} integration end for ${integrationId}`);

		// The run finished: stamp the connection and announce it (`integration_tenant.synced`) in one transaction. A run
		// that failed above threw before reaching this, so a failure is never announced as a completion. The recording
		// is the run's epilogue, not part of the import — Hubstaff stamped nothing before it existed — so a recording
		// that cannot be made is logged and the run answers what it imported, as it always did.
		try {
			await this._integrationTenantSyncService.recordSyncCompleted(integrationId, {
				organizationId: gauzyId,
				counts: hubstaffSyncCounts(integratedMaps as Array<Record<string, unknown>>)
			});
		} catch (error) {
			keepHubstaffRefusal(error);
			this.logger.warn(
				`The finished ${IntegrationEnum.HUBSTAFF} sync of integration ${integrationId} could not be recorded: ${(error as Error)?.message}`
			);
		}

		return integratedMaps;
	}

	/**
	 * Format Hubstaff time slot activities into structured time log entries: one per person, project and task for each
	 * stretch of time their slots cover, so two people's slots never become one time log.
	 *
	 * @param {IHubstaffTimeSlotActivity[]} slots - Array of Hubstaff time slot activities.
	 * @returns {any[]} - Array of structured time log entries.
	 */
	formatLogsFromSlots(slots: IHubstaffTimeSlotActivity[]): any[] {
		if (isEmpty(slots)) {
			return;
		}
		return sessionsFromSlots(slots);
	}

	/**
	 * Extracts logs activity from time slots: one entry per person, project and task for each stretch of time their slots
	 * cover, never one person's entry holding another's slots.
	 *
	 * @param {IHubstaffTimeSlotActivity[]} timeSlots - Array of Hubstaff time slot activities.
	 * @returns {IHubstaffLogFromTimeSlots[]} - Array of structured log activities.
	 */
	getLogsActivityFromSlots(timeSlots: IHubstaffTimeSlotActivity[]): IHubstaffLogFromTimeSlots[] {
		return sessionsFromSlots(timeSlots).map(({ id, date, user_id, project_id, task_id, logType }) => ({
			id,
			date: date as unknown as Date,
			user_id,
			project_id,
			task_id,
			logType
		}));
	}
}
