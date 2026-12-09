import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IUser } from './user.model';

/**
 * Advanced access control: role bundles and access profiles on top of the existing roles, field and record rules,
 * sharing, user types, sign-in policies, credential policies, elevation, impersonation and the audit trail.
 *
 * Everything here is additive: roles keep their `role_permission` rows, a user keeps `user.roleId`, and the guards keep
 * deciding from the permissions pinned on the request. The ports are shapes only; each core slot keeps its own
 * token, and with nothing bound every request is answered as it is today.
 */

// ------------------------------------------------------------------ enums

/** What kind of person or principal a user is. */
export enum UserTypeEnum {
	/** Every existing user. */
	INTERNAL = 'INTERNAL',
	/** A person of a customer or supplier, bound to that party. */
	PORTAL = 'PORTAL',
	/** The user of an agent employee; derived from the employee, never stored. */
	AGENT = 'AGENT'
}

/** The user types a user state row stores: an agent is recognized from its employee. */
export type StoredUserType = UserTypeEnum.INTERNAL | UserTypeEnum.PORTAL;

/** How a field rule lets an audience reach a field. */
export enum FieldAccessMode {
	HIDDEN = 'HIDDEN',
	/** Present with its value replaced, fully or keeping a declared part. */
	MASKED = 'MASKED',
	READ_ONLY = 'READ_ONLY',
	EDITABLE = 'EDITABLE'
}

/** Which records of a type a record rule matches. */
export enum RecordRuleScope {
	OWN = 'OWN',
	ASSIGNED = 'ASSIGNED',
	/** Owned by or assigned to members of the viewer's teams or projects. */
	TEAM = 'TEAM',
	/** Owned by or assigned to the viewer's reporting line. */
	REPORTS = 'REPORTS',
	ORGANIZATION = 'ORGANIZATION',
	/** A field among listed values, tree descendants included when asked. */
	VALUES = 'VALUES',
	/** Conditions on the record, kept as core `rule` rows. */
	CONDITION = 'CONDITION',
	ALL = 'ALL',
	/** Offered in reference pickers without being readable. */
	SELECT = 'SELECT'
}

/** What a record rule, a share or a record check grants on a record. */
export enum RecordRight {
	READ = 'READ',
	EDIT = 'EDIT',
	DELETE = 'DELETE',
	PRINT = 'PRINT',
	EXPORT = 'EXPORT',
	SHARE = 'SHARE'
}

/** What a share gives its audience. */
export enum RecordShareRight {
	READ = 'READ',
	EDIT = 'EDIT',
	/** Read the record and share it further. */
	READ_AND_SHARE = 'READ_AND_SHARE'
}

/** Who a record is shared with. */
export enum ShareAudienceType {
	USER = 'USER',
	TEAM = 'TEAM',
	ROLE = 'ROLE'
}

/** Where a role bundle comes from. */
export enum RoleBundleSource {
	USER = 'USER',
	PLUGIN = 'PLUGIN',
	PACK = 'PACK'
}

/** How a user came to hold a bundle. */
export enum BundleAssignmentSource {
	MANUAL = 'MANUAL',
	PROFILE = 'PROFILE',
	DIRECTORY = 'DIRECTORY',
	ELEVATION = 'ELEVATION'
}

/** What a page gate does to an area for its audience. */
export enum PageGateMode {
	HIDE = 'HIDE'
}

/** Whether a sign-in policy asks for a second factor. */
export enum SecondFactorMode {
	OFF = 'OFF',
	OPTIONAL = 'OPTIONAL',
	REQUIRED = 'REQUIRED'
}

/** The ways a person proves who they are at sign-in. */
export enum SignInMethod {
	PASSWORD = 'PASSWORD',
	EMAIL_CODE = 'EMAIL_CODE',
	SOCIAL = 'SOCIAL',
	IDENTITY_PROVIDER = 'IDENTITY_PROVIDER',
	PASSKEY = 'PASSKEY'
}

/** The second factors a policy may allow. */
export enum SecondFactorKind {
	AUTHENTICATOR_APP = 'AUTHENTICATOR_APP',
	RECOVERY_CODE = 'RECOVERY_CODE',
	EMAIL_CODE = 'EMAIL_CODE',
	TEXT_CODE = 'TEXT_CODE',
	PASSKEY = 'PASSKEY'
}

/** What happens at a sign-in from outside a policy's networks. */
export enum NetworkMode {
	DENY = 'DENY',
	STEP_UP = 'STEP_UP'
}

/** What a session limit does to the session over the limit. */
export enum SessionLimitAction {
	SIGN_OUT_OLDEST = 'SIGN_OUT_OLDEST',
	REFUSE_NEW = 'REFUSE_NEW'
}

