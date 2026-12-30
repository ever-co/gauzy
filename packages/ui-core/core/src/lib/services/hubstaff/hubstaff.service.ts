import { Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable, BehaviorSubject, forkJoin, debounceTime } from 'rxjs';
import { v4 as uuid } from 'uuid';
import { switchMap, tap } from 'rxjs/operators';
import { clone } from 'underscore';
import moment from 'moment';
import {
	IIntegrationTenant,
	ID,
	IHubstaffOrganization,
	IHubstaffProject,
	IHubstaffRun,
	IHubstaffRunPage,
	IHubstaffRunStartInput,
	IHubstaffSyncOptionsInput,
	IHubstaffSyncState,
	IIntegrationEntitySetting,
	IIntegrationMap,
	IntegrationEntity,
	IDateRangeActivityFilter,
	IEntitySettingToSync
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { environment } from '@gauzy/ui-config';
import { HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION } from '../../interceptors/hubstaff-token-interceptor';

/** How the page wants an expired authorization told by the requests that read Hubstaff. */
export interface IHubstaffReadOptions {
	/** The page tells it: the user is not sent to authorize again. */
	staysOnExpiredAuthorization?: boolean;
}

const TODAY = new Date();

const DEFAULT_DATE_RANGE = {
	start: new Date(moment().subtract(6, 'days').format('YYYY-MM-DD')),
	end: new Date(moment().add(1, 'days').format('YYYY-MM-DD'))
};

@Injectable({
	providedIn: 'root'
})
export class HubstaffService {
	private _entitiesToSync$: BehaviorSubject<IEntitySettingToSync> = new BehaviorSubject({
		previousValue: [],
		currentValue: []
	});
	private _dateRangeActivity$: BehaviorSubject<IDateRangeActivityFilter> = new BehaviorSubject(DEFAULT_DATE_RANGE);

	public entitiesToSync$: Observable<IEntitySettingToSync> = this._entitiesToSync$.asObservable();

	public dateRangeActivity$: Observable<IDateRangeActivityFilter> = this._dateRangeActivity$.asObservable();

	constructor(private readonly _http: HttpClient) {}

	getIntegration(integrationId): Observable<IIntegrationEntitySetting[]> {
		const data = JSON.stringify({
			relations: ['integration']
		});
		return this._http
			.get<any>(`${API_PREFIX}/integration-entity-setting/integration/${integrationId}`, {
				params: { data }
			})
			.pipe(tap(({ items }) => this._setSettingsValue(items)));
	}

	resetSettings() {
		const settings = this._entitiesToSync$.getValue();
		this._entitiesToSync$.next({
			...settings,
			currentValue: clone(settings.previousValue)
		});
	}

	private _setSettingsValue(items) {
		this._entitiesToSync$.next({
			previousValue: clone(items),
			currentValue: items
		});
	}

	updateSettings(integrationId): Observable<IIntegrationEntitySetting[]> {
		const { currentValue } = this._entitiesToSync$.getValue();
		return this._http
			.put<
				IIntegrationEntitySetting[]
			>(`${API_PREFIX}/integration-entity-setting/integration/${integrationId}`, currentValue)
			.pipe(tap((entitySettings) => this._setSettingsValue(entitySettings)));
	}

	/**
	 * Authorize a client for Hubstaff integration.
	 *
	 * @param client_id The client ID for the Hubstaff integration.
	 */
	authorizeClient(client_id: string): void {
		const { HUBSTAFF_REDIRECT_URL, API_BASE_URL } = environment;
		const HUBSTAFF_AUTHORIZATION_URL = `https://account.hubstaff.com`;

		// Set default redirect URI if HUBSTAFF_REDIRECT_URL is not defined
		const redirect_uri = HUBSTAFF_REDIRECT_URL || `${API_BASE_URL}${API_PREFIX}/integration/hubstaff/callback`;

		// Define your query parameters
		const queryParams = toParams({
			response_type: 'code',
			redirect_uri: `${redirect_uri}`,
			realm: 'hubstaff',
			client_id: `${client_id}`,
			scope: 'hubstaff:read',
			state: `${client_id}`,
			nonce: `${uuid()}`
		});

		// Construct the external URL with the query parameters
		const externalUrl = `${HUBSTAFF_AUTHORIZATION_URL}/authorizations/new?${queryParams.toString()}`;

		// Navigate to the external URL with query parameters
		window.location.replace(externalUrl);
	}

	/**
	 * Add a new integration for Hubstaff.
	 *
	 * @param param0 - The integration parameters including code, client_secret, client_id, and organizationId.
	 * @returns An Observable of the created integration tenant.
	 */
	addIntegration({ code, client_secret, client_id, organizationId }): Observable<IIntegrationTenant> {
		const { HUBSTAFF_REDIRECT_URL, API_BASE_URL } = environment;

		// Set default redirect URI if HUBSTAFF_REDIRECT_URL is not defined
		const redirect_uri = HUBSTAFF_REDIRECT_URL || `${API_BASE_URL}${API_PREFIX}/integration/hubstaff/callback`;

		return this._http.post<IIntegrationTenant>(`${API_PREFIX}/integration/hubstaff/integration`, {
			client_id,
			code,
			redirect_uri,
			client_secret,
			organizationId
		});
	}

	/**
	 * The Hubstaff organizations of a connection. The server calls Hubstaff with the connection's stored token: the
	 * page never holds or sends one.
	 *
	 * @param integrationId The connection.
	 * @param options How an expired authorization is told.
	 */
	getOrganizations(integrationId: string, options?: IHubstaffReadOptions): Observable<IHubstaffOrganization[]> {
		return this._http.get<IHubstaffOrganization[]>(`${API_PREFIX}/integration/hubstaff/organizations`, {
			params: toParams({ integrationId }),
			...this._readContext(options)
		});
	}

	/**
	 * The projects of a Hubstaff organization, read with the connection's stored token on the server.
	 *
	 * @param hubstaffOrganizationId The Hubstaff organization.
	 * @param integrationId The connection.
	 * @param options How an expired authorization is told.
	 */
	getProjects(
		hubstaffOrganizationId: string,
		integrationId: string,
		options?: IHubstaffReadOptions
	): Observable<IHubstaffProject[]> {
		return this._http.get<IHubstaffProject[]>(
			`${API_PREFIX}/integration/hubstaff/projects/${hubstaffOrganizationId}`,
			{
				params: toParams({ integrationId }),
				...this._readContext(options)
			}
		);
	}

	/** Marks a request whose page tells an expired authorization itself; any other request is left as it is. */
	private _readContext(options?: IHubstaffReadOptions): { context?: HttpContext } {
		return options?.staysOnExpiredAuthorization
			? { context: new HttpContext().set(HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION, true) }
			: {};
	}

	/**
	 * A connection's sync options, whether Hubstaff still accepts its authorization, and how far its last run read.
	 * Like the routes of the runs, it answers `404` where Hubstaff sync runs are off.
	 *
	 * @param integrationId The connection.
	 */
	getSyncState(integrationId: ID): Observable<IHubstaffSyncState> {
		return this._http.get<IHubstaffSyncState>(this._connectionUrl(integrationId, 'sync-state'));
	}

	/**
	 * Changes a connection's sync options; what is left out keeps its value.
	 *
	 * @param integrationId The connection.
	 * @param options The options to change.
	 */
	updateSyncOptions(integrationId: ID, options: IHubstaffSyncOptionsInput): Observable<IHubstaffSyncState> {
		return this._http.put<IHubstaffSyncState>(this._connectionUrl(integrationId, 'sync-state'), options);
	}

	/** A key to start a run with: the start sent again with it, because its answer was lost, starts no second run. */
	newRunKey(): string {
		return uuid();
	}

	/**
	 * Starts a run of a connection's sync, which goes on after the answer.
	 *
	 * @param integrationId The connection.
	 * @param input What the run imports.
	 * @param idempotencyKey See `newRunKey`. The server keeps its answer, a refusal too, for the key.
	 */
	startRun(integrationId: ID, input: IHubstaffRunStartInput, idempotencyKey: string): Observable<IHubstaffRun> {
		return this._http.post<IHubstaffRun>(this._connectionUrl(integrationId, 'runs'), input, {
			headers: { 'Idempotency-Key': idempotencyKey }
		});
	}

	/**
	 * A page of a connection's runs, newest first.
	 *
	 * @param integrationId The connection.
	 * @param cursor The `nextCursor` of the page before; none for the first page.
	 */
	getRuns(integrationId: ID, cursor?: string): Observable<IHubstaffRunPage> {
		return this._http.get<IHubstaffRunPage>(this._connectionUrl(integrationId, 'runs'), {
			params: cursor ? { cursor } : {}
		});
	}

	/** A run: where it is, what it imported, what it left and why. */
	getRun(integrationId: ID, runId: ID): Observable<IHubstaffRun> {
		return this._http.get<IHubstaffRun>(this._connectionUrl(integrationId, `runs/${runId}`));
	}

	/** Asks a live run to stop; what it imported is kept. */
	cancelRun(integrationId: ID, runId: ID): Observable<IHubstaffRun> {
		return this._http.post<IHubstaffRun>(this._connectionUrl(integrationId, `runs/${runId}/cancel`), {});
	}

	private _connectionUrl(integrationId: ID, path: string): string {
		return `${API_PREFIX}/integration/hubstaff/${integrationId}/${path}`;
	}

	/**
	 *
	 * @param projects
	 * @param integrationId
	 * @param organizationId
	 * @returns
	 */
	syncProjects(projects: any, integrationId: string, organizationId: string) {
		return this._http.post(`${API_PREFIX}/integration/hubstaff/sync-projects`, {
			projects: this._mapProjectPayload(projects),
			organizationId,
			integrationId
		});
	}

	setActivityDateRange({ start, end }) {
		this._dateRangeActivity$.next({
			start: start || DEFAULT_DATE_RANGE.start,
			end: this._setEndDate(start)
		});
	}

	private _setEndDate(start) {
		const end = moment(start).add(7, 'days').toDate();
		return end > TODAY ? TODAY : end;
	}

	autoSync({ integrationId, hubstaffOrganizations, organizationId }) {
		const dateRange = this._dateRangeActivity$.getValue();

		// organizations are already fetched ---> skip fetch for this just integrate in DB
		const organizationEntityToSync = this._entitiesToSync$
			.getValue()
			.currentValue.filter((setting) => setting.sync)
			.find((setting) => setting.entity === IntegrationEntity.ORGANIZATION);

		// if organization is set to true, map all entities to this organizations, else use hubstaff organizations id and map all entities to current selected gauzy organization
		if (organizationEntityToSync && organizationEntityToSync.sync) {
			const organizationsMap$ = this._http.post<IIntegrationMap[]>(
				`${API_PREFIX}/integration/hubstaff/sync-organizations`,
				{
					organizations: this._mapOrganizationPayload(hubstaffOrganizations),
					organizationId,
					integrationId
				}
			);
			return organizationsMap$.pipe(
				debounceTime(1000),
				switchMap((organizations) => this._forkEntities(organizations, integrationId, dateRange))
			);
		}

		return this._forkEntities(hubstaffOrganizations, integrationId, dateRange, organizationId);
	}

	private _forkEntities(organizations, integrationId, dateRange, organizationId?) {
		return forkJoin(
			organizations.map((organization) =>
				this._http.post(`${API_PREFIX}/integration/hubstaff/auto-sync/${integrationId}`, {
					dateRange,
					gauzyId: organizationId ? organizationId : organization.gauzyId,
					sourceId: organization.sourceId ? organization.sourceId : organization.id
				})
			)
		).pipe(debounceTime(2000));
	}

	/**
	 *
	 * @param data
	 * @returns
	 */
	private _mapProjectPayload(data: any[]) {
		return data.map(({ id }) => ({
			sourceId: id
		}));
	}

	/**
	 *
	 * @param data
	 * @returns
	 */
	private _mapOrganizationPayload(data: any[]) {
		return data.map(({ id }) => ({
			sourceId: id
		}));
	}
}
