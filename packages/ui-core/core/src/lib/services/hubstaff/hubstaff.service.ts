import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, BehaviorSubject, forkJoin, debounceTime } from 'rxjs';
import { v4 as uuid } from 'uuid';
import { switchMap, tap } from 'rxjs/operators';
import { clone } from 'underscore';
import moment from 'moment';
import {
	IIntegrationTenant,
	IHubstaffOrganization,
	IHubstaffProject,
	IIntegrationEntitySetting,
	IIntegrationMap,
	IntegrationEntity,
	IDateRangeActivityFilter,
	IEntitySettingToSync
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { environment } from '@gauzy/ui-config';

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
	 */
	getOrganizations(integrationId: string): Observable<IHubstaffOrganization[]> {
		return this._http.get<IHubstaffOrganization[]>(`${API_PREFIX}/integration/hubstaff/organizations`, {
			params: toParams({ integrationId })
		});
	}

	/**
	 * The projects of a Hubstaff organization, read with the connection's stored token on the server.
	 *
	 * @param hubstaffOrganizationId The Hubstaff organization.
	 * @param integrationId The connection.
	 */
	getProjects(hubstaffOrganizationId: string, integrationId: string): Observable<IHubstaffProject[]> {
		return this._http.get<IHubstaffProject[]>(
			`${API_PREFIX}/integration/hubstaff/projects/${hubstaffOrganizationId}`,
			{
				params: toParams({ integrationId })
			}
		);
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