/** The kinds of tenant identity provider. */
export enum IdentityProviderKind {
	OIDC = 'OIDC',
	SAML = 'SAML',
	LDAP = 'LDAP'
}

/** Where a tenant identity provider stands. */
export enum IdentityProviderStatus {
	DRAFT = 'DRAFT',
	ACTIVE = 'ACTIVE',
	DISABLED = 'DISABLED',
	ERROR = 'ERROR'
}

/** How a one-time code reaches its recipient. */
export enum OneTimeCodeChannel {
	EMAIL = 'EMAIL',
	TEXT = 'TEXT'
}

/** The existing credential kinds a credential policy attaches to. */
export enum CredentialKind {
	/** A personal API key: a `user_api_token` row. */
	USER_API_TOKEN = 'USER_API_TOKEN',
	TENANT_API_KEY = 'TENANT_API_KEY',
	OAUTH_CLIENT = 'OAUTH_CLIENT'
}

/** Who approves an outside application. */
export enum CredentialConsentMode {
	/** Each user approves it for themselves, as today. */
	USER = 'USER',
	/** An administrator approves it for the tenant. */
	ADMIN = 'ADMIN'
}

/** Where an elevation stands. */
export enum ElevationState {
	REQUESTED = 'REQUESTED',
	ACTIVE = 'ACTIVE',
	ENDED = 'ENDED',
	EXPIRED = 'EXPIRED',
	REJECTED = 'REJECTED',
	WITHDRAWN = 'WITHDRAWN'
}

/** What an impersonator may do. */
export enum ImpersonationMode {
	READ = 'READ',
	WRITE = 'WRITE'
}

/** The families of audit events; data changes stay in the activity log. */
export enum AuditCategory {
	SIGN_IN = 'SIGN_IN',
	/** Role, permission, bundle, profile, rule, share, link and policy changes. */
	ACCESS = 'ACCESS',
	CREDENTIAL = 'CREDENTIAL',
	ELEVATION = 'ELEVATION',
	IMPERSONATION = 'IMPERSONATION',
	EXPORT = 'EXPORT',
	PRINT = 'PRINT',
	DOWNLOAD = 'DOWNLOAD',
	/** A read of a sensitive field. */
	DATA_READ = 'DATA_READ',
	PRIVACY = 'PRIVACY',
	DIRECTORY = 'DIRECTORY'
}

/** How the recorded action ended. */
export enum AuditOutcome {
	SUCCESS = 'SUCCESS',
	FAILURE = 'FAILURE',
	DENIED = 'DENIED'
}

/** Who acted; an impersonated action also names the user acted for. */
export enum AuditActorType {
	USER = 'USER',
	AGENT = 'AGENT',
	SYSTEM = 'SYSTEM'
}

/** The anomalies a security alert is raised for. */
export enum AccessAlertKind {
	NEW_COUNTRY = 'NEW_COUNTRY',
	IMPOSSIBLE_JOURNEY = 'IMPOSSIBLE_JOURNEY',
	FAILURE_BURST = 'FAILURE_BURST',
	EXPORT_VOLUME = 'EXPORT_VOLUME',
	DOWNLOAD_VOLUME = 'DOWNLOAD_VOLUME',
	MASS_DELETE = 'MASS_DELETE',
	OUTSIDE_HOURS = 'OUTSIDE_HOURS',
	BREAK_GLASS_USE = 'BREAK_GLASS_USE'
}

export enum AccessAlertSeverity {
	LOW = 'LOW',
	MEDIUM = 'MEDIUM',
	HIGH = 'HIGH'
}

export enum AccessAlertState {
	OPEN = 'OPEN',
	ACKNOWLEDGED = 'ACKNOWLEDGED',
	RESOLVED = 'RESOLVED',
	DISMISSED = 'DISMISSED'
}

/** What a policy did on its own when the alert was raised. */
export enum AccessAlertAction {
	SESSION_ENDED = 'SESSION_ENDED',
	SECOND_FACTOR_ASKED = 'SECOND_FACTOR_ASKED'
}

/** Who reviews the items of a campaign. */
export enum ReviewerMode {
	/** Each user's manager. */
	MANAGER = 'MANAGER',
	BUNDLE_OWNER = 'BUNDLE_OWNER',
	NAMED = 'NAMED'
}

