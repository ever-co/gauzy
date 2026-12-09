import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { FileStorageProviderEnum } from './file-provider';
import { SyncDirection } from './integration-sync.model';
import { IWebhookAttemptResult, WebhookDeliveryStatus } from './webhook.model';

/**
 * The integration hub: the event and API catalogues, screens and depth on the core webhook engine, inbound endpoints,
 * one call log, outside sign-in applications and the accounts connected through them, the connector catalogue,
 * storage targets, tenant API limits and health scores.
 *
 * Everything here is additive: the core webhook, integration and file storage records keep their shapes, and a tenant
 * whose `FEATURE_INTEGRATION_HUB` is off sees nothing of the hub. Calendar dates travel as `YYYY-MM-DD` strings and
 * hours as `YYYY-MM-DDTHH` strings.
 */

// ------------------------------------------------------------------ enums

/** How an inbound endpoint checks a call. */
export enum InboundSignatureScheme {
	/** An HMAC-SHA256 signature of the raw body with the endpoint's secret, besides the address token. */
	HMAC_SHA256 = 'HMAC_SHA256',
	/** The secret address token alone. */
	TOKEN_ONLY = 'TOKEN_ONLY'
}

/** What the checks said of an inbound call, before anything processed it. */
export enum InboundDeliveryVerdict {
	ACCEPTED = 'ACCEPTED',
	BAD_SIGNATURE = 'BAD_SIGNATURE',
	TOO_LARGE = 'TOO_LARGE',
	SOURCE_REFUSED = 'SOURCE_REFUSED',
	/** Its delivery key was received before. */
	DUPLICATE = 'DUPLICATE'
}

/** Where an inbound delivery stands. */
export enum InboundDeliveryStatus {
	QUEUED = 'QUEUED',
	PROCESSED = 'PROCESSED',
	FAILED = 'FAILED',
	/** Refused by a check: never processed. */
	REFUSED = 'REFUSED'
}

/** Whether a logged call went out of the platform or came in. */
export enum IntegrationCallDirection {
	IN = 'IN',
	OUT = 'OUT'
}

/** What a call the hub logs itself was for. */
export enum IntegrationCallKind {
	CONNECTOR_CALL = 'CONNECTOR_CALL',
	/** A sign-in exchange: code for tokens, refresh or revocation. */
	OAUTH = 'OAUTH',
	STORAGE = 'STORAGE'
}

/** Who connects to an outside sign-in application. */
export enum OAuthAppAudience {
	USER = 'USER',
	ORGANIZATION = 'ORGANIZATION',
	BOTH = 'BOTH'
}

/** Whose a connected account is. */
export enum ConnectedAccountOwnerType {
	USER = 'USER',
	ORGANIZATION = 'ORGANIZATION'
}

/** Where a connected account stands. Only an active account hands out a token. */
export enum ConnectedAccountStatus {
	ACTIVE = 'ACTIVE',
	/** Its refresh was refused: its owner is asked to connect again. */
	EXPIRED = 'EXPIRED',
	REVOKED = 'REVOKED',
	ERROR = 'ERROR'
}

/** How a connector signs in to its outside service. */
export enum ConnectorSignInKind {
	OAUTH2 = 'OAUTH2',
	API_KEY = 'API_KEY',
	BASIC = 'BASIC',
	NONE = 'NONE'
}

/**
 * The purposes a storage target serves out of the box. A plugin may write for a purpose of its own, such as
 * `commerce.feed`, which then falls back to the files target.
 */
export enum StorageTargetPurpose {
	FILES = 'FILES',
	EXPORTS = 'EXPORTS',
	BACKUPS = 'BACKUPS',
	SCHEDULED_REPORTS = 'SCHEDULED_REPORTS',
	AUDIT_STREAM = 'AUDIT_STREAM'
}

/** Where one write to a storage target stands. */
export enum StorageWriteStatus {
	PENDING = 'PENDING',
	WRITTEN = 'WRITTEN',
	FAILED = 'FAILED',
	/** Removed by the target's retention. */
	REMOVED = 'REMOVED'
}

