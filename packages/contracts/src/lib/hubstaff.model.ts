import { IBasePerTenantAndOrganizationEntityModel, ID } from "./base-entity.model";
import { TimeLogType } from "./timesheet.model";

export interface IHubstaffAccessTokens {
	access_token: string;
	refresh_token: string;
	token_type: string;
	expires_in: number;
}

export interface ICreateHubstaffIntegrationInput extends IBasePerTenantAndOrganizationEntityModel {
	client_id: string;
	code: string;
	grant_type: string;
	redirect_uri: string;
	client_secret: string;
}

export interface IHubstaffOrganization {
	id: number;
	name: string;
	status: string;
}

export interface IHubstaffOrganizationsResponse {
	organizations: IHubstaffOrganization[]
}

export interface IHubstaffProject {
	id: number;
	name: string;
	status: string;
	created_at: Date;
	updated_at: Date;
	client_id: number;
	billable: boolean;
	metadata: any
}

export interface IHubstaffProjectsResponse {
	projects: IHubstaffProject[],
	clients: Array<any>
}

export interface IHubstaffProjectResponse {
	project: IHubstaffProject
}

export interface IHubstaffTimeSlotActivity {
	id: number;
	date: string;
	time_slot: Date;
	starts_at: Date;
	user_id: number;
	project_id: number;
	task_id?: number;
	keyboard: number;
	mouse: number;
	overall: number;
	tracked: number;
	input_tracked: number;
	tracks_input: boolean;
	billable: boolean;
	paid: boolean;
	client_invoiced: boolean;
	team_invoiced: boolean;
	immutable: boolean;
	time_type: string;
	client: string;
	employeeId?: string;
}

export interface IHubstaffLogFromTimeSlots {
	id: string,
	date: Date,
	user_id: number,
	project_id: number,
	task_id: number,
	logType: TimeLogType
}

/**
 * The codes a Hubstaff route answers a refused request with, beside its HTTP status, so a client can tell an
 * authorization to renew from a limit to wait out or a run already going.
 */
export enum HubstaffErrorCode {
	/** Hubstaff refused to renew the connection's access: it must be authorized again (`401`). */
	AUTHORIZATION_EXPIRED = 'HUBSTAFF_AUTHORIZATION_EXPIRED',
	/** Hubstaff's request limit was not freed within the time the request may wait (`429`). */
	RATE_LIMITED = 'HUBSTAFF_RATE_LIMITED',
	/** A sync of the connection is already running (`409`). */
	SYNC_IN_PROGRESS = 'HUBSTAFF_SYNC_IN_PROGRESS'
}

/** What a Hubstaff sync reads. */
export enum HubstaffSyncMode {
	/** The date range the person gives, every time. */
	RANGE = 'RANGE',
	/** What changed since the last run that succeeded, with a full run now and then. */
	CHANGES = 'CHANGES'
}

/** Whether Hubstaff still accepts a connection's authorization. */
export enum HubstaffAuthorizationState {
	OK = 'OK',
	/** Hubstaff refused to renew it: a person must authorize the connection again. */
	EXPIRED = 'EXPIRED'
}

/** The options of a connection's sync, with their defaults and limits. */
export const HUBSTAFF_SYNC_OPTION_LIMITS = {
	/** How far before the last run a "changes" run reads again, in hours. */
	updateMarginHours: { default: 48, min: 1, max: 168 },
	/** How often a "changes" run reads everything again, in days. */
	fullRunEveryDays: { default: 7, min: 1, max: 30 }
} as const;

/** The sync state of one Hubstaff connection. It never holds a credential. */
export interface IHubstaffSyncState {
	integrationId: ID;
	syncMode: HubstaffSyncMode;
	updateMarginHours: number;
	fullRunEveryDays: number;
	/** Hubstaff clients are linked to existing contacts of the same name instead of creating new ones. */
	linkClientsByName: boolean;
	/** When a person confirmed the first linking preview; linking waits for it. */
	linkClientsConfirmedAt?: Date | null;
	/** The end of the time window of the last run that succeeded. */
	timeWatermark?: Date | null;
	lastFullRunAt?: Date | null;
	/** The Hubstaff organization the watermark and the last full run belong to. */
	hubstaffOrganizationId?: string | null;
	/** The operation of the latest run. */
	lastRunId?: ID | null;
	authorizationState: HubstaffAuthorizationState;
	/** When the stored access token expires, as Hubstaff said. */
	tokenExpiresAt?: Date | null;
}

/** The options a person may change; what is left out keeps its value. */
export interface IHubstaffSyncOptionsInput {
	syncMode?: HubstaffSyncMode;
	updateMarginHours?: number;
	fullRunEveryDays?: number;
	linkClientsByName?: boolean;
}