export enum ReviewCampaignState {
	DRAFT = 'DRAFT',
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

/** What a review item asks a reviewer to keep or revoke. */
export enum ReviewItemKind {
	/** A membership of an organization. */
	MEMBERSHIP = 'MEMBERSHIP',
	ROLE = 'ROLE',
	BUNDLE = 'BUNDLE',
	KEY = 'KEY',
	AGENT = 'AGENT'
}

export enum ReviewDecision {
	PENDING = 'PENDING',
	KEEP = 'KEEP',
	REVOKE = 'REVOKE'
}

/** Where a policy version came from. */
export enum PolicyVersionSource {
	UI = 'UI',
	FILE = 'FILE',
	ROLLBACK = 'ROLLBACK'
}

/** Why an explanation says a right is allowed or refused. */
export enum AccessReasonSource {
	ROLE = 'ROLE',
	BUNDLE = 'BUNDLE',
	ELEVATION = 'ELEVATION',
	CEILING = 'CEILING',
	RULE_MATCHED = 'RULE_MATCHED',
	RULE_MISSING = 'RULE_MISSING',
	SHARE = 'SHARE',
	FIELD_RULE = 'FIELD_RULE',
	KEY_SCOPE = 'KEY_SCOPE',
	SIGN_IN_POLICY = 'SIGN_IN_POLICY'
}

/** How a sign-in or a refresh is answered. */
export enum SignInDecisionOutcome {
	ALLOW = 'ALLOW',
	/** Asks for one of the listed second factors first. */
	CHALLENGE = 'CHALLENGE',
	DENY = 'DENY'
}

/** Why a sign-in or a refresh is refused; the person is told in general terms, the audit keeps the reason. */
export enum SignInDenyReason {
	METHOD_NOT_ALLOWED = 'METHOD_NOT_ALLOWED',
	PROVIDER_ENFORCED = 'PROVIDER_ENFORCED',
	NETWORK_NOT_ALLOWED = 'NETWORK_NOT_ALLOWED',
	OUTSIDE_HOURS = 'OUTSIDE_HOURS',
	LOCKED_OUT = 'LOCKED_OUT',
	SESSION_LIMIT = 'SESSION_LIMIT',
	SECOND_FACTOR_ENROLLMENT_REQUIRED = 'SECOND_FACTOR_ENROLLMENT_REQUIRED',
	ACCOUNT_EXPIRED = 'ACCOUNT_EXPIRED'
}

// ------------------------------------------------------------------ constants

/** The scope key of a tenant-wide row, beside the organization id an organization row stores. */
export const ACCESS_TENANT_WIDE_SCOPE_KEY = '*';

/** The prefix of every tenant-defined permission key. */
export const ACCESS_CUSTOM_PERMISSION_PREFIX = 'custom:';

/**
 * The permissions the advanced access plugin contributes. Core reserves them from outside application scopes, so the
 * keys live here rather than in the plugin.
 */
export const ADVANCED_ACCESS_PERMISSIONS = {
	ACCESS_BUNDLES_MANAGE: 'ACCESS_BUNDLES_MANAGE',
	ACCESS_PROFILES_MANAGE: 'ACCESS_PROFILES_MANAGE',
	ACCESS_FIELD_RULES_MANAGE: 'ACCESS_FIELD_RULES_MANAGE',
	ACCESS_RECORD_RULES_MANAGE: 'ACCESS_RECORD_RULES_MANAGE',
	ACCESS_RECORD_SHARE: 'ACCESS_RECORD_SHARE',
	ACCESS_PUBLIC_LINKS_CREATE: 'ACCESS_PUBLIC_LINKS_CREATE',
	ACCESS_USER_TYPES_MANAGE: 'ACCESS_USER_TYPES_MANAGE',
	ACCESS_SIGN_IN_POLICIES_MANAGE: 'ACCESS_SIGN_IN_POLICIES_MANAGE',
	ACCESS_IDENTITY_PROVIDERS_MANAGE: 'ACCESS_IDENTITY_PROVIDERS_MANAGE',
	ACCESS_API_KEYS_OWN: 'ACCESS_API_KEYS_OWN',
	ACCESS_API_KEYS_MANAGE: 'ACCESS_API_KEYS_MANAGE',
	ACCESS_AGENTS_MANAGE: 'ACCESS_AGENTS_MANAGE',
	ACCESS_ELEVATION_REQUEST: 'ACCESS_ELEVATION_REQUEST',
	ACCESS_ELEVATION_APPROVE: 'ACCESS_ELEVATION_APPROVE',
	ACCESS_IMPERSONATE: 'ACCESS_IMPERSONATE',
	ACCESS_AUDIT_VIEW: 'ACCESS_AUDIT_VIEW',
	ACCESS_AUDIT_EXPORT: 'ACCESS_AUDIT_EXPORT',
	ACCESS_SECURITY_ALERTS_VIEW: 'ACCESS_SECURITY_ALERTS_VIEW',
	ACCESS_REVIEWS_MANAGE: 'ACCESS_REVIEWS_MANAGE',
	ACCESS_POLICIES_MANAGE: 'ACCESS_POLICIES_MANAGE',
	ACCESS_SIMULATE: 'ACCESS_SIMULATE',
	ACCESS_SECURITY_SETTINGS_MANAGE: 'ACCESS_SECURITY_SETTINGS_MANAGE',
	PRIVACY_REQUESTS_MANAGE: 'PRIVACY_REQUESTS_MANAGE',
	PRIVACY_POLICIES_MANAGE: 'PRIVACY_POLICIES_MANAGE'
} as const;

export type AdvancedAccessPermission = (typeof ADVANCED_ACCESS_PERMISSIONS)[keyof typeof ADVANCED_ACCESS_PERMISSIONS];

/**
 * The tenant settings the plugin declares. Core reads the key and account deletion ones beside its own routes, so the
 * keys live here rather than in the plugin. Every default keeps today's behaviour.
 */
export const ADVANCED_ACCESS_SETTING_KEYS = {
	/** Upload extensions allowed, within the platform's safe list; empty narrows nothing. */
	UPLOAD_ALLOWED_EXTENSIONS: 'access.upload.allowedExtensions',
	/** The largest upload in megabytes, at most the platform's limit; empty keeps the platform's limit. */
	UPLOAD_MAX_SIZE_MB: 'access.upload.maxSizeMb',
	UPLOAD_STRIP_IMAGE_METADATA: 'access.upload.stripImageMetadata',
	/** Record types that accept uploads from portal users and guests; empty keeps today's. */
	UPLOAD_GUEST_RECORD_TYPES: 'access.upload.guestRecordTypes',
	/** Roles that may make a file public; empty keeps today's. */
	UPLOAD_PUBLIC_FILE_ROLES: 'access.upload.publicFileRoles',
	UPLOAD_PRIVATE_BY_DEFAULT: 'access.upload.privateByDefault',
	/** Keep the attachments of confirmed documents from being deleted. */
	UPLOAD_PROTECT_CONFIRMED_ATTACHMENTS: 'access.upload.protectConfirmedAttachments',
	/** {@link IAccessSecurityContact}; empty publishes no security contact file. */
	SECURITY_CONTACT: 'access.security.contact',
	IMPERSONATION_NOTIFY_TARGET: 'access.impersonation.notifyTarget',
	SHARING_ENABLED: 'access.sharing.enabled',
	/** The longest validity of a public link in days; empty sets no maximum. */
	LINKS_MAX_DAYS: 'access.links.maxDays',
	ROLES_REFUSE_DEACTIVATE_IN_USE: 'access.roles.refuseDeactivateInUse',
	KEYS_REQUIRE_EXPIRY: 'access.keys.requireExpiry',
	/** The longest validity of a new personal key in days; empty sets no maximum. */
	KEYS_MAX_DAYS: 'access.keys.maxDays',
	PRIVACY_ACCOUNT_DELETION_AS_ERASURE: 'access.privacy.accountDeletionAsErasure'
} as const;

export type AdvancedAccessSettingKey = (typeof ADVANCED_ACCESS_SETTING_KEYS)[keyof typeof ADVANCED_ACCESS_SETTING_KEYS];

// ------------------------------------------------------------------ shared shapes

/** Labels per language, keyed by language code. */
export type IAccessLabels = Record<string, string>;

/** Who a gate, a field rule or a record rule applies to: any match is enough. */
export interface IAccessAudience {
	roleIds?: ID[];
	bundleIds?: ID[];
	profileIds?: ID[];
	userTypes?: UserTypeEnum[];
	userIds?: ID[];
}

/** The roles, bundles and profiles the holders of a profile may grant in invitations and user edits. */
export interface IAccessGrantableSet {
	roleIds: ID[];
	bundleIds: ID[];
	profileIds: ID[];
}

/** The published security contact of the instance. */
export interface IAccessSecurityContact {
	contacts: string[];
	policyUrl?: string;
	languages?: string[];
	expiresAt: Date | string;
}

// ------------------------------------------------------------------ grants

/** A user's access state beside their role; created on the user's first request. */
export interface IAccessUserState extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	userType: StoredUserType;
	profileId?: ID | null;
	partyType?: string | null;
	partyId?: ID | null;
	expiresAt?: Date | null;
	forcePasswordChange: boolean;
	passwordChangedAt?: Date | null;
	/** The end of the grace period for a required second factor; cleared on enrollment. */
	secondFactorDueAt?: Date | null;
	/** Raised on every change of the user's grants, so a cached state is dropped. */
	grantsVersion: number;
	isBreakGlass: boolean;
}