/** The kinds of API client a tenant limit counts. */
export enum ApiClientKind {
	USER_SESSION = 'USER_SESSION',
	TENANT_KEY = 'TENANT_KEY',
	PERSONAL_TOKEN = 'PERSONAL_TOKEN',
	APPLICATION = 'APPLICATION',
	AGENT = 'AGENT'
}

/** What a health score is about. */
export enum HealthSubjectType {
	/** A connection of an integration (`integration_tenant`). */
	CONNECTION = 'CONNECTION',
	/** A webhook subscription. */
	SUBSCRIPTION = 'SUBSCRIPTION',
	/** An inbound endpoint. */
	ENDPOINT = 'ENDPOINT',
	/** A connected account. */
	ACCOUNT = 'ACCOUNT'
}

/** Why a health score is lower than it could be. */
export enum IntegrationHealthCause {
	LOW_SUCCESS_RATE = 'LOW_SUCCESS_RATE',
	SLOW_ANSWERS = 'SLOW_ANSWERS',
	FAILURES = 'FAILURES',
	SIGN_IN_EXPIRING = 'SIGN_IN_EXPIRING',
	SIGN_IN_EXPIRED = 'SIGN_IN_EXPIRED'
}

/** Which part of a pasted delivery does not match what the subscription would have signed. */
export enum WebhookSignatureMismatch {
	/** The signature header cannot be read. */
	MALFORMED = 'MALFORMED',
	/** Signed with another secret. */
	SECRET = 'SECRET',
	/** The time stamp is outside the accepted window. */
	TIME_WINDOW = 'TIME_WINDOW',
	/** The body differs from the one that was signed. */
	BODY = 'BODY'
}

// ------------------------------------------------------------------ constants

export const INTEGRATION_HUB_LIMITS = {
	/** The largest inbound body, checked before it is parsed. */
	inboundMaxBodyBytes: 1048576,
	/** The largest request or answer header set and body the call log keeps of one call, each. */
	callLogPartMaxBytes: 16384,
	/** How much of an endpoint's answer a delivery list shows. */
	deliveryAnswerExcerptBytes: 4096,
	/** How long an old address token or secret stays valid after a rotation. */
	rotationOverlapHours: 24,
	/** How long a single-use sign-in state is valid. */
	signInStateMinutes: 10,
	/** How long dead deliveries wait for a replay after their subscription was disabled. */
	deadLetterDays: 7,
	/** The range and the default of the call log and inbound delivery retention. */
	logRetentionDays: { minimum: 7, maximum: 365, default: 30 },
	/** The range and the suggestion of a delivery retention; none is set until an administrator sets one. */
	deliveryRetentionDays: { minimum: 7, maximum: 180, suggested: 30 }
} as const;

/**
 * The settings the hub declares. Core reads `PAUSE_FAILING_SYNCS` for the existing integrations' jobs, so the keys
 * live here rather than in the plugin.
 */
export const INTEGRATION_HUB_SETTING_KEYS = {
	/** Days a webhook delivery is kept; empty keeps every delivery, as today. */
	DELIVERY_RETENTION_DAYS: 'integration-hub.deliveryRetentionDays',
	INBOUND_RETENTION_DAYS: 'integration-hub.inboundRetentionDays',
	CALL_LOG_RETENTION_DAYS: 'integration-hub.callLogRetentionDays',
	DEAD_LETTER_DAYS: 'integration-hub.deadLetterDays',
	/** {@link IApiLimits}; empty applies no tenant limit, so only the deployment's throttling holds. */
	API_LIMITS: 'integration-hub.apiLimits',
	GALLERY_OPENS_CATALOGUE: 'integration-hub.galleryOpensCatalogue',
	PAUSE_FAILING_SYNCS: 'integration-hub.pauseFailingSyncs',
	STOP_ON_OWNER_DEACTIVATION: 'integration-hub.stopOnOwnerDeactivation',
	/** The key of the tenant's geocoding adapter; empty uses the deployment's own address lookup. */
	GEOCODING_ADAPTER: 'integration-hub.geocodingAdapter'
} as const;

