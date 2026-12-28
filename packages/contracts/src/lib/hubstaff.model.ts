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

/** How a Hubstaff sync run ended. */
export enum HubstaffRunOutcome {
	/** Every step it was asked for ran. */
	SUCCEEDED = 'SUCCEEDED',
	/** Hubstaff's request limit was not freed within the run's wait budget: what it read before is kept. */
	RATE_LIMITED = 'RATE_LIMITED',
	/** Hubstaff refused to renew the connection's access: it must be authorized again. */
	AUTHORIZATION_EXPIRED = 'AUTHORIZATION_EXPIRED',
	/** A person cancelled it: what it imported before is kept. */
	CANCELLED = 'CANCELLED',
	/** A step failed after its retries. */
	FAILED = 'FAILED'
}

/** The longest range one run imports, in days: about three months. */
export const HUBSTAFF_RUN_MAX_DAYS = 92;

/** What a run is asked to import. */
export interface IHubstaffRunStartInput {
	/** The Hubstaff organization whose records are imported. */
	hubstaffOrganizationId: string;
	/**
	 * The first day of the time imported, `YYYY-MM-DD` or an ISO date. Needed, with `end`, by a connection that
	 * imports "everything in the range", and by the first run of one that imports "changes since the last run";
	 * otherwise the run reads from the end of the last run less the margin, up to today.
	 */
	start?: string;
	/** The last day of the time imported, `YYYY-MM-DD` or an ISO date; given with `start`. */
	end?: string;
	/** Read the tasks of every project, not only those of new projects and of projects worked on in the run's days. */
	full?: boolean;
}

/** A record a run did not import, and why. */
export interface IHubstaffRunIssue {
	/** The kind of record (`TimeLog`, ...). */
	entity: string;
	/** Its id in Hubstaff, when it has one. */
	sourceId?: string;
	/** Why it was left (`locked`, `edited`, `not-imported-here`, ...). */
	reason: string;
	/** The stored records it concerns. */
	recordIds?: ID[];
}

/** A Hubstaff sync run, as the runs routes answer it. It never holds a credential or a Hubstaff answer. */
export interface IHubstaffRun {
	/** The run's operation. */
	id: ID;
	integrationId: ID;
	/** The operation's status (`PENDING`, `RUNNING`, `COMPLETED`, `FAILED`, `CANCELED`, ...). */
	status: string;
	/** How it ended; none while it runs. */
	outcome?: HubstaffRunOutcome;
	/** The step it is in, or stopped at. */
	step?: string;
	hubstaffOrganizationId?: string;
	start?: string;
	end?: string;
	/** Whether the run reads the tasks of every project (see `IHubstaffRunStartInput.full`). */
	full?: boolean;
	/** Records imported, per kind. */
	counts: Record<string, number>;
	/** The first records it left, and why. */
	issues: IHubstaffRunIssue[];
	/** How many more it left than `issues` lists. */
	issuesNotListed: number;
	createdAt?: Date;
	finishedAt?: Date | null;
}

/** A page of a connection's runs, newest first. */
export interface IHubstaffRunPage {
	items: IHubstaffRun[];
	/** Passed back as `cursor`, it reads the next page; none on the last page. */
	nextCursor?: string;
}