/** Roles and permissions added to the role of each holder. */
export interface IAccessRoleBundle extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	labels?: IAccessLabels;
	roleIds: ID[];
	permissions: string[];
	isDisabled: boolean;
	/** Held only through an elevation. */
	isEligibleOnly: boolean;
	maxElevationMinutes: number;
	ownerUserId?: ID | null;
	source: RoleBundleSource;
	sourceRef?: string | null;
}

/** A bundle held by a user, for the tenant or one organization, for a period. */
export interface IAccessBundleAssignment extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	bundleId: ID;
	scopeOrganizationId?: ID | null;
	/** The organization id of an organization assignment, {@link ACCESS_TENANT_WIDE_SCOPE_KEY} for a tenant-wide one. */
	scopeKey: string;
	validFrom: Date;
	validUntil?: Date | null;
	source: BundleAssignmentSource;
	sourceRef?: string | null;
	grantedByUserId: ID;
}

/** A named set-up applied to users at once. */
export interface IAccessProfile extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	labels?: IAccessLabels;
	userType: StoredUserType;
	roleId?: ID | null;
	bundleIds: ID[];
	organizationIds: ID[];
	teamIds: ID[];
	/** The area keys the profile hides. */
	pageGates: string[];
	signInPolicyId?: ID | null;
	defaults?: Record<string, unknown>;
	grantable?: IAccessGrantableSet;
	version: number;
}