export type IntegrationHubSettingKey = (typeof INTEGRATION_HUB_SETTING_KEYS)[keyof typeof INTEGRATION_HUB_SETTING_KEYS];

// ------------------------------------------------------------------ event catalogue

/**
 * An event a plugin publishes, declared through the `eventTypes` contribution of `@gauzy/plugin`. The key is the
 * event name, for example `invoice.paid`.
 */
export interface IIntegrationEventTypeDeclaration {
	key: string;
	description?: string;
	/** JSON Schema of the payload. */
	schema?: Record<string, unknown>;
	sample?: Record<string, unknown>;
	/** The payload version; `1`, today's payload, when omitted. */
	version?: string;
	/** The permission a subscription owner needs to receive the event. */
	permission?: string;
}

/** One payload version of a catalogued event. */
export interface IIntegrationEventTypeVersion {
	version: string;
	schema?: Record<string, unknown>;
	sample?: Record<string, unknown>;
	/** A newer version exists; the version stays while a subscription is pinned to it. */
	superseded: boolean;
}

/** An event as the catalogue lists it. */
export interface IIntegrationEventType {
	name: string;
	description?: string;
	permission?: string;
	versions: IIntegrationEventTypeVersion[];
	/** Whether a GraphQL subscription streams it as well. */
	streamed: boolean;
	/** The plugin that declares it; empty for a core event. */
	declaredBy?: string;
}

/**
 * The payload of a core record-change event (`<record_type>.created`, `.updated`, `.deleted`, appended by the core
 * record-change subscriber): the record's type and id, the ids of the records it points at by their field names, and
 * the names of the fields an update changed, never their values.
 */
export interface IRecordChangeEventData {
	recordType: string;
	recordId: ID;
	changedFields: string[];
	[referenceField: string]: string | string[] | null;
}

// ------------------------------------------------------------------ webhooks

/** Which deliveries a list or a bulk replay takes. */
export interface IWebhookDeliveryFilter {
	subscriptionId?: ID;
	eventName?: string;
	status?: WebhookDeliveryStatus;
	from?: Date | string;
	to?: Date | string;
}

/** A bulk replay: a preview answers the count and sends nothing. */
export interface IWebhookReplayRequest {
	filter: IWebhookDeliveryFilter;
	preview?: boolean;
}

export interface IWebhookReplayResult {
	count: number;
	/** The new deliveries, in the original order; empty for a preview. */
	replayDeliveryIds: ID[];
}

/** A delivery's request exactly as it was sent. */
export interface IWebhookDeliveryInspection {
	deliveryId: ID;
	url: string;
	headers: Record<string, string>;
	body: string;
}

/** A body and a signature header a receiver pasted, checked against a subscription's secret. */
export interface IWebhookSignatureCheck {
	subscriptionId: ID;
	body: string;
	signatureHeader: string;
}

export interface IWebhookSignatureCheckResult {
	valid: boolean;
	mismatch?: WebhookSignatureMismatch;
}

// ------------------------------------------------------------------ inbound endpoints

/** An address outside systems post to, with the handler that processes what they post. */
export interface IInboundEndpoint extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** The hash of the address token; the token itself is shown once, when it is made. */
	tokenHash: string;
	previousTokenHash?: string | null;
	previousValidUntil?: Date | null;
	/** The key of an `inboundHandlers` declaration. */
	handlerKey: string;
	/** What the handler is told to run, such as a flow or a connector. */
	handlerRef?: Record<string, unknown> | null;
	signatureScheme: InboundSignatureScheme;
	/** Encrypted at rest and never returned. */
	secret?: string | null;
	previousSecret?: string | null;
	/** Addresses or ranges calls are accepted from; empty accepts any. */
	allowedSources?: string[];
	maxBodyBytes: number;
	/** The header whose value deduplicates deliveries. */
	deliveryKeyHeader?: string | null;
	isTestMode: boolean;
	lastReceivedAt?: Date | null;
	receivedCount: number;
	ownerUserId?: ID | null;
}

