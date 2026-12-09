import { ActorTypeEnum, IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IOperation } from './operation.model';
import { IOrganization } from './organization.model';

/**
 * Organization structure: the company facts an organization record lacks, the tree of groups and subsidiaries, the
 * defaults members inherit, the master records shared across organizations, the pairs of organizations that trade
 * with each other, the setup assistant, the data runs (demo data, deletion of transactions, sandbox copies), the
 * overview of sales against target and the shareholder register.
 *
 * The core organization record stays the single store of what it holds (name, official name, currency, tax id,
 * formats, logo, brand color, contact and its country): these shapes add only what it lacks, so every route that
 * reads organizations answers as before.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings; amounts, percentages and votes as exact decimals.
 */

// ------------------------------------------------------------------ enums

/** How a consolidation group takes a subsidiary in, by default. */
export enum ConsolidationMethod {
	FULL = 'FULL',
	PROPORTIONAL = 'PROPORTIONAL',
	EQUITY = 'EQUITY',
	/** Kept in the tree, left out of consolidation. */
	NONE = 'NONE'
}

/** What an organization is used for. Every existing organization is `LIVE`. */
export enum OrganizationKind {
	LIVE = 'LIVE',
	/** Holds sample data only; removed only with that data. */
	DEMO = 'DEMO',
	/** A copy for training, closed to the outside, removed at its expiry. */
	SANDBOX = 'SANDBOX'
}

/** Why an organization refuses new and confirmed documents for a while. */
export enum OrganizationLockReason {
	TRANSACTION_DELETION = 'TRANSACTION_DELETION',
	SANDBOX_COPY = 'SANDBOX_COPY'
}

/** Which organizations a shared record reaches, besides its owner. */
export enum ShareMode {
	/** Every organization of the tenant. */
	ALL = 'ALL',
	/** A group and its descendants. */
	GROUP = 'GROUP',
	/** A list of organizations. */
	LIST = 'LIST'
}

/** Why an organization is a member of a share: the share's mode that put it there. */
export enum ShareMemberOrigin {
	LIST = 'LIST',
	GROUP = 'GROUP',
	ALL = 'ALL'
}

/** How a new record of a type is shared when an organization creates it. */
export enum SharingDefaultMode {
	/** Not shared: the record stays in its organization. */
	OWN = 'OWN',
	/** Shared with the organization's group. */
	GROUP = 'GROUP',
	/** Shared with every organization of the tenant. */
	ALL = 'ALL'
}

/** What the counterpart document of an inter-organization document starts as. */
export enum CounterpartMode {
	DRAFT = 'DRAFT',
	CONFIRM = 'CONFIRM'
}

/** How the lines of a counterpart document are priced between two organizations of a group. */
export enum InterOrganizationPricePolicy {
	SAME_PRICE = 'SAME_PRICE',
	SENDER_COST = 'SENDER_COST',
	PRICE_LIST = 'PRICE_LIST'
}

/** The area a default is listed under on the defaults page. */
export enum OrganizationDefaultArea {
	GENERAL = 'GENERAL',
	FINANCE = 'FINANCE',
	SELLING = 'SELLING',
	BUYING = 'BUYING',
	STOCK = 'STOCK',
	PRODUCTION = 'PRODUCTION',
	PEOPLE = 'PEOPLE',
	DOCUMENTS = 'DOCUMENTS'
}

/** The kind of value a default holds; the first five are the kinds of a plugin setting. */
export enum OrganizationDefaultValueType {
	STRING = 'string',
	NUMBER = 'number',
	BOOLEAN = 'boolean',
	JSON = 'json',
	STRING_LIST = 'string[]',
	/** The id of a record of the declared record type. */
	RECORD = 'record'
}

/** Where the value of a default comes from, from the most binding to the least. */
export enum OrganizationDefaultSource {
	/** The highest ancestor that enforces the default; no level below it applies. */
	ENFORCED = 'ENFORCED',
	/** The organization's own value. */
	ORGANIZATION = 'ORGANIZATION',
	/** The value the nearest ancestor sets for its descendants. */
	INHERITED = 'INHERITED',
	/** The tenant-wide value. */
	TENANT = 'TENANT',
	/** The installation's value. */
	GLOBAL = 'GLOBAL',
	/** The environment's value. */
	ENVIRONMENT = 'ENVIRONMENT',
	/** The default the declaring feature states. */
	DEFAULT = 'DEFAULT',
	/** The field or setting the owning feature already keeps (an organization field, the task settings). */
	OWNER = 'OWNER'
}

/** Where a default value is written. */
export enum OrganizationDefaultScope {
	TENANT = 'TENANT',
	ORGANIZATION = 'ORGANIZATION',
	/** A group's value for its descendants, enforced or not. */
	GROUP = 'GROUP'
}

export enum OrganizationSetupRunState {
	OPEN = 'OPEN',
	APPLIED = 'APPLIED',
	ABANDONED = 'ABANDONED'
}