/** A permission key a tenant defines, prefixed {@link ACCESS_CUSTOM_PERMISSION_PREFIX}. */
export interface IAccessCustomPermission extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	labels: IAccessLabels;
	descriptions?: IAccessLabels;
}

/** An area or page hidden from an audience. */
export interface IAccessPageGate extends IBasePerTenantAndOrganizationEntityModel {
	areaKey: string;
	audience: IAccessAudience;
	mode: PageGateMode;
}

// ------------------------------------------------------------------ rules and shares

/** Hidden, masked, read-only or editable access to one field of a record type. */
export interface IAccessFieldRule extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	fieldPath: string;
	audience: IAccessAudience;
	mode: FieldAccessMode;
	/** The part a masked value keeps, such as `last4`. */
	maskKeep?: string | null;
	isSensitive: boolean;
	version: number;
	policyVersion: number;
}

/** The values and paths of a record rule; the conditions of a `CONDITION` scope are core `rule` rows. */
export interface IRecordRuleConfig {
	field?: string;
	values?: string[];
	includeDescendants?: boolean;
	paths?: string[];
}

/** Which records of a type an audience may reach, and with which rights. */
export interface IAccessRecordRule extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	name: string;
	audience: IAccessAudience;
	rights: RecordRight[];
	scope: RecordRuleScope;
	config?: IRecordRuleConfig;
	appliesToAdmins: boolean;
	version: number;
	policyVersion: number;
}

/** A user limited to values of a master record, on every type that references it or on chosen types. */
export interface IAccessUserRestriction extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	masterType: string;
	valueIds: ID[];
	/** `*` for every type that references the master. */
	appliesTo: string[] | '*';
	includeDescendants: boolean;
	showEmpty: boolean;
	/** Pre-fills the value on new records. */
	isDefault: boolean;
}

/** A record shared with a user, a team or a role: the platform's one share model. */
export interface IAccessRecordShare extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	recordId: ID;
	audienceType: ShareAudienceType;
	audienceId: ID;
	rights: RecordShareRight;
	expiresAt?: Date | null;
	sharedByUserId: ID;
	message?: string | null;
}

// ------------------------------------------------------------------ sign-in

/** Who a sign-in policy applies to; the most specific policy wins. */
export interface ISignInPolicyTargets {
	organizationIds?: ID[];
	profileIds?: ID[];
	roleIds?: ID[];
	userTypes?: UserTypeEnum[];
}

/** Password rules: a minimum length of 8, and every other rule off until set. */
export interface IPasswordRules {
	minLength?: number;
	requireLowercase?: boolean;
	requireUppercase?: boolean;
	requireDigit?: boolean;
	requireSymbol?: boolean;
	refuseCommon?: boolean;
	refuseNameOrEmail?: boolean;
	historyCount?: number;
	expiryDays?: number;
	signOutOtherSessions?: boolean;
}

/** The parameters of today's attempt limiting; it keeps the counters. */
export interface ILockoutRules {
	failures?: number;
	windowMinutes?: number;
	blockMinutes?: number;
}

export interface ISessionRules {
	idleMinutes?: number;
	lifetimeHours?: number;
	maxConcurrent?: number;
	onLimit?: SessionLimitAction;
}

/** A window of allowed sign-in hours on some days of the week, in the organization's time zone. */
export interface ISignInHoursWindow {
	/** ISO days of the week, 1 for Monday to 7 for Sunday. */
	days: number[];
	/** `HH:mm`. */
	from: string;
	/** `HH:mm`. */
	to: string;
}