/** One call an inbound endpoint received. */
export interface IInboundDelivery extends IBasePerTenantAndOrganizationEntityModel {
	endpointId: ID;
	deliveryKey: string;
	receivedAt: Date;
	sourceAddress?: string | null;
	/** Secrets redacted. */
	headers?: Record<string, string>;
	body?: string | null;
	sizeBytes: number;
	verdict: InboundDeliveryVerdict;
	status: InboundDeliveryStatus;
	attemptCount: number;
	handlerResult?: Record<string, unknown> | null;
	error?: string | null;
}

/**
 * A handler inbound endpoints can run, declared through the `inboundHandlers` contribution of `@gauzy/plugin`: an
 * automation trigger, a connector or a record intake.
 */
export interface IInboundHandlerDeclaration {
	key: string;
	label: string;
	description?: string;
	/** The permission a person needs to point an endpoint at the handler. */
	permission?: string;
	/** The tenant feature the handler needs; an endpoint of a tenant without it refuses calls. */
	featureKey?: string;
	/** JSON Schema of the endpoint's `handlerRef`. */
	refSchema?: Record<string, unknown>;
}

/** What a handler is given for one accepted delivery. */
export interface IInboundHandlerInput {
	tenantId: ID;
	organizationId: ID;
	endpointId: ID;
	deliveryId: ID;
	handlerRef?: Record<string, unknown> | null;
	headers: Record<string, string>;
	body: string;
	receivedAt: Date;
	isTest: boolean;
}

export interface IInboundHandlerResult {
	processed: boolean;
	message?: string;
	recordType?: string;
	recordId?: ID;
}

/** The code behind an `inboundHandlers` declaration. */
export interface IInboundHandler {
	readonly key: string;
	handle(input: IInboundHandlerInput): Promise<IInboundHandlerResult>;
}

// ------------------------------------------------------------------ call log

/** One request the hub made or received itself. Headers and bodies are redacted and cut. */
export interface ICallLogEntry extends IBasePerTenantAndOrganizationEntityModel {
	direction: IntegrationCallDirection;
	kind: IntegrationCallKind;
	/** The `provider` of the integration the call was for. */
	provider?: string | null;
	integrationTenantId?: ID | null;
	connectedAccountId?: ID | null;
	method: string;
	url: string;
	statusCode?: number | null;
	durationMs: number;
	requestHeaders?: string | null;
	requestBody?: string | null;
	responseHeaders?: string | null;
	responseBody?: string | null;
	error?: string | null;
	recordType?: string | null;
	recordId?: ID | null;
	correlationId?: ID | null;
}

/** Who reads the call log: a tenant, and an organization of it when the reader names one. */
export interface IIntegrationLogScope {
	tenantId: ID;
	organizationId?: ID;
}

/** Which entries a call log list takes. */
export interface IIntegrationLogQuery {
	direction?: IntegrationCallDirection;
	provider?: string;
	/** `2xx`, `4xx`, `5xx`, or an exact code. */
	status?: string;
	recordType?: string;
	recordId?: ID;
	from?: Date | string;
	to?: Date | string;
	cursor?: string;
	limit?: number;
}

/** One entry of the merged call log, whatever source holds it. */
export interface IIntegrationLogEntry {
	/** The key of the source that holds it. */
	source: string;
	id: string;
	direction: IntegrationCallDirection;
	occurredAt: Date | string;
	provider?: string;
	method?: string;
	url?: string;
	statusCode?: number;
	durationMs?: number;
	error?: string;
	recordType?: string;
	recordId?: ID;
	integrationTenantId?: ID;
}