/** Where one step of the setup assistant stands for an organization. */
export enum OrganizationSetupStepStatus {
	DONE = 'DONE',
	MISSING = 'MISSING',
	NOT_APPLICABLE = 'NOT_APPLICABLE',
	/** The last apply failed; the steps applied before it stay applied. */
	FAILED = 'FAILED'
}

/** What a data run does to an organization. Each runs as a core operation of type `ORG_<kind>`. */
export enum DataRunKind {
	DEMO_CREATE = 'DEMO_CREATE',
	DEMO_REMOVE = 'DEMO_REMOVE',
	/** Deletes the organization's transactions and keeps its masters and settings. */
	TXN_DELETE = 'TXN_DELETE',
	/** Removes the organization's setup records, then the organization itself, for good. */
	PURGE = 'PURGE',
	SANDBOX_COPY = 'SANDBOX_COPY',
	SANDBOX_RESET = 'SANDBOX_RESET',
	SANDBOX_EXPIRE = 'SANDBOX_EXPIRE'
}

/** What a data handler's record type is to the organization. */
export enum DataHandlerCategory {
	MASTER = 'MASTER',
	/** Deleted by a deletion of transactions. */
	TRANSACTION = 'TRANSACTION',
	/** Removed only when the organization is deleted for good. */
	SETTING = 'SETTING'
}

export enum DemoDataSize {
	SMALL = 'SMALL',
	MEDIUM = 'MEDIUM'
}

/** What a personal field of a sandbox copy is replaced with. */
export enum AnonymizationReplacement {
	PERSON_NAME = 'PERSON_NAME',
	/** An address on a domain that cannot receive mail. */
	EMAIL = 'EMAIL',
	PHONE = 'PHONE',
	ADDRESS = 'ADDRESS',
	TEXT = 'TEXT',
	CLEAR = 'CLEAR'
}

export enum ShareholderKind {
	PERSON = 'PERSON',
	COMPANY = 'COMPANY',
	/** Another organization of the tenant. */
	ORGANIZATION = 'ORGANIZATION'
}

export enum ShareTransactionKind {
	ISSUE = 'ISSUE',
	TRANSFER = 'TRANSFER',
	BUY_BACK = 'BUY_BACK'
}

/** The lifecycle of a share transaction; holdings change only when it is confirmed. */
export enum ShareTransactionState {
	DRAFT = 'DRAFT',
	CONFIRMED = 'CONFIRMED',
	CANCELLED = 'CANCELLED'
}

/** The codes a refused change of the organization structure answers with (`422`). */
export enum OrganizationStructureErrorCode {
	ORG_TREE_CYCLE = 'ORG_TREE_CYCLE',
	ORG_PARENT_NOT_GROUP = 'ORG_PARENT_NOT_GROUP',
	ORG_GROUP_HAS_CHILDREN = 'ORG_GROUP_HAS_CHILDREN',
	ORG_CURRENCY_LOCKED = 'ORG_CURRENCY_LOCKED',
	ORG_DEFAULT_ENFORCED = 'ORG_DEFAULT_ENFORCED',
	ORG_DEFAULT_FIXED = 'ORG_DEFAULT_FIXED',
	ORG_SHARE_IN_USE = 'ORG_SHARE_IN_USE',
	ORG_LOCKED = 'ORG_LOCKED',
	ORG_DELETE_BLOCKED = 'ORG_DELETE_BLOCKED',
	SHARE_RANGE_NOT_HELD = 'SHARE_RANGE_NOT_HELD',
	SHARE_COUNT_MISMATCH = 'SHARE_COUNT_MISMATCH',
	SHARE_AMOUNT_MISMATCH = 'SHARE_AMOUNT_MISMATCH',
	SHARE_AUTHORIZED_EXCEEDED = 'SHARE_AUTHORIZED_EXCEEDED',
	SHARE_MOVED_SINCE = 'SHARE_MOVED_SINCE'
}

// ------------------------------------------------------------------ limits

export const ORGANIZATION_STRUCTURE_LIMITS = {
	/** Levels of a tree, the root included. */
	maxTreeLevels: 8,
	/** A short code is 2 to 10 letters or digits, unique in the tenant. */
	shortCodeMinLength: 2,
	shortCodeMaxLength: 10,
	/** Days the archive of a deletion stays downloadable. */
	archiveRetentionDays: 30,
	/** Days a sandbox lives unless it is renewed; its members are reminded three days before. */
	sandboxLifetimeDays: 30,
	sandboxReminderDays: 3
} as const;

/** The core operation type each data run kind runs as. */
export const ORGANIZATION_DATA_RUN_OPERATION_TYPES: Readonly<Record<DataRunKind, string>> = {
	[DataRunKind.DEMO_CREATE]: 'ORG_DEMO_CREATE',
	[DataRunKind.DEMO_REMOVE]: 'ORG_DEMO_REMOVE',
	[DataRunKind.TXN_DELETE]: 'ORG_TXN_DELETE',
	[DataRunKind.PURGE]: 'ORG_PURGE',
	[DataRunKind.SANDBOX_COPY]: 'ORG_SANDBOX_COPY',
	[DataRunKind.SANDBOX_RESET]: 'ORG_SANDBOX_RESET',
	[DataRunKind.SANDBOX_EXPIRE]: 'ORG_SANDBOX_EXPIRE'
};