export interface IAccessSignInPolicy extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	targets: ISignInPolicyTargets;
	priority: number;
	methods: SignInMethod[];
	/** The organization's "require two-factor" switch stays a floor: a policy never relaxes it. */
	secondFactor: SecondFactorMode;
	graceDays: number;
	factors: SecondFactorKind[];
	trustedDeviceDays: number;
	password?: IPasswordRules;
	lockout?: ILockoutRules;
	session?: ISessionRules;
	/** IPv4 and IPv6 ranges. */
	networks?: string[];
	networkMode: NetworkMode;
	hours?: ISignInHoursWindow[];
	stepUp: boolean;
	stepUpExportRows?: number | null;
	version: number;
}

export interface IAccessPasskey extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	credentialId: string;
	publicKey: string;
	signCount: number;
	transports: string[];
	name: string;
	aaguid: string;
	backedUp: boolean;
	lastUsedAt?: Date | null;
}

export interface IAccessTrustedDevice extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	deviceHash: string;
	expiresAt: Date;
	lastSeenAt: Date;
}

/** One former password hash of a user; append-only. */
export interface IAccessPasswordHistory extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	hash: string;
}

/** How a provider group adds a bundle or applies a profile. */
export interface IIdentityGroupMapping {
	group: string;
	bundleIds?: ID[];
	profileId?: ID;
}

export interface IAccessIdentityProvider extends IBasePerTenantAndOrganizationEntityModel {
	kind: IdentityProviderKind;
	name: string;
	domains: string[];
	/** Secrets inside are encrypted and never returned. */
	config: Record<string, unknown>;
	enforce: boolean;
	createUsers: boolean;
	defaultProfileId?: ID | null;
	groupMappings: IIdentityGroupMapping[];
	status: IdentityProviderStatus;
	lastSyncAt?: Date | null;
}

export interface IAccessScimToken extends IBasePerTenantAndOrganizationEntityModel {
	providerId: ID;
	tokenHash: string;
	tokenPrefix: string;
	expiresAt?: Date | null;
	revokedAt?: Date | null;
	lastUsedAt?: Date | null;
}

/** A short-lived code; only keyed hashes are kept. */
export interface IAccessOneTimeCode extends IBasePerTenantAndOrganizationEntityModel {
	purpose: string;
	channel: OneTimeCodeChannel;
	recipientHash: string;
	codeHash: string;
	expiresAt: Date;
	consumedAt?: Date | null;
	invalidatedAt?: Date | null;
	addressHash: string;
	contextRef?: string | null;
}

// ------------------------------------------------------------------ credentials, elevation, impersonation

/** Scopes, organizations, networks, rate and expiry of an existing key or application. */
export interface IAccessCredentialPolicy extends IBasePerTenantAndOrganizationEntityModel {
	credentialKind: CredentialKind;
	credentialId: ID;
	scopes: string[];
	organizationIds: ID[];
	networks: string[];
	ratePerMinute?: number | null;
	expiresAt?: Date | null;
	rotatedFromId?: ID | null;
	overlapUntil?: Date | null;
	allowedUserTypes: UserTypeEnum[];
	allowedRoleIds: ID[];
	consent?: CredentialConsentMode | null;
	lastUsedAt?: Date | null;
	lastAddressHash?: string | null;
	useCount: number;
	requestLogUntil?: Date | null;
	requestLogSample?: number | null;
}

export interface IAccessElevation extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	bundleId: ID;
	reason: string;
	ticketRef?: string | null;
	minutes: number;
	state: ElevationState;
	approvalId?: ID | null;
	decidedByUserId?: ID | null;
	startsAt: Date;
	endsAt: Date;
	endedAt?: Date | null;
}

export interface IAccessImpersonation extends IBasePerTenantAndOrganizationEntityModel {
	actorUserId: ID;
	targetUserId: ID;
	reason: string;
	mode: ImpersonationMode;
	approvalId?: ID | null;
	startedAt: Date;
	endsAt: Date;
	endedAt?: Date | null;
}

// ------------------------------------------------------------------ audit, alerts, reviews, policies

/** One recorded fact; append-only. The details of runs, exports and prints stay in their owner's log. */
export interface IAccessAuditEvent extends IBasePerTenantAndOrganizationEntityModel {
	category: AuditCategory;
	action: string;
	outcome: AuditOutcome;
	actorType: AuditActorType;
	actorUserId?: ID | null;
	onBehalfOfUserId?: ID | null;
	elevationId?: ID | null;
	credentialRef?: string | null;
	recordType: string;
	recordId?: ID | null;
	/** The owner log the details are read from, and its row. */
	sourceKind?: string | null;
	sourceRef?: string | null;
	address?: string | null;
	country?: string | null;
	userAgent?: string | null;
	summary: string;
	before?: Record<string, unknown> | null;
	after?: Record<string, unknown> | null;
	details?: Record<string, unknown> | null;
	hash: string;
	/** `YYYY-MM-DD`. */
	day: string;
}