/** One entry with what it sent and received, redacted. */
export interface IIntegrationLogEntryDetail extends IIntegrationLogEntry {
	requestHeaders?: Record<string, string>;
	requestBody?: string;
	responseHeaders?: Record<string, string>;
	responseBody?: string;
}

export interface IIntegrationLogPage {
	items: IIntegrationLogEntry[];
	nextCursor?: string;
}

/**
 * The injection token of the call log's sources (multi): core webhook deliveries, hub inbound deliveries, the
 * receivers of the existing integrations, payment callbacks, the Inbox's inbound deliveries and the hub's own calls.
 * Each answers from its own records.
 */
export const INTEGRATION_LOG_SOURCES = 'INTEGRATION_LOG_SOURCES';

export interface IIntegrationLogSource {
	readonly key: string;
	list(scope: IIntegrationLogScope, query: IIntegrationLogQuery): Promise<IIntegrationLogPage>;
	/** @returns The entry, or null when it is not in the scope. */
	find(scope: IIntegrationLogScope, id: string): Promise<IIntegrationLogEntryDetail | null>;
}

// ------------------------------------------------------------------ outbound webhooks of other plugins

/** A subscription an integration keeps in its own records, listed read-only beside the platform's. */
export interface IHubWebhookSourceSubscription {
	source: string;
	id: string;
	name: string;
	url: string;
	events: string[];
	isActive: boolean;
}

/** A delivery of such a subscription. */
export interface IHubWebhookSourceDelivery {
	source: string;
	id: string;
	subscriptionId: string;
	eventName: string;
	status: WebhookDeliveryStatus;
	attemptCount: number;
	responseStatus?: number;
	occurredAt: Date | string;
}

/**
 * The injection token of the outbound webhooks integrations keep themselves (multi, read-only): each answers from its
 * own tables, which keep their payloads, headers, retries and failure handling.
 */
export const HUB_WEBHOOK_SOURCES = 'HUB_WEBHOOK_SOURCES';

export interface IHubWebhookSource {
	readonly key: string;
	subscriptions(scope: IIntegrationLogScope): Promise<IHubWebhookSourceSubscription[]>;
	deliveries(scope: IIntegrationLogScope, subscriptionId: string): Promise<IHubWebhookSourceDelivery[]>;
}

// ------------------------------------------------------------------ sign-in applications and connected accounts

/** An outside sign-in application users or organizations connect through. */
export interface IOAuthApp extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	name: string;
	authorizeUrl: string;
	tokenUrl: string;
	revokeUrl?: string | null;
	discoveryUrl?: string | null;
	scopes: string[];
	extraParams?: Record<string, string> | null;
	clientId: string;
	/** The connection whose settings hold the client secret, which is never returned. */
	integrationTenantId?: ID | null;
	usesPkce: boolean;
	audience: OAuthAppAudience;
	/** The plugin that declared the application; empty for one an administrator registered. */
	declaredBy?: string | null;
}

/** One grant of a user or an organization at an outside service. Its tokens are encrypted and never returned. */
export interface IConnectedAccount extends IBasePerTenantAndOrganizationEntityModel {
	connectedAppId: ID;
	ownerType: ConnectedAccountOwnerType;
	ownerUserId?: ID | null;
	externalAccountId: string;
	externalLabel?: string | null;
	scopesGranted: string[];
	accessToken?: string;
	refreshToken?: string | null;
	expiresAt?: Date | null;
	status: ConnectedAccountStatus;
	/** The features its owner lets use it, by feature key. */
	consents: string[];
	lastRefreshedAt?: Date | null;
	lastUsedAt?: Date | null;
	lastError?: string | null;
	healthScore?: number | null;
}

/** A connected account as a consumer sees it: without its tokens. */
export type IConnectedAccountSummary = Omit<IConnectedAccount, 'accessToken' | 'refreshToken'>;

/** Whose accounts a consumer asks for. */
export interface IConnectedAccountOwner {
	tenantId: ID;
	organizationId: ID;
	ownerType: ConnectedAccountOwnerType;
	/** For an account of a user. */
	userId?: ID;
}