/** The aggregate of a data run's operation: one live run per target organization. */
export const ORGANIZATION_DATA_RUN_AGGREGATE_TYPE = 'organization';

// ------------------------------------------------------------------ scope

/** The organization of a tenant a call is about. */
export interface IOrganizationStructureScope {
	tenantId: ID;
	organizationId: ID;
}

// ------------------------------------------------------------------ profile

/** The link of an organization to its parent group, for consolidation. */
export interface IOrganizationOwnership {
	/** Above 0, at most 100; none while the link states no ownership. */
	ownershipPercent?: DecimalString | null;
	ownedFrom?: string | null;
	ownedUntil?: string | null;
	consolidationMethod: ConsolidationMethod;
}

/**
 * What the organization record lacks, one row per organization. A row is created on first read, as a root of
 * kind `LIVE` whose path is its own id, so an organization without one reads exactly as a fresh root.
 */
export interface IOrganizationProfile extends IBasePerTenantAndOrganizationEntityModel, IOrganizationOwnership {
	shortCode?: string | null;
	legalForm?: string | null;
	registrationNumber?: string | null;
	registrationAuthority?: string | null;
	/** Never before the organization's registration date. */
	commencedOn?: string | null;
	industryKey?: string | null;
	brandName?: string | null;
	faviconImageId?: ID | null;
	isGroup: boolean;
	parentOrganizationId?: ID | null;
	/** The ids from the root down to this organization, joined by `/`. */
	path: string;
	depth: number;
	kind: OrganizationKind;
	/** The organization a sandbox was copied from. */
	sourceOrganizationId?: ID | null;
	/** When a sandbox is removed. */
	expiresAt?: Date | null;
	lockedBy?: OrganizationLockReason | null;
	/** Overrides the reporting currency taken from the root of the organization's group. */
	reportingCurrency?: CurrencyCode | null;
	/** Percent of the setup assistant's required defaults and applicable steps that are done. */
	setupProgress: number;
	version: number;
}

/** The organization's own fields the profile page shows beside the profile; they are written where they are kept. */
export type IOrganizationProfileCoreFields = Pick<
	IOrganization,
	'id' | 'name' | 'officialName' | 'currency' | 'taxId' | 'registrationDate' | 'brandColor' | 'imageUrl'
>;

export interface IOrganizationProfileDetails {
	organization: IOrganizationProfileCoreFields;
	/** The country of the organization's contact address. */
	country: string | null;
	profile: IOrganizationProfile;
	/** The reporting currency that applies: the profile's own, else the group root's, else the organization's. */
	reportingCurrency: CurrencyCode;
}

export interface IOrganizationProfileUpdateInput {
	shortCode?: string | null;
	legalForm?: string | null;
	registrationNumber?: string | null;
	registrationAuthority?: string | null;
	commencedOn?: string | null;
	industryKey?: string | null;
	brandName?: string | null;
	faviconImageId?: ID | null;
	reportingCurrency?: CurrencyCode | null;
	/** Written to the organization's contact address. */
	country?: string | null;
	/** The version the caller read. */
	version: number;
}

// ------------------------------------------------------------------ tree

export interface IOrganizationTreeNode {
	organizationId: ID;
	name: string;
	shortCode: string | null;
	kind: OrganizationKind;
	isGroup: boolean;
	parentOrganizationId: ID | null;
	depth: number;
	/** The link to the parent as of the tree's date; none for a root. */
	link: IOrganizationOwnership | null;
	memberCount: number;
	documentCount: number;
	children: IOrganizationTreeNode[];
}

export interface IOrganizationTree {
	asOf: string;
	roots: IOrganizationTreeNode[];
	/** Organizations of the tenant the caller may not see. */
	hiddenCount: number;
}

/** A move of an organization under a group, or to the root when `parentId` is none. */
export interface IOrganizationTreeMoveInput extends Partial<IOrganizationOwnership> {
	organizationId: ID;
	parentId: ID | null;
	/** Answers what would change and writes nothing. */
	preview?: boolean;
}

export interface IOrganizationGroupInput {
	isGroup: boolean;
	preview?: boolean;
	version: number;
}

/** An organization of a tree, with its link, as another feature reads it. */
export interface IOrganizationTreeMember {
	organizationId: ID;
	parentOrganizationId: ID | null;
	depth: number;
	kind: OrganizationKind;
	isGroup: boolean;
	link: IOrganizationOwnership | null;
}

/** What a move or a group change does to the moved organization and its descendants. */
export interface IOrganizationTreeChangeResult {
	applied: boolean;
	affectedOrganizationIds: ID[];
	defaults: IOrganizationDefaultChange[];
	shares: IOrganizationShareAccessChange[];
}

/** The tree, as other features read it for consolidation, shared charts and defaults. */
export interface IOrganizationTreeReader {
	/** The ancestors of the organization as of a date, the parent first. */
	ancestors(scope: IOrganizationStructureScope, asOf?: string): Promise<IOrganizationTreeMember[]>;
	/** The descendants of the organization as of a date, nearest first. */
	descendants(scope: IOrganizationStructureScope, asOf?: string): Promise<IOrganizationTreeMember[]>;
	/** The direct members of a group as of a date, with their ownership. */
	members(group: IOrganizationStructureScope, asOf?: string): Promise<IOrganizationTreeMember[]>;
}