/** The events of one category and organization on a sealed day. */
export interface IAuditSealGroup {
	category: AuditCategory;
	organizationId: ID | null;
	count: number;
	root: string;
}

/** The chained fingerprint of a day's events; append-only. */
export interface IAccessAuditSeal extends IBasePerTenantAndOrganizationEntityModel {
	/** `YYYY-MM-DD`. */
	day: string;
	count: number;
	root: string;
	groups: IAuditSealGroup[];
	previousSealHash: string;
	sealHash: string;
}

export interface IAccessAlert extends IBasePerTenantAndOrganizationEntityModel {
	kind: AccessAlertKind;
	severity: AccessAlertSeverity;
	userId?: ID | null;
	details: Record<string, unknown>;
	state: AccessAlertState;
	actionTaken?: AccessAlertAction | null;
	resolvedByUserId?: ID | null;
}

/** A user's usual countries, devices and volumes over 30 days. */
export interface IAccessBehaviourProfile extends IBasePerTenantAndOrganizationEntityModel {
	userId: ID;
	countries: string[];
	devices: string[];
	exportRowsP95: number;
	downloadsP95: number;
}

export interface IAccessReviewCampaign extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	scope: Record<string, unknown>;
	reviewerMode: ReviewerMode;
	dueAt: Date;
	revokeUnanswered: boolean;
	state: ReviewCampaignState;
	reportFileId?: ID | null;
}

export interface IAccessReviewItem extends IBasePerTenantAndOrganizationEntityModel {
	campaignId: ID;
	subjectUserId: ID;
	itemKind: ReviewItemKind;
	itemRef: string;
	reviewerUserId: ID;
	decision: ReviewDecision;
	comment?: string | null;
	decidedAt?: Date | null;
	appliedAt?: Date | null;
}

/** A versioned snapshot of the access set-up; append-only. */
export interface IAccessPolicyVersion extends IBasePerTenantAndOrganizationEntityModel {
	version: number;
	document: string;
	checksum: string;
	note?: string | null;
	diff?: Record<string, unknown> | null;
	impact?: Record<string, unknown> | null;
	source: PolicyVersionSource;
	appliedByUserId: ID;
}

// ------------------------------------------------------------------ ports

/** The credential a request came with; absent for a person's own session. */
export interface ICredentialRef {
	kind: CredentialKind;
	id: ID;
}

/** Who reads or acts, as the access checks see them. */
export interface IViewer {
	tenantId: ID;
	userId: ID;
	/** The organization of the request. */
	organizationId?: ID;
	/** The organizations the viewer belongs to. */
	organizationIds: ID[];
	roleId?: ID;
	permissions: string[];
	userType: UserTypeEnum;
	employeeId?: ID;
	credential?: ICredentialRef;
}

/** The role's own state, pinned before any contributor runs. */
export interface IAuthorizationStateBase {
	readonly roleId: ID;
	readonly permissions: readonly string[];
}

export interface IAuthorizationStateContext {
	readonly tenantId: ID;
	readonly credential?: ICredentialRef;
}

/** Keys a contributor adds, the set it narrows to, and flags it pins on the request. */
export interface IAuthorizationStateContribution {
	add?: string[];
	restrictTo?: string[];
	flags?: Record<string, unknown>;
}

/** Applied after the role's permissions are pinned: bundles and elevations add keys, scopes and ceilings narrow. */
export interface IAuthorizationStateContributor {
	contribute(
		user: IUser,
		base: IAuthorizationStateBase,
		context: IAuthorizationStateContext
	): Promise<IAuthorizationStateContribution>;
}

/** One reason a right is allowed or refused. */
export interface IAccessReason {
	source: AccessReasonSource;
	/** The id or key of the role, bundle, rule, share or policy. */
	ref?: string;
	detail?: string;
}

export interface IAccessDecision {
	right: RecordRight;
	allowed: boolean;
	reasons: IAccessReason[];
}

/** Why a viewer may or may not reach a record type, or one record of it. */
export interface IAccessExplanation {
	recordType: string;
	recordId: ID | null;
	decisions: IAccessDecision[];
}

/**
 * Record scope for queries and checks. `TQueryBuilder` is the query builder of the ORM the caller runs on, so the
 * shape names no ORM.
 */
export interface IRecordAccessFilter<TQueryBuilder = unknown> {
	apply(queryBuilder: TQueryBuilder, recordType: string, viewer: IViewer, right: RecordRight): void;
	can(recordType: string, recordId: ID, viewer: IViewer, right: RecordRight): Promise<boolean>;
	explain(recordType: string, recordId: ID | null, viewer: IViewer): Promise<IAccessExplanation>;
}