/** A token handed to a consumer for one call, server side only. */
export interface IConnectedAccountAccessToken {
	accessToken: string;
	expiresAt?: Date | null;
}

/**
 * The injection token of {@link IConnectedAccounts}, offered by the integration hub: features call an outside
 * service on a user's or an organization's behalf through it.
 */
export const CONNECTED_ACCOUNTS = 'CONNECTED_ACCOUNTS';

export interface IConnectedAccounts {
	/** The owner's active and expired accounts of an application. */
	list(owner: IConnectedAccountOwner, appKey: string): Promise<IConnectedAccountSummary[]>;
	/**
	 * The address the owner is sent to, to grant the application the access the consents need.
	 *
	 * @param consents The feature keys the account is granted for.
	 * @param returnPath The path of the platform's front end the owner comes back to.
	 */
	authorizeUrl(appKey: string, consents: string[], returnPath: string): Promise<string>;
	/**
	 * A valid token, refreshed when it is about to expire. Refused unless the account is active and its owner
	 * consented to the consumer.
	 *
	 * @param consumerKey The feature key of the caller.
	 */
	accessToken(accountId: ID, consumerKey: string): Promise<IConnectedAccountAccessToken>;
}

// ------------------------------------------------------------------ connectors

/** One entity a connector syncs, and which way. */
export interface IConnectorEntity {
	entity: string;
	direction: SyncDirection;
}

/** A field a connector maps by default. */
export interface IConnectorFieldMapping {
	entity: string;
	platformField: string;
	externalField: string;
	direction?: SyncDirection;
}

export interface IConnectorSignIn {
	kind: ConnectorSignInKind;
	/** The sign-in application of an `OAUTH2` connector. */
	appKey?: string;
	scopes?: string[];
}

/** What a connector tells of the outside service's limits. */
export interface IConnectorRateHints {
	requestsPerMinute?: number;
	/** The answer header that says how long to wait after a "too many requests" answer. */
	retryAfterHeader?: string;
}

/**
 * What a connector declares about itself, through the `connectors` contribution of `@gauzy/plugin`. The key is the
 * `provider` of its `integration` row; the connector kit validates the manifest against its schema at load.
 */
export interface IConnectorManifest {
	key: string;
	name: string;
	version: string;
	/** The tenant feature the connector needs: tenants without it do not see it listed. */
	featureKey?: string;
	/** The names of the integration types it is listed under. */
	categories?: string[];
	signIn?: IConnectorSignIn;
	entities?: IConnectorEntity[];
	/** JSON Schema of its settings, from which its settings form is drawn. */
	settingsSchema?: Record<string, unknown>;
	events?: { in?: string[]; out?: string[] };
	fieldMappings?: IConnectorFieldMapping[];
	rateHints?: IConnectorRateHints;
	docUrl?: string;
}

/** What an integration can do, as its catalogue row states it. */
export interface IIntegrationCapabilities {
	entities?: IConnectorEntity[];
	signIn?: ConnectorSignInKind;
	events?: { in?: string[]; out?: string[] };
}

// ------------------------------------------------------------------ outbound calls

/** One call to an outside service through the logged client. */
export interface IIntegrationHttpRequest {
	tenantId: ID;
	organizationId?: ID;
	method: string;
	url: string;
	headers?: Record<string, string>;
	body?: string | Record<string, unknown>;
	timeoutMs?: number;
	/** The `provider` of the integration the call is for. */
	provider?: string;
	integrationTenantId?: ID;
	connectedAccountId?: ID;
	recordType?: string;
	recordId?: ID;
	correlationId?: ID;
}

export interface IIntegrationHttpResponse {
	statusCode: number;
	headers: Record<string, string>;
	body: string;
	durationMs: number;
	/** The call log entry of the call. */
	callLogId?: ID;
}

/**
 * The injection token of {@link IIntegrationHttpClient}: the endpoint policy, timeouts, waits on "too many requests"
 * answers, redaction and the call log, in one place.
 */
