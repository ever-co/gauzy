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
import { CommandBus } from '@nestjs/cqrs';
import { AxiosError, AxiosResponse, isAxiosError } from 'axios';
import { catchError, firstValueFrom, lastValueFrom, map, switchMap } from 'rxjs';
import * as moment from 'moment';
import { In, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { environment as env } from '@gauzy/config';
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
	IHubstaffTimeSlotActivity,
	IHubstaffLogFromTimeSlots,
	IOrganization,
	IOrganizationCreateInput,
	IOrganizationUpdateInput
} from '@gauzy/contracts';
import {
	EmployeeCreateCommand,
	EmployeeGetCommand,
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
	TimeLogService,
	OrganizationContactCreateCommand,
	RequestContext,
	DEFAULT_ENTITY_SETTINGS,
	PROJECT_TIED_ENTITIES,
	runOutsideOrganizationBoundary
} from '@gauzy/core';
import { HUBSTAFF_AUTHORIZATION_URL } from './hubstaff.config';
import {
	describeHubstaffFailure,
	formatHubstaffFailure,
	HubstaffListTooLongException,
	HubstaffRequestException,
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
import { HubstaffWaitBudget } from './hubstaff-request-pacer';
import { absentAsNull, HubstaffSingleFlight, IHubstaffRoundedBudget, roundedBudget } from './hubstaff-records';
import {
	activityWindows,
	sessionsByProject,
	sessionsFromSlots,
	splitAtWindowEnd,
	uniqueSlots
} from './hubstaff-time-import';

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
		private readonly _timeLogService: TimeLogService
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

		return await lastValueFrom(tokens$);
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
					await this._commandBus.execute(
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
			console.log(
				`Error while syncing ${IntegrationEntity.PROJECT} entity for organization (${organizationId}): %s`,
				error?.message
			);
			throw new HttpException({ message: error?.message, error }, HttpStatus.BAD_REQUEST);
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
			console.log(
				`Error while syncing ${IntegrationEntity.ORGANIZATION} entity (${organizationId}): %s`,
				error?.message
			);
			throw new HttpException({ message: error?.message, error }, HttpStatus.BAD_REQUEST);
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
		clients
	}: {
		integrationId: string;
		organizationId: string;
		clients: Array<{ id: string; name: string; emails: string[]; phone: string; budget?: any }>;
	}): Promise<IIntegrationMap[]> {
		try {
			// One at a time, so a client listed twice in one run is created once; a lookup that fails stops the step
			// rather than create a second client.
			const integrated: IIntegrationMap[] = [];
			for (const { id, name, emails, phone, budget = {} as any } of clients) {
				const record = await this._integrationMapService
					.findOneByOptions({
						where: {
							sourceId: id,
							entity: IntegrationEntity.CLIENT,
							organizationId
						}
					})
					.catch(absentAsNull);
				if (record) {
					integrated.push(record);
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
				integrated.push(
					await this._commandBus.execute(
						new IntegrationMapSyncEntityCommand({
							gauzyId: gauzyClient.id,
							integrationId,
							sourceId: id,
							entity: IntegrationEntity.CLIENT,
							organizationId
						})
					)
				);
			}
			return integrated;
		} catch (error) {
			keepHubstaffRefusal(error);
			throw new BadRequestException(error, `Can\'t sync ${IntegrationEntity.CLIENT}`);
		}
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
					await this._commandBus.execute(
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
					await this._commandBus.execute(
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

				// Time imported before sessions were kept per person and task may already cover this one: it is not
				// imported a second time over the same hours.
				const covering = await this.earlierImportCovering(
					String(id),
					(timeSlots ?? []).map((slot: IHubstaffTimeSlotActivity) => String(slot.id)),
					employee.gauzyId,
					startedAt,
					stoppedAt,
					integrationId,
					organizationId,
					tenantId
				);
				if (covering) {
					integratedTimeLogs.push(covering);
					continue;
				}
				const { record } = await this._integrationMapService.findOneOrFailByOptions({
					where: {
						sourceId: task_id,
						entity: IntegrationEntity.TASK,
						organizationId,
						tenantId
					}
				});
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
	 * For a session whose id is not mapped yet: the time log this connection imported earlier for the same person over
	 * all of its time, mapped now under the session's id as well, so nothing is created over it. Imports made before
	 * sessions were kept per person and task stored a person's touching tasks (and other people's slots) as one log,
	 * under another slot's id, and mapped each of its slots.
	 *
	 * Only such an import counts: one that mapped the session's own slots already. A log of other work stored over
	 * the same time (another task the person switched to within a slot, imported in this run) holds none of them, and
	 * the session gets its own log. A log over part of the session only does not hold it either.
	 *
	 * @returns The session's map to that time log, or `null` when the session is mapped already or no earlier import
	 * of this connection covers it.
	 */
	private async earlierImportCovering(
		sourceId: string,
		slotIds: string[],
		employeeId: ID,
		startedAt: Date,
		stoppedAt: Date,
		integrationId: string,
		organizationId: string,
		tenantId: string
	): Promise<IIntegrationMap | null> {
		const own = await this._integrationMapService
			.findOneByOptions({
				where: { entity: IntegrationEntity.TIME_LOG, sourceId, integrationId, organizationId, tenantId }
			})
			.catch((error) => {
				if (error instanceof NotFoundException) {
					return null;
				}
				throw error;
			});
		if (own) {
			return null;
		}
		const slotMaps = slotIds.length
			? await this._integrationMapService.find({
					where: {
						entity: IntegrationEntity.TIME_SLOT,
						integrationId,
						organizationId,
						tenantId,
						sourceId: In(slotIds)
					}
			  })
			: [];
		if (!slotMaps.length) {
			return null;
		}
		const sessionSlots = new Set(slotMaps.map(({ gauzyId }) => gauzyId));

		// Only a log holding one of the session's slots: one of other work over the same time holds none of them
		const overlapping = (
			await this._timeLogService.typeOrmTimeLogRepository.find({
				select: { id: true, timeSlots: { id: true } },
				relations: { timeSlots: true },
				where: {
					tenantId,
					organizationId,
					employeeId,
					source: TimeLogSourceEnum.HUBSTAFF,
					startedAt: LessThanOrEqual(startedAt),
					stoppedAt: MoreThanOrEqual(stoppedAt)
				},
				order: { startedAt: 'ASC' }
			})
		).filter(({ timeSlots = [] }) => timeSlots.some(({ id }) => sessionSlots.has(id)));
		if (!overlapping.length) {
			return null;
		}
		const maps = await this._integrationMapService.find({
			where: {
				entity: IntegrationEntity.TIME_LOG,
				integrationId,
				organizationId,
				tenantId,
				gauzyId: In(overlapping.map(({ id }) => id))
			}
		});
		const imported = new Set(maps.map(({ gauzyId }) => gauzyId));
		const log = overlapping.find(({ id }) => imported.has(id));
		if (!log) {
			return null;
		}

		this.logger.log(`Hubstaff time ${sourceId} is covered by time log ${log.id} imported earlier: nothing created`);
		return await this._commandBus.execute(
			new IntegrationMapSyncEntityCommand({
				gauzyId: log.id,
				sourceId,
				entity: IntegrationEntity.TIME_LOG,
				integrationId,
				organizationId,
				tenantId
			})
		);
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
						password: env.defaultIntegratedUserPass,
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
		token: HubstaffAccess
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
						clients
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
			return await Promise.all(
				await activities.map(async ({ id, site, tracked, user_id, time_slot, task_id }) => {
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
					return await this._commandBus.execute(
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

			const urlActivitiesMapped = await Promise.all(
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
			return await Promise.all(
				await activities.map(async ({ id, name, tracked, user_id, time_slot, task_id }) => {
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
					return await this._commandBus.execute(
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
			const appActivitiesMapped = await Promise.all(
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
			const projects = new Map(projectsMap.map((project) => [String(project.sourceId), project.gauzyId]));
			const windows = activityWindows(start, end);

			const integratedTimeLogs: IIntegrationMap[] = [];
			let carried: IHubstaffTimeSlotActivity[] = [];

			for (const [index, window] of windows.entries()) {
				const slots = await this.readAll<IHubstaffTimeSlotActivity>(
					`organizations/${hubstaffOrganizationId}/activities?time_slot[start]=${window.start}&time_slot[stop]=${window.stop}`,
					'activities',
					token
				);
				const ofSyncedProjects = slots.filter((slot) => projects.has(String(slot.project_id)));
				const { ready, open } = splitAtWindowEnd(
					sessionsFromSlots(uniqueSlots([...carried, ...ofSyncedProjects])),
					index === windows.length - 1 ? undefined : window.stop
				);
				carried = open.flatMap((session) => session.timeSlots);

				for (const [projectSourceId, sessions] of sessionsByProject(ready)) {
					integratedTimeLogs.push(
						...(await this.syncTimeLogs(
							sessions,
							token,
							integrationId,
							organizationId,
							projects.get(projectSourceId)
						))
					);
				}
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

			return await Promise.all(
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