// ------------------------------------------------------------------ defaults

/** What every default declaration states, whatever its value type. */
export interface IOrganizationDefaultDeclarationBase {
	/** Dot separated, namespaced by concern, e.g. `selling.settlementTerm`. */
	key: string;
	area: OrganizationDefaultArea;
	labelKey: string;
	/** A missing value is a readiness finding. */
	required?: boolean;
	/** Whether a group may set it for its descendants; on unless stated. */
	inheritable?: boolean;
	/** Answers true once the owning feature has used the value; it cannot change after that. */
	fixedOnceUsed?(scope: IOrganizationStructureScope): Promise<boolean>;
	/** The reason a value is refused, or nothing to accept it. */
	validate?(value: unknown, scope: IOrganizationStructureScope): Promise<string | undefined>;
}

/** A default whose value is the id of a record, picked from the record type it names. */
export interface IOrganizationRecordDefaultDeclaration extends IOrganizationDefaultDeclarationBase {
	type: OrganizationDefaultValueType.RECORD;
	recordType: string;
}

/** A default whose value is a string, a number, a boolean, a list of strings or JSON. */
export interface IOrganizationValueDefaultDeclaration extends IOrganizationDefaultDeclarationBase {
	type: Exclude<OrganizationDefaultValueType, OrganizationDefaultValueType.RECORD>;
	recordType?: never;
}

/** A default a feature declares, listed on the defaults page of every organization. */
export type IOrganizationDefaultDeclaration =
	IOrganizationRecordDefaultDeclaration | IOrganizationValueDefaultDeclaration;

/** The value a default resolves to, and where it comes from. */
export interface IOrganizationDefaultResolution {
	value: unknown;
	source: OrganizationDefaultSource;
	/** The ancestor that sets the value, for `ENFORCED` and `INHERITED`. */
	sourceOrganizationId?: ID | null;
}

/** One line of the defaults page. */
export interface IOrganizationDefaultValue extends IOrganizationDefaultResolution {
	key: string;
	area: OrganizationDefaultArea;
	labelKey: string;
	type: OrganizationDefaultValueType;
	required: boolean;
	/** The owning feature reports use, so the value cannot change. */
	fixed: boolean;
	/** The organization's own value, kept while an ancestor enforces another one. */
	overriddenValue?: unknown;
	/** On a group: its value for its descendants and whether it enforces it. */
	groupDefault?: Pick<IOrganizationGroupDefault, 'value' | 'isEnforced' | 'version'> | null;
	/** When the stored value last changed, for `If-Match`. */
	updatedAt?: Date | null;
}

/** A group's value of a default for its descendants. */
export interface IOrganizationGroupDefault extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	/** The value for the descendants; none enforces the group's own value. */
	value: string | null;
	isEnforced: boolean;
	setByUserId?: ID | null;
	version: number;
}

export interface IOrganizationDefaultSetInput {
	key: string;
	value: unknown;
	scope: OrganizationDefaultScope;
	/** For `GROUP`: the descendants cannot change it. */
	enforce?: boolean;
}

export interface IOrganizationDefaultChange {
	organizationId: ID;
	key: string;
	before: IOrganizationDefaultResolution;
	after: IOrganizationDefaultResolution;
}

/** The defaults, as other features read them. */
export interface IOrganizationDefaultsReader {
	get(key: string, scope: IOrganizationStructureScope): Promise<unknown>;
	getMany(keys: string[], scope: IOrganizationStructureScope): Promise<Record<string, unknown>>;
	explain(keys: string[], scope: IOrganizationStructureScope): Promise<IOrganizationDefaultValue[]>;
}

/** A required default the organization lacks, with where to set it. */
export interface IOrganizationReadinessFinding {
	key: string;
	area: OrganizationDefaultArea;
	labelKey: string;
	link: string;
}

export interface IOrganizationReadiness {
	organizationId: ID;
	/** Percent of required defaults and applicable steps that are done. */
	progress: number;
	missingDefaults: IOrganizationReadinessFinding[];
	steps: IOrganizationSetupStepState[];
}

// ------------------------------------------------------------------ sharing

/** A master record of one organization shared with others. The owner is the share's organization. */
export interface IOrganizationShare extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	recordId: ID;
	mode: ShareMode;
	/** The group whose descendants the record reaches, for `GROUP`. */
	groupOrganizationId?: ID | null;
	version: number;
	members?: IOrganizationShareMember[];
}

/** One organization a share reaches, one row each, so a list filter is one indexed sub-select. */
export interface IOrganizationShareMember extends IBasePerTenantAndOrganizationEntityModel {
	shareId: ID;
	recordType: string;
	recordId: ID;
	memberOrganizationId: ID;
	origin: ShareMemberOrigin;
}

export interface IOrganizationSharingDefault extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	mode: SharingDefaultMode;
}