export const INTEGRATION_HTTP = 'INTEGRATION_HTTP';

export interface IIntegrationHttpClient {
	request(request: IIntegrationHttpRequest): Promise<IIntegrationHttpResponse>;
}

/** One signed call of an automation's webhook step. */
export interface IHubOutboundCall {
	tenantId: ID;
	organizationId: ID;
	url: string;
	headers?: Record<string, string>;
	body: JsonData;
	/** Signs the body as webhook deliveries are signed; unsigned without one. */
	secret?: string;
	timeoutMs?: number;
	correlationId?: ID;
}

/** The injection token of {@link IAutomationWebhooks}: signed calls under the endpoint policy, logged. */
export const AUTOMATION_WEBHOOKS = 'AUTOMATION_WEBHOOKS';

export interface IAutomationWebhooks {
	call(call: IHubOutboundCall): Promise<IWebhookAttemptResult>;
}

// ------------------------------------------------------------------ storage targets

/** A place files, exports, backups, scheduled reports or audit events are written to. */
export interface IStorageTarget extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	providerKind: FileStorageProviderEnum;
	purposes: string[];
	/** The purposes it is the default target of. */
	defaultFor: string[];
	/** Its settings, without credentials. */
	config?: Record<string, unknown> | null;
	/** The connection whose settings hold its credentials, which are never returned. */
	integrationTenantId?: ID | null;
	pathPrefix?: string | null;
	retentionDays?: number | null;
	verifiedAt?: Date | null;
	lastWriteAt?: Date | null;
	lastError?: string | null;
}

/** One write to a storage target. */
export interface IStorageWrite extends IBasePerTenantAndOrganizationEntityModel {
	targetId: ID;
	purpose: string;
	objectKey: string;
	sizeBytes: number;
	sha256?: string | null;
	status: StorageWriteStatus;
	error?: string | null;
	expiresAt?: Date | null;
}

/** Where a write for a purpose goes; the tenant's file storage when no target is set for it. */
export interface IStorageTargetResolution {
	/** None for the tenant's file storage setting. */
	targetId?: ID;
	providerKind: FileStorageProviderEnum;
	purpose: string;
}

export interface IStorageWriteMeta {
	tenantId: ID;
	organizationId?: ID;
	fileName: string;
	contentType?: string;
}

export interface IStorageWriteResult {
	writeId?: ID;
	targetId?: ID;
	objectKey: string;
	sizeBytes: number;
}

/** The injection token of {@link IStorageTargets}, offered by the integration hub. */
export const STORAGE_TARGETS = 'STORAGE_TARGETS';

export interface IStorageTargets {
	resolve(
		purpose: string,
		scope: Pick<IStorageWriteMeta, 'tenantId' | 'organizationId'>
	): Promise<IStorageTargetResolution>;
	write(
		purpose: string,
		content: Uint8Array | AsyncIterable<Uint8Array>,
		meta: IStorageWriteMeta
	): Promise<IStorageWriteResult>;
}

// ------------------------------------------------------------------ API limits and usage

/** A ceiling per minute and per day; an empty member sets none. */
export interface IApiRateLimit {
	perMinute?: number;
	perDay?: number;
}

/**
 * A tenant's API limits, within the deployment's maximum. The ceiling for all clients together is one shared counter
 * checked first; a kind's limit applies to each client of the kind alone.
 */
export interface IApiLimits {
	allClients?: IApiRateLimit;
	perKind?: Partial<Record<ApiClientKind, IApiRateLimit>>;
}

/** The requests of one client to one route group in one hour, by status class. */
export interface IApiUsage extends IBasePerTenantAndOrganizationEntityModel {
	/** `YYYY-MM-DDTHH`. */
	hour: string;
	clientKind: ApiClientKind;
	clientId?: ID | null;
	routeGroup: string;
	/** `2xx`, `3xx`, `4xx` or `5xx`. */
	statusClass: string;
	requests: number;
	limitHits: number;
}