/** A field shown, hidden or made read-only as it is: no mask applies. */
export interface IFieldAccessPlainDecision {
	mode: FieldAccessMode.HIDDEN | FieldAccessMode.READ_ONLY | FieldAccessMode.EDITABLE;
	maskKeep?: never;
}

/** A masked field and the part of its value the mask keeps, such as `last4`; `null` masks the whole value. */
export interface IFieldAccessMaskedDecision {
	mode: FieldAccessMode.MASKED;
	maskKeep: string | null;
}

/** What a field rule decides for one field: a masked field always says which mask applies. */
export type IFieldAccessDecision = IFieldAccessPlainDecision | IFieldAccessMaskedDecision;

/** Field rules, consulted after the properties a permission already hides. */
export interface IFieldAccessPolicy {
	decide(
		recordType: string,
		fieldPaths: string[],
		viewer: IViewer,
		record?: object
	): Promise<Record<string, IFieldAccessDecision>>;
}

/** A sign-in attempt, before or after its primary method. */
export interface ISignInContext {
	tenantId?: ID;
	organizationId?: ID;
	userId?: ID;
	email?: string;
	method: SignInMethod;
	factor?: SecondFactorKind;
	address?: string;
	userAgent?: string;
}

/** A session asking for a refresh. */
export interface ISessionContext {
	tenantId: ID;
	userId: ID;
	sessionId?: ID;
	address?: string;
	issuedAt: Date;
	lastActiveAt?: Date;
}

export interface ISignInAllowed {
	outcome: SignInDecisionOutcome.ALLOW;
}

export interface ISignInChallenge {
	outcome: SignInDecisionOutcome.CHALLENGE;
	factors: SecondFactorKind[];
}

export interface ISignInDenied {
	outcome: SignInDecisionOutcome.DENY;
	reason: SignInDenyReason;
}

export type ISignInDecision = ISignInAllowed | ISignInChallenge | ISignInDenied;

/** The shape of the sign-in, password and session policy slots. */
export interface ISignInPolicy {
	/** Methods, networks, hours and lockout. */
	beforePrimary(context: ISignInContext): Promise<ISignInDecision>;
	/** Second factor and enrollment. */
	afterPrimary(context: ISignInContext): Promise<ISignInDecision>;
	onRefresh(context: ISessionContext): Promise<ISignInDecision>;
}

export interface IOneTimeCodeIssueInput {
	purpose: string;
	/** An email address or a phone number. */
	recipient: string;
	channel: OneTimeCodeChannel;
	language?: string;
	contextRef?: string;
}

export interface IOneTimeCodeIssued {
	expiresAt: Date;
}

export interface IOneTimeCodeVerifyInput {
	purpose: string;
	recipient: string;
	code: string;
	contextRef?: string;
}

/** One-time codes any feature may issue. */
export interface IOneTimeCodeService {
	issue(input: IOneTimeCodeIssueInput): Promise<IOneTimeCodeIssued>;
	verify(input: IOneTimeCodeVerifyInput): Promise<boolean>;
}

/** What a core path or a plugin hands the audit sink. */
export interface IAuditEventInput {
	tenantId: ID;
	organizationId?: ID | null;
	category: AuditCategory;
	action: string;
	outcome: AuditOutcome;
	actorType: AuditActorType;
	actorUserId?: ID | null;
	onBehalfOfUserId?: ID | null;
	credentialRef?: string | null;
	recordType?: string;
	recordId?: ID | null;
	/** The owner log the details stay in, and its row: they are referenced, never copied. */
	sourceKind?: string | null;
	sourceRef?: string | null;
	address?: string | null;
	userAgent?: string | null;
	summary: string;
	before?: Record<string, unknown> | null;
	after?: Record<string, unknown> | null;
	details?: Record<string, unknown> | null;
}

/** The shape of the core audit sink; unbound, it records nothing. */
export interface IAuditSink {
	record(event: IAuditEventInput): Promise<void>;
}

/** A live share, as the share port answers it. */
export type IRecordShare = IAccessRecordShare & { id: ID };

export interface IShareInput {
	recordType: string;
	recordId: ID;
	audienceType: ShareAudienceType;
	audienceId: ID;
	rights: RecordShareRight;
	expiresAt?: Date | null;
	message?: string;
}

/** The one share model of records, report definitions and dashboards included. */
export interface IRecordShares {
	list(recordType: string, recordId: ID): Promise<IRecordShare[]>;
	/** The ids of the records of a type shared with the viewer for a right. */
	sharedWith(recordType: string, viewer: IViewer, right: RecordRight): Promise<ID[]>;
	grant(input: IShareInput, actor: IViewer): Promise<IRecordShare>;
	revoke(shareId: ID, actor: IViewer): Promise<void>;
}