/** A share of one record; `organizationIds` names the members of a `LIST`. */
export interface IOrganizationShareInput {
	mode: ShareMode;
	groupOrganizationId?: ID | null;
	organizationIds?: ID[];
	preview?: boolean;
	version?: number;
}

/** Shares many records of one type, or stops sharing them when `share` is none. */
export interface IOrganizationShareBulkInput {
	recordType: string;
	recordIds: ID[];
	share: IOrganizationShareInput | null;
}

export interface IOrganizationShareBulkResult {
	recordId: ID;
	ok: boolean;
	code?: string;
	message?: string;
}

/** An organization that gains or loses a record through a share. */
export interface IOrganizationShareAccessChange {
	organizationId: ID;
	recordType: string;
	recordId: ID;
	gained: boolean;
}

/** An open document that uses a shared record, which keeps the record's organization in the share. */
export interface IOrganizationOpenDocumentRef {
	documentType: string;
	documentId: ID;
	number?: string | null;
	organizationId: ID;
}

/** A sub-select of the record ids shared with an organization, for either ORM's query builder. */
export interface IOrganizationShareFilter {
	sql: string;
	parameters: Record<string, unknown>;
}

/** A master record type its owning feature lets organizations share. */
export interface IOrganizationShareableType {
	recordType: string;
	/** The package that owns the record type. */
	owner: string;
	labelKey: string;
	/** The owner's page of the record type. */
	route: string;
	canEdit(userId: ID, recordId: ID, scope: IOrganizationStructureScope): Promise<boolean>;
	/** The organization's open documents that use the record. */
	usedOpen(organizationId: ID, recordId: ID): Promise<IOrganizationOpenDocumentRef[]>;
}

/** Sharing, as the owners of record types read it. Sharing never hides a record that is visible today. */
export interface IOrganizationSharingReader {
	/** Ids shared with the organization; a list keeps its own and tenant-wide records and adds these. */
	filter(recordType: string, scope: IOrganizationStructureScope): IOrganizationShareFilter;
	isShared(recordType: string, recordId: ID, scope: IOrganizationStructureScope): Promise<boolean>;
	/** Refuses a record of another organization that is not shared with this one, naming it. */
	assertShared(recordType: string, recordId: ID, scope: IOrganizationStructureScope): Promise<void>;
	organizationsOf(recordType: string, recordId: ID, tenantId: ID): Promise<ID[]>;
}

/** One line of the shared-masters page. */
export interface IOrganizationSharedMastersRow {
	recordType: string;
	owner: string;
	labelKey: string;
	route: string;
	ownCount: number;
	sharedCount: number;
	defaultMode: SharingDefaultMode;
}

// ------------------------------------------------------------------ relationships

/** Two organizations of a group that trade with each other, seen from the row's organization. */
export interface IOrganizationRelationship extends IBasePerTenantAndOrganizationEntityModel {
	counterpartOrganizationId: ID;
	/** The customer record that stands for the counterpart in this organization. */
	customerContactId?: ID | null;
	/** The supplier record that stands for the counterpart in this organization. */
	vendorId?: ID | null;
	counterpartMode: CounterpartMode;
	pricePolicy: InterOrganizationPricePolicy;
	priceListId?: ID | null;
	/** Consolidation eliminates the balances between the two. */
	eliminate: boolean;
}

export interface IOrganizationRelationshipUpdateInput {
	counterpartMode?: CounterpartMode;
	pricePolicy?: InterOrganizationPricePolicy;
	priceListId?: ID | null;
	eliminate?: boolean;
	isActive?: boolean;
}

/** One pair of the relationships matrix. */
export interface IOrganizationRelationshipPair {
	relationship: IOrganizationRelationship;
	openCounterpartDrafts: number;
	/** Documents confirmed on one side whose counterpart is still a draft after seven days. */
	mismatches: number;
}

// ------------------------------------------------------------------ setup assistant

/** A record the apply of a step creates or changes, as its preview shows it. */
export interface IOrganizationSetupPreviewItem {
	recordType: string;
	label: string;
	before?: unknown;
	after: unknown;
}

export interface IOrganizationSetupStepProposal {
	key: string;
	creates: IOrganizationSetupPreviewItem[];
	changes: IOrganizationSetupPreviewItem[];
	/** What the step writes when it is applied, as the step reads it back. */
	payload: Record<string, unknown>;
}

export interface IOrganizationSetupProposal {
	steps: IOrganizationSetupStepProposal[];
}

export interface IOrganizationSetupStepState {
	key: string;
	status: OrganizationSetupStepStatus;
	appliedAt?: Date | null;
	appliedByUserId?: ID | null;
	actorKind?: ActorTypeEnum | null;
	error?: string | null;
}

/** One session of the assistant: its answers, the proposal and the steps applied. */
export interface IOrganizationSetupRun extends IBasePerTenantAndOrganizationEntityModel {
	state: OrganizationSetupRunState;
	countryCode?: string | null;
	industryKey?: string | null;
	answers: Record<string, unknown>;
	proposal: IOrganizationSetupProposal | null;
	steps: IOrganizationSetupStepState[];
	actorKind: ActorTypeEnum;
	startedByUserId?: ID | null;
}