// ------------------------------------------------------------------ health

/** A day's figures of one subject. */
export interface IHealthFigures {
	/** From 0 to 1. */
	successRate: number;
	p95Ms?: number;
	failures: number;
}

/** A daily health score with its causes. */
export interface IHealthSnapshot extends IBasePerTenantAndOrganizationEntityModel, IHealthFigures {
	subjectType: HealthSubjectType;
	subjectId: ID;
	/** `YYYY-MM-DD`. */
	day: string;
	/** From 0 to 100. */
	score: number;
	causes: IntegrationHealthCause[];
}

/** What a day's figures are about, when another plugin reports them. */
export interface IHealthSubject {
	tenantId: ID;
	organizationId: ID;
	subjectType: HealthSubjectType;
	subjectId: ID;
}

/** The injection token of {@link IIntegrationHealth}: other plugins report a day's figures of their subjects. */
export const INTEGRATION_HEALTH = 'INTEGRATION_HEALTH';

export interface IIntegrationHealth {
	/** @param day `YYYY-MM-DD`; a second report of the same day replaces the first. */
	report(subject: IHealthSubject, day: string, figures: IHealthFigures): Promise<void>;
}

// ------------------------------------------------------------------ events

/** The events the integration hub appends to the event outbox. */
export const INTEGRATION_HUB_EVENT_NAMES = {
	SUBSCRIPTION_PAUSED: 'integration_hub.subscription.paused',
	SUBSCRIPTION_DISABLED: 'integration_hub.subscription.disabled',
	DELIVERY_DEAD: 'integration_hub.delivery.dead',
	CONNECTED_ACCOUNT_EXPIRING: 'integration_hub.connected_account.expiring',
	CONNECTED_ACCOUNT_EXPIRED: 'integration_hub.connected_account.expired',
	CONNECTED_ACCOUNT_REVOKED: 'integration_hub.connected_account.revoked',
	STORAGE_WRITE_FAILED: 'integration_hub.storage_write.failed'
} as const;

export type IntegrationHubEventName = (typeof INTEGRATION_HUB_EVENT_NAMES)[keyof typeof INTEGRATION_HUB_EVENT_NAMES];

export interface IWebhookSubscriptionStateEvent {
	subscriptionId: ID;
	ownerUserId?: ID | null;
}

/** The first dead delivery of a subscription in an hour. */
export interface IWebhookDeliveryDeadEvent {
	subscriptionId: ID;
	deliveryId: ID;
}

export interface IConnectedAccountEvent {
	connectedAccountId: ID;
	connectedAppId: ID;
	ownerType: ConnectedAccountOwnerType;
	ownerUserId?: ID | null;
	expiresAt?: Date | string | null;
}

export interface IStorageWriteFailedEvent {
	targetId: ID;
	writeId: ID;
	purpose: string;
}

/** The payload of each integration hub event: ids only. */
export interface IIntegrationHubEventPayloads {
	[INTEGRATION_HUB_EVENT_NAMES.SUBSCRIPTION_PAUSED]: IWebhookSubscriptionStateEvent;
	[INTEGRATION_HUB_EVENT_NAMES.SUBSCRIPTION_DISABLED]: IWebhookSubscriptionStateEvent;
	[INTEGRATION_HUB_EVENT_NAMES.DELIVERY_DEAD]: IWebhookDeliveryDeadEvent;
	[INTEGRATION_HUB_EVENT_NAMES.CONNECTED_ACCOUNT_EXPIRING]: IConnectedAccountEvent;
	[INTEGRATION_HUB_EVENT_NAMES.CONNECTED_ACCOUNT_EXPIRED]: IConnectedAccountEvent;
	[INTEGRATION_HUB_EVENT_NAMES.CONNECTED_ACCOUNT_REVOKED]: IConnectedAccountEvent;
	[INTEGRATION_HUB_EVENT_NAMES.STORAGE_WRITE_FAILED]: IStorageWriteFailedEvent;
}