/** What a step is asked to propose from. */
export interface IOrganizationSetupContext {
	scope: IOrganizationStructureScope;
	countryCode: string | null;
	industryKey: string | null;
	answers: Record<string, unknown>;
}

export interface IOrganizationSetupStepApplyResult {
	status: OrganizationSetupStepStatus;
	/** True when nothing was written. */
	preview: boolean;
	created: IOrganizationSetupPreviewItem[];
	changed: IOrganizationSetupPreviewItem[];
}

/** A step another feature adds to the assistant. Applying a step twice writes it once. */
export interface IOrganizationSetupStepContribution {
	key: string;
	order: number;
	labelKey: string;
	/** The key of the screen that edits the step's proposal. */
	component?: string;
	status(scope: IOrganizationStructureScope): Promise<OrganizationSetupStepStatus>;
	propose(context: IOrganizationSetupContext): Promise<IOrganizationSetupStepProposal>;
	apply(
		scope: IOrganizationStructureScope,
		proposal: IOrganizationSetupStepProposal,
		options: { preview: boolean }
	): Promise<IOrganizationSetupStepApplyResult>;
}

/** What a template or a copy of another organization's setup carries; never transactions. */
export interface IOrganizationSetupTemplateContent {
	departments: string[];
	defaults: Record<string, unknown>;
	/** The feature codes switched on. */
	featureCodes: string[];
	sharingDefaults: Record<string, SharingDefaultMode>;
	/** What contributed steps keep, by step key. */
	steps: Record<string, Record<string, unknown>>;
}

/** An industry template; a tenant template has no organization. */
export interface IOrganizationSetupTemplate extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	name: string;
	industryKey?: string | null;
	countryCode?: string | null;
	content: IOrganizationSetupTemplateContent;
	sourceOrganizationId?: ID | null;
}

// ------------------------------------------------------------------ data runs

export interface IOrganizationDataRunOptions {
	/** Record types left out; the dependents a choice needs are added back and listed. */
	excludeRecordTypes?: string[];
	/** Record types kept, all others left out. */
	onlyRecordTypes?: string[];
	demoSize?: DemoDataSize;
	/** The same seed generates the same sample data. */
	seed?: number;
	/** The months of transactions a sandbox copy takes; none takes no transactions. */
	sandboxMonths?: number | null;
	/** Resets the numbering counters of the organization, never those of a gap-free series. */
	resetCounters?: boolean;
	/** The name of a new demo or sandbox organization. */
	organizationName?: string;
}

/** One record type of a dry run. */
export interface IOrganizationDataRunTypeReport {
	recordType: string;
	category: DataHandlerCategory;
	count: number;
	samples: Array<Record<string, unknown>>;
	/** The record types that must go with this one. */
	dependents: string[];
	/** Why the owning feature protects the type; a protected type is refused or must be left out. */
	protectedReason?: string | null;
	blockingReasons: string[];
}

/** What a dry run found. Its hash is sent back with the confirmation. */
export interface IOrganizationDataRunReport {
	recordTypes: IOrganizationDataRunTypeReport[];
	/** Organization-scoped tables no handler covers: a deletion is refused while one is not left out. */
	unhandledRecordTypes: string[];
	/** Dependents added back to the choice. */
	addedDependents: string[];
	blocked: boolean;
}

/**
 * The record of a data run beside its core operation: the dry run and its hash, the confirmation and the archive.
 * The run's state, steps and progress are the operation's.
 */
export interface IOrganizationDataRun extends IBasePerTenantAndOrganizationEntityModel {
	kind: DataRunKind;
	targetOrganizationId: ID;
	sourceOrganizationId?: ID | null;
	options: IOrganizationDataRunOptions;
	report: IOrganizationDataRunReport | null;
	planHash: string | null;
	/** Set when the run is confirmed. */
	operationId?: ID | null;
	requestedByUserId?: ID | null;
	/** Database time; a deletion takes the records created up to it. */
	confirmedAt?: Date | null;
	actorKind: ActorTypeEnum;
	archiveFileId?: ID | null;
	archiveExpiresAt?: Date | null;
}

export interface IOrganizationDataRunRequest {
	kind: DataRunKind;
	targetOrganizationId: ID;
	sourceOrganizationId?: ID | null;
	options?: IOrganizationDataRunOptions;
	dryRun: boolean;
}

/** Confirms a dry run. Refused with `409` when the plan changed since the dry run. */
export interface IOrganizationDataRunConfirmInput {
	planHash: string;
	/** The organization's name, typed by the person. */
	typedName: string;
	/** A fresh two-factor code, for a person who signs in with one. */
	otp?: string;
}

/** What a run did to one record type. */
export interface IOrganizationDataRunTypeOutcome {
	recordType: string;
	/** What the dry run counted. */
	counted: number;
	processed: number;
	/** Records created after the confirmation, kept. */
	createdAfterConfirmation: number;
	error?: string | null;
}

/** A data run with its operation and what it did so far. */
export interface IOrganizationDataRunView {
	run: IOrganizationDataRun;
	operation: IOperation | null;
	outcome: IOrganizationDataRunTypeOutcome[];
}

/** A slice of one record type of an organization, in key order. */
export interface IOrganizationDataSlice extends IOrganizationStructureScope {
	/** The last key of the previous slice; none for the first. */
	afterId: ID | null;
	limit: number;
	/** For a deletion: only records created at or before it. */
	createdUpTo?: Date | null;
}

export interface IOrganizationDataSliceResult {
	processed: number;
	lastId: ID | null;
	done: boolean;
}

/** Writes the rows of a record type to a run's archive. */
export interface IOrganizationArchiveWriter {
	write(recordType: string, rows: Array<Record<string, unknown>>): Promise<void>;
}

/** A personal field of a record type and what a sandbox copy replaces it with. */
export interface IOrganizationAnonymizationRule {
	field: string;
	replaceWith: AnonymizationReplacement;
}

/**
 * The organization data of one record type, contributed by the feature that owns it. Core record types are
 * derived from the factory-reset order; demo samples come from the plugin's organization seed hook and copies from
 * export and import, so a handler adds only counts, archive rows, deletion and anonymization rules.
 */
export interface IOrganizationDataHandler<TManager = unknown> {
	recordType: string;
	labelKey?: string;
	category: DataHandlerCategory;
	/** The record types deleted before this one. */
	dependsOn: string[];
	/** Why the type is protected for the organization, or nothing. */
	protected?(scope: IOrganizationStructureScope): Promise<string | undefined>;
	count(scope: IOrganizationStructureScope, createdUpTo?: Date | null): Promise<number>;
	export(slice: IOrganizationDataSlice, writer: IOrganizationArchiveWriter): Promise<IOrganizationDataSliceResult>;
	delete(manager: TManager, slice: IOrganizationDataSlice): Promise<IOrganizationDataSliceResult>;
	/** Recalculates what the owner derives from the deleted records (stock levels, balances, counters). */
	afterDelete?(scope: IOrganizationStructureScope): Promise<void>;
	anonymize?: IOrganizationAnonymizationRule[];
}

// ------------------------------------------------------------------ overview

export interface IOrganizationSalesMonth {
	/** `YYYY-MM`. */
	month: string;
	achieved: DecimalString;
	target: DecimalString | null;
}

/** This year's confirmed documents of one type. */
export interface IOrganizationDocumentTotal {
	documentType: string;
	count: number;
	total: DecimalString;
}

export interface IOrganizationOverview {
	organizationId: ID;
	currency: CurrencyCode;
	currentMonth: IOrganizationSalesMonth;
	/** The last twelve months, oldest first. */
	months: IOrganizationSalesMonth[];
	documents: IOrganizationDocumentTotal[];
	memberCount: number;
	employeeCount: number;
	/** For a group: its descendants combined, in the group's currency. */
	combined?: Omit<IOrganizationOverview, 'combined'> | null;
}

/** The monthly sales target, kept as a goal of the organization in its currency. */
export interface IOrganizationSalesTargetInput {
	monthlyTarget: DecimalString;
}

// ------------------------------------------------------------------ shareholder register

/** A class of shares; `isActive` is its on and off switch. */
export interface IShareClass extends IBasePerTenantAndOrganizationEntityModel {
	code: string;
	name: string;
	nominalValue: DecimalString;
	currency: CurrencyCode;
	votesPerShare: DecimalString;
	/** None leaves issues unlimited. */
	authorizedCount?: number | null;
	issuedCount: number;
}

export interface IShareholder extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the organization. */
	holderNumber: string;
	holderKind: ShareholderKind;
	name: string;
	contactId?: ID | null;
	organizationContactId?: ID | null;
	/** The organization of the tenant that holds the shares, for `ORGANIZATION`. */
	holderOrganizationId?: ID | null;
	taxId?: string | null;
	version: number;
}

/** Share numbers `from` to `to`, both included. */
export interface IShareNumberRange {
	from: number;
	to: number;
}

/**
 * A share transaction: a business document with a number, a lifecycle and history. An issue has no seller and a
 * buy-back no buyer: the organization is the other side.
 */
export interface IShareTransaction extends IBasePerTenantAndOrganizationEntityModel {
	number?: string | null;
	kind: ShareTransactionKind;
	state: ShareTransactionState;
	transactionDate: string;
	shareClassId: ID;
	fromShareholderId?: ID | null;
	toShareholderId?: ID | null;
	/** The number of shares the ranges hold. */
	count: number;
	ranges: IShareNumberRange[];
	pricePerShare: DecimalString;
	/** Always count × price per share. */
	amount: DecimalString;
	currency: CurrencyCode;
	notes?: string | null;
	version: number;
}

/** Numbers of a class held from a transaction until a later one releases them. */
export interface IShareHoldingRange extends IBasePerTenantAndOrganizationEntityModel {
	shareClassId: ID;
	/** None while the organization holds the numbers itself. */
	shareholderId?: ID | null;
	fromNumber: number;
	toNumber: number;
	acquiredByTransactionId: ID;
	acquiredOn: string;
	releasedByTransactionId?: ID | null;
	releasedOn?: string | null;
}

/** What a holder holds of a class at a date. */
export interface IShareHolding {
	shareholderId: ID;
	shareClassId: ID;
	count: number;
	ranges: IShareNumberRange[];
	percentOfIssued: DecimalString;
	percentOfVotes: DecimalString;
}

export interface IShareHoldingsReportQuery {
	organizationId: ID;
	asOf: string;
	shareClassId?: ID;
}

export interface IShareHoldingsReport {
	asOf: string;
	holdings: IShareHolding[];
}

export interface IShareMovementsReportQuery {
	organizationId: ID;
	from: string;
	to: string;
	shareholderId?: ID;
	shareClassId?: ID;
}

/** One movement of a holder's shares of a class, with the balance after it. */
export interface IShareMovement {
	transactionId: ID;
	number: string | null;
	kind: ShareTransactionKind;
	transactionDate: string;
	shareClassId: ID;
	shareholderId: ID;
	/** The other side; none when it is the organization. */
	counterpartShareholderId: ID | null;
	/** Positive when the holder receives shares. */
	change: number;
	balance: number;
}

export interface IShareMovementsReport {
	from: string;
	to: string;
	movements: IShareMovement[];
}

/** The amounts a confirmed share transaction posts, through its document event. */
export interface IShareTransactionPostingAmounts {
	/** Count × nominal value. */
	shareCapital: DecimalString;
	/** Above the nominal value. */
	sharePremium: DecimalString;
	consideration: DecimalString;
	treasuryShares: DecimalString;
	currency: CurrencyCode;
}

// ------------------------------------------------------------------ events

/** The events organization structure appends to the event outbox. */
export const ORGANIZATION_STRUCTURE_EVENT_NAMES = {
	TREE_CHANGED: 'organization_structure.tree.changed',
	PROFILE_CHANGED: 'organization_structure.profile.changed',
	COUNTRY_CHANGED: 'organization_structure.country.changed',
	DEFAULT_CHANGED: 'organization_structure.default.changed',
	SHARE_CHANGED: 'organization_structure.share.changed',
	RELATIONSHIP_CHANGED: 'organization_structure.relationship.changed',
	SETUP_STEP_APPLIED: 'organization_structure.setup.step_applied',
	SANDBOX_EXPIRING: 'organization_structure.sandbox.expiring',
	SANDBOX_EXPIRED: 'organization_structure.sandbox.expired',
	HOLDING_CHANGED: 'share_register.holding.changed'
} as const;

export type OrganizationStructureEventName =
	(typeof ORGANIZATION_STRUCTURE_EVENT_NAMES)[keyof typeof ORGANIZATION_STRUCTURE_EVENT_NAMES];

export interface IOrganizationTreeChangedEvent {
	organizationId: ID;
	parentBefore: ID | null;
	parentAfter: ID | null;
	ownership: IOrganizationOwnership | null;
}

export interface IOrganizationProfileChangedEvent {
	organizationId: ID;
	before: Partial<IOrganizationProfile>;
	after: Partial<IOrganizationProfile>;
}

/** Published wherever the country of the organization's contact address is set or changed. */
export interface IOrganizationCountryChangedEvent {
	organizationId: ID;
	before: string | null;
	after: string | null;
}

export interface IOrganizationDefaultChangedEvent {
	key: string;
	/** None for a tenant-wide value. */
	organizationId?: ID | null;
	scope: OrganizationDefaultScope;
	enforced: boolean;
}

export interface IOrganizationShareChangedEvent {
	recordType: string;
	recordId: ID;
	added: ID[];
	removed: ID[];
}

export interface IOrganizationRelationshipChangedEvent {
	relationshipId: ID;
	organizationId: ID;
	counterpartOrganizationId: ID;
	isActive: boolean;
}

export interface IOrganizationSetupStepAppliedEvent {
	runId: ID;
	step: string;
	actorKind: ActorTypeEnum;
}

export interface IOrganizationSandboxEvent {
	organizationId: ID;
	sourceOrganizationId: ID;
	expiresAt: Date | string;
}

export interface IShareHoldingChangedEvent {
	shareClassId: ID;
	/** The holders whose holdings changed. */
	holders: ID[];
}

/** The payload of each organization structure event. */
export interface IOrganizationStructureEventPayloads {
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.TREE_CHANGED]: IOrganizationTreeChangedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.PROFILE_CHANGED]: IOrganizationProfileChangedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.COUNTRY_CHANGED]: IOrganizationCountryChangedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.DEFAULT_CHANGED]: IOrganizationDefaultChangedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.SHARE_CHANGED]: IOrganizationShareChangedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.RELATIONSHIP_CHANGED]: IOrganizationRelationshipChangedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.SETUP_STEP_APPLIED]: IOrganizationSetupStepAppliedEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.SANDBOX_EXPIRING]: IOrganizationSandboxEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.SANDBOX_EXPIRED]: IOrganizationSandboxEvent;
	[ORGANIZATION_STRUCTURE_EVENT_NAMES.HOLDING_CHANGED]: IShareHoldingChangedEvent;
}
