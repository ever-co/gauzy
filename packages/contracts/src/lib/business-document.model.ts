import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IRecurrenceRule, RecurrenceCatchUp, RecurrenceHolidayPolicy } from './recurrence.model';
import { IAllocatedNumber } from './sequence.model';

/**
 * The lifecycle every registered document shares. The owner keeps its own status beside it
 * (`ownerStatus`), so an order stays `PLACED` or `COMPLETED` for its own screens.
 */
export enum BusinessDocumentState {
	DRAFT = 'DRAFT',
	CONFIRMED = 'CONFIRMED',
	CANCELLED = 'CANCELLED',
	/** Replaced by a newer version: a confirmed amendment or an applied change set. */
	AMENDED = 'AMENDED',
	/** The remaining work was stopped; what was delivered or billed stays. */
	CLOSED = 'CLOSED'
}

export enum BusinessDocumentLineState {
	OPEN = 'OPEN',
	COMPLETED = 'COMPLETED',
	CLOSED = 'CLOSED'
}

/** How a target document was created from its source. */
export enum DocumentLinkKind {
	QUOTES = 'QUOTES',
	FULFILS = 'FULFILS',
	RECEIVES = 'RECEIVES',
	BILLS = 'BILLS',
	RETURNS = 'RETURNS',
	REQUESTS = 'REQUESTS',
	CALLS_OFF = 'CALLS_OFF',
	PAYS = 'PAYS',
	COPIES = 'COPIES',
	RECURS = 'RECURS',
	AMENDS = 'AMENDS',
	COUNTERPART = 'COUNTERPART'
}

export enum DocumentLinkState {
	/** The target is still a draft: nothing is rolled up yet. */
	PENDING = 'PENDING',
	ACTIVE = 'ACTIVE',
	/** The target was cancelled and gave its quantities back to the source. */
	RELEASED = 'RELEASED'
}

/** A quantity or amount of a source line that its confirmed targets accumulate. */
export enum DocumentRollUp {
	ORDERED = 'ORDERED',
	REQUESTED = 'REQUESTED',
	DELIVERED = 'DELIVERED',
	RECEIVED = 'RECEIVED',
	BILLED = 'BILLED',
	RETURNED = 'RETURNED',
	PICKED = 'PICKED',
	PACKED = 'PACKED',
	INSTALLED = 'INSTALLED',
	PAID = 'PAID'
}

/** The engines an effects preview asks. */
export enum DocumentEffectArea {
	LEDGER = 'LEDGER',
	STOCK = 'STOCK',
	TAX = 'TAX',
	OPEN_ITEMS = 'OPEN_ITEMS',
	COMMITMENTS = 'COMMITMENTS'
}

/** The stages of the totals pipeline, in the order it runs them. */
export enum TotalsStage {
	LINES = 'LINES',
	PRICING = 'PRICING',
	DOCUMENT_DISCOUNT = 'DOCUMENT_DISCOUNT',
	TAXES = 'TAXES',
	CHARGES = 'CHARGES',
	ROUNDING = 'ROUNDING',
	TOTALS = 'TOTALS'
}

export enum DocumentAction {
	CONFIRM = 'CONFIRM',
	CANCEL = 'CANCEL',
	HOLD = 'HOLD',
	RELEASE = 'RELEASE',
	CLOSE = 'CLOSE',
	REOPEN = 'REOPEN',
	AMEND = 'AMEND',
	CHANGE_SET = 'CHANGE_SET',
	DELETE = 'DELETE'
}

/** The core operation types the engine registers for background actions and bulk runs. */
export enum BusinessDocumentOperationType {
	CONFIRM = 'BUSINESS_DOCUMENT_CONFIRM',
	CANCEL = 'BUSINESS_DOCUMENT_CANCEL',
	CANCEL_CHAIN = 'BUSINESS_DOCUMENT_CANCEL_CHAIN',
	BULK = 'BUSINESS_DOCUMENT_BULK'
}

export enum DocumentFindingSeverity {
	/** The action is refused and nothing is written. */
	BLOCK = 'BLOCK',
	WARN = 'WARN'
}

/** The codes the engine reports; owners and registered checks add their own. */
export enum DocumentFindingCode {
	DOCUMENT_CONFIRMED = 'DOCUMENT_CONFIRMED',
	DOCUMENT_VERSION_STALE = 'DOCUMENT_VERSION_STALE',
	DOCUMENT_SOURCE_NOT_OPEN = 'DOCUMENT_SOURCE_NOT_OPEN',
	DOCUMENT_SOURCE_ON_HOLD = 'DOCUMENT_SOURCE_ON_HOLD',
	DOCUMENT_TOLERANCE_EXCEEDED = 'DOCUMENT_TOLERANCE_EXCEEDED',
	DOCUMENT_RETURN_EXCEEDS = 'DOCUMENT_RETURN_EXCEEDS',
	DOCUMENT_RETURN_PRICE = 'DOCUMENT_RETURN_PRICE',
	DOCUMENT_PARTY_MISMATCH = 'DOCUMENT_PARTY_MISMATCH',
	DOCUMENT_CURRENCY_MISMATCH = 'DOCUMENT_CURRENCY_MISMATCH',
	DOCUMENT_PRICE_TOLERANCE = 'DOCUMENT_PRICE_TOLERANCE',
	DOCUMENT_DATE_BEFORE_SOURCE = 'DOCUMENT_DATE_BEFORE_SOURCE',
	DOCUMENT_WHOLE_UNIT = 'DOCUMENT_WHOLE_UNIT',
	DOCUMENT_HAS_CONFIRMED_DEPENDENTS = 'DOCUMENT_HAS_CONFIRMED_DEPENDENTS',
	DOCUMENT_CHANGE_SET_OPEN = 'DOCUMENT_CHANGE_SET_OPEN',
	DOCUMENT_CHANGE_BELOW_ROLLED = 'DOCUMENT_CHANGE_BELOW_ROLLED',
	NUMBER_SERIES_MISSING = 'NUMBER_SERIES_MISSING',
	NUMBER_CHRONOLOGY = 'NUMBER_CHRONOLOGY',
	NUMBER_DUPLICATE = 'NUMBER_DUPLICATE',
	PREVIEW_TOKEN_REQUIRED = 'PREVIEW_TOKEN_REQUIRED',
	PREVIEW_TOKEN_STALE = 'PREVIEW_TOKEN_STALE'
}

/** Who took an action; an agent always acts through a user or a service account. */
export enum DocumentActorKind {
	USER = 'USER',
	AGENT = 'AGENT',
	SYSTEM = 'SYSTEM'
}

/** When a document takes its number. */
export enum DocumentNumberOn {
	CREATE = 'CREATE',
	CONFIRM = 'CONFIRM'
}

/** Where a document's number comes from. */
export enum DocumentNaming {
	SERIES = 'SERIES',
	/** A code the user types, unique per organization (items, lots, parties). */
	FIELD = 'FIELD',
	/** The user picks the series on each document. */
	PROMPT = 'PROMPT'
}

/** The date the date tokens of a pattern are read from. */
export enum NumberingDateBasis {
	DOCUMENT_DATE = 'DOCUMENT_DATE',
	CONFIRMED_AT = 'CONFIRMED_AT'
}

export enum AmendmentNaming {
	/** The original number with `-1`, `-2`, ... */
	SUFFIX = 'SUFFIX',
	FRESH = 'FRESH'
}

export enum NumberRecordState {
	RESERVED = 'RESERVED',
	USED = 'USED',
	VOIDED = 'VOIDED'
}

export enum ToleranceSubjectType {
	ORGANIZATION = 'ORGANIZATION',
	ITEM_GROUP = 'ITEM_GROUP',
	ITEM = 'ITEM',
	PARTY = 'PARTY'
}

/** Whether a source's roll-up is held to a tolerance; picking against reservations is exempt. */
export enum DocumentToleranceMode {
	APPLY = 'APPLY',
	EXEMPT = 'EXEMPT'
}

/** Whether a target may be created from several sources at once. */
export enum DocumentMergePolicy {
	NEVER = 'NEVER',
	BY_PARTY_CURRENCY = 'BY_PARTY_CURRENCY'
}

/** What a document created from another copies from it. */
export enum DocumentCopyPart {
	TERMS = 'TERMS',
	NOTES = 'NOTES',
	REFERENCES = 'REFERENCES',
	ATTACHMENTS = 'ATTACHMENTS'
}

export enum ChangeSetState {
	DRAFT = 'DRAFT',
	SUBMITTED = 'SUBMITTED',
	APPROVED = 'APPROVED',
	APPLIED = 'APPLIED',
	REJECTED = 'REJECTED',
	WITHDRAWN = 'WITHDRAWN',
	EXPIRED = 'EXPIRED',
	FAILED = 'FAILED'
}

/** Who keeps a type's change records: the engine, or the owner's own mechanism (orders: order changes). */
export enum ChangeSetStore {
	ENGINE = 'ENGINE',
	OWNER = 'OWNER'
}

export enum ChangeSetFieldKind {
	/** Applied at once, recorded in the history, with no new version (notes, tags). */
	FREE = 'FREE',
	CONTROLLED = 'CONTROLLED'
}

/** When a change set waits for approval; ignored for a type whose approvals the approval feature decides. */
export enum ChangeSetApproval {
	NEVER = 'NEVER',
	ALWAYS = 'ALWAYS',
	ABOVE_THRESHOLD = 'ABOVE_THRESHOLD'
}

/** How a check the organization turned on answers. */
export enum DocumentPolicyCheck {
	WARN = 'WARN',
	REFUSE = 'REFUSE'
}

/** What a recurrence occurrence or a bulk run creates. */
export enum DocumentCreationMode {
	DRAFT = 'DRAFT',
	CONFIRM = 'CONFIRM',
	/** Confirmed and sent to the party through the owner's existing email. */
	CONFIRM_SEND = 'CONFIRM_SEND'
}

export enum DocumentRecurrenceState {
	ACTIVE = 'ACTIVE',
	PAUSED = 'PAUSED',
	ENDED = 'ENDED'
}

export enum DocumentRecurrenceRunOutcome {
	CREATED = 'CREATED',
	CONFIRMED = 'CONFIRMED',
	SENT = 'SENT',
	SKIPPED = 'SKIPPED',
	PAUSED = 'PAUSED',
	/** A missed date the catch-up policy recorded without a document. */
	CAUGHT_UP = 'CAUGHT_UP',
	FAILED = 'FAILED'
}

export enum BulkItemStatus {
	PENDING = 'PENDING',
	RUNNING = 'RUNNING',
	CREATED = 'CREATED',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED',
	/** Left untouched because the run was cancelled first. */
	NOT_PROCESSED = 'NOT_PROCESSED'
}

export enum BulkRunGrouping {
	ONE_PER_SOURCE = 'ONE_PER_SOURCE',
	BY_PARTY_CURRENCY = 'BY_PARTY_CURRENCY'
}

export enum DependentDraftAction {
	UNLINK = 'UNLINK',
	DELETE = 'DELETE'
}

/** Runs a confirmation or a cancellation in the background always, or above a number of lines. */
export type DocumentBackgroundRule = 'ALWAYS' | { aboveLines: number };

/* -------------------------------------------------------------------------------------------------
 * References and findings
 * ---------------------------------------------------------------------------------------------- */

/** A document as its owner knows it: the registered type and the owner's own id. */
export interface IDocumentRef {
	type: string;
	id: ID;
	organizationId: ID;
	tenantId?: ID;
}

export interface IDocumentLineRef {
	document: IDocumentRef;
	/** The owner's line id. */
	lineId: ID;
}

export interface IDocumentParty {
	/** `CONTACT`, `VENDOR`, `EMPLOYEE` or a type an owner adds. */
	type: string;
	id: ID;
}

export interface IDocumentUserActor {
	kind: DocumentActorKind.USER;
	userId: ID;
}

/** An agent acting through a user or service account, which the action is recorded against. */
export interface IDocumentAgentActor {
	kind: DocumentActorKind.AGENT;
	userId: ID;
}

/** The platform acting on its own, for a schedule or a consumer: no account. */
export interface IDocumentSystemActor {
	kind: DocumentActorKind.SYSTEM;
	userId?: never;
}

export type IDocumentActor = IDocumentUserActor | IDocumentAgentActor | IDocumentSystemActor;

export interface IDocumentFinding {
	/** A `DocumentFindingCode`, or a code of the owner or check that raised it. */
	code: string;
	severity: DocumentFindingSeverity;
	/** The owner, check or engine part that raised it. */
	source: string;
	lineId?: ID;
	message: string;
	details?: JsonData;
}

/* -------------------------------------------------------------------------------------------------
 * Registration
 * ---------------------------------------------------------------------------------------------- */

export interface IDocumentTypePermissions {
	view: string;
	create: string;
	confirm: string;
	cancel?: string;
	amend?: string;
	close?: string;
}

export interface IDocumentNumberingDefaults {
	/** The core sequence keys of the type's series are `<seriesKeyBase>@<resolved prefix>`. */
	seriesKeyBase: string;
	defaultPattern: string;
	numberOn: DocumentNumberOn;
	naming: DocumentNaming;
	gapFreeAllowed: boolean;
}

/** An owner status shown on top of the shared lifecycle. */
export interface IDocumentTypeState {
	key: string;
	labelKey: string;
	lifecycle: BusinessDocumentState;
}

export interface IDocumentSourceChecks {
	sameParty?: boolean;
	sameCurrency?: boolean;
	priceTolerance?: boolean;
	notBeforeSource?: boolean;
}

/** A type the registered type can be created from. */
export interface IDocumentTypeSource {
	from: string;
	kind: DocumentLinkKind;
	rollUp?: DocumentRollUp;
	lineLevel: boolean;
	tolerance?: DocumentToleranceMode;
	merge?: DocumentMergePolicy;
	/** Offered as a bulk conversion. */
	bulk?: boolean;
	copy?: DocumentCopyPart[];
	checks?: IDocumentSourceChecks;
}

export interface IDocumentTypeReturns {
	/** The types this type returns. */
	of: string[];
	/** Whether a return without an original is allowed. */
	standalone: boolean;
}

export interface IChangeSetFieldDeclaration {
	path: string;
	labelKey: string;
	kind: ChangeSetFieldKind;
	/** A change to it corrects the ledger. */
	accounting?: boolean;
}

export interface IDocumentTypeChangeSet {
	fields: IChangeSetFieldDeclaration[];
	lineFields: string[];
	addLines: boolean;
	removeLines: boolean;
	store?: ChangeSetStore;
}

/** A link kind the owner stores in its own table (order billing lines: `order_line_invoice`). */
export interface IDocumentLinkStore {
	from: string;
	kind: DocumentLinkKind;
}

export interface IDocumentTypeTotals {
	stages: TotalsStage[];
}

export interface IDocumentTypeRecurrence {
	/** The dates each occurrence shifts by the elapsed periods. */
	dateFields: string[];
	/** Service periods, as pairs of the fields that start and end them. */
	periodFields?: [from: string, to: string][];
}

export interface IDocumentTypeBackground {
	confirm?: DocumentBackgroundRule;
	cancel?: DocumentBackgroundRule;
}

/** What a feature declares once at start-up to have its document type handled by the engine. */
export interface IBusinessDocumentTypeRegistration<TManager = unknown> {
	/** The `<type>` of `document.<type>.<verb>`. */
	type: string;
	/** The owning package. */
	owner: string;
	/**
	 * A type that existed before the engine: every rule the engine adds beyond the owner's own is an
	 * organization policy, off by default.
	 */
	preexisting?: boolean;
	labelKey: string;
	/** UI route template, for example `/pages/sales/orders/:id`. */
	route: string;
	permissions: IDocumentTypePermissions;
	numbering: IDocumentNumberingDefaults;
	states?: IDocumentTypeState[];
	partyTypes?: string[];
	hasLines: boolean;
	/** Documents of the type post to the ledger, so a period close checks their drafts. */
	postingType?: boolean;
	sources?: IDocumentTypeSource[];
	returns?: IDocumentTypeReturns;
	changeSet?: IDocumentTypeChangeSet;
	linkStores?: IDocumentLinkStore[];
	amendable: boolean;
	closable: boolean;
	holdable: boolean;
	totals?: IDocumentTypeTotals;
	effects?: DocumentEffectArea[];
	recurrence?: IDocumentTypeRecurrence;
	/** The type a confirmed document of this type creates in the party's organization. */
	counterpart?: { type: string };
	background?: IDocumentTypeBackground;
	/** Fields beyond links that name a source, read by the dependent-draft lookup. */
	referenceFields?: string[];
	adapter: IBusinessDocumentAdapter<TManager>;
}

/* -------------------------------------------------------------------------------------------------
 * What the owner hands the engine
 * ---------------------------------------------------------------------------------------------- */

export interface IBusinessDocumentLineSnapshot {
	/** The owner's line id. */
	sourceLineId: ID;
	lineNo: number;
	itemId?: ID;
	variantId?: ID;
	description?: string;
	quantity?: DecimalString;
	unitCode?: string;
	isWholeUnit?: boolean;
	unitPrice?: DecimalString;
	netAmount?: DecimalString;
	orgNetAmount?: DecimalString;
}

/** The owner's document as the engine reads it: header, lines, party, dates and totals inputs. */
export interface IBusinessDocumentSnapshot {
	ref: IDocumentRef;
	number?: string;
	ownerStatus?: string;
	version: number;
	title?: string;
	party?: IDocumentParty;
	documentDate: string;
	postingDate?: string;
	currency?: CurrencyCode;
	rate?: DecimalString;
	netAmount?: DecimalString;
	taxAmount?: DecimalString;
	grandTotal?: DecimalString;
	orgGrandTotal?: DecimalString;
	lines: IBusinessDocumentLineSnapshot[];
	data?: JsonData;
}

/** Per roll-up, the share of the source already covered, as a percentage string. */
export type IDocumentProgress = Partial<Record<DocumentRollUp, DecimalString>>;

/** What the engine asks the owner to write on its own document. */
export interface IDocumentApplyInput {
	state: BusinessDocumentState;
	version: number;
	number?: string;
	totals?: ITotalsSnapshot;
	progress?: IDocumentProgress;
}

export interface IDocumentActionResult {
	document: IBusinessDocument;
	number?: string;
	version: number;
	findings: IDocumentFinding[];
	warnings: IDocumentFinding[];
	eventId?: ID;
}

/** A link the engine is asked to record from a source line to a target line. */
export interface ILinkRequest {
	kind: DocumentLinkKind;
	source: IDocumentRef;
	sourceLineId?: ID;
	target: IDocumentRef;
	targetLineId?: ID;
	quantity?: DecimalString;
	amount?: DecimalString;
	currency?: CurrencyCode;
}

export interface ICreateFromRequest {
	targetType: string;
	sources: IDocumentRef[];
	kind: DocumentLinkKind;
	confirm?: boolean;
	actor: IDocumentActor;
	data?: JsonData;
}

export interface ICopyOptions {
	/** The day each declared date field moves to, by field. */
	dates?: Record<string, string>;
	kind: DocumentLinkKind;
	/** Closed lines are reopened on the copy, so an amendment starts with every line open. */
	reopenLines?: boolean;
	actor: IDocumentActor;
}

export interface IChangeSetLineChange {
	/** Absent for a line the change set adds. */
	sourceLineId?: ID;
	remove?: boolean;
	values: Record<string, unknown>;
}

export interface IChangeSetChanges {
	fields: Record<string, unknown>;
	lines?: IChangeSetLineChange[];
}

/** The owner's own change record that stands for a change set (orders: the order change). */
export interface IOwnerChangeRef {
	id: ID;
	type: string;
}

/** One allowance the owner holds (a delivery's own allowance, the supplier's term for the item). */
export interface IToleranceLevel {
	subjectType: ToleranceSubjectType;
	subjectId?: ID;
	source: string;
	overPercent?: DecimalString;
	overQuantity?: DecimalString;
	underPercent?: DecimalString;
	underQuantity?: DecimalString;
}

/**
 * Starts the `entity` of the activity rows that hold a document's history: `document.<type>`, as its events are named.
 * The history is read under the view permission of the document's type, so the general activity log, which checks no
 * permission, leaves these rows out.
 */
export const DOCUMENT_HISTORY_ENTITY_PREFIX = 'document.';

export interface IDocumentHistoryEntry {
	at: string;
	actor: IDocumentActor;
	action: string;
	version?: number;
	reason?: string;
	changeSetId?: ID;
	data?: JsonData;
}

export interface IIndexPage {
	snapshots: IBusinessDocumentSnapshot[];
	links: ILinkRequest[];
	/** Absent on the last page. */
	cursor?: string;
}

export interface IDocumentEventData {
	data?: JsonData;
	/** The facts the posting engines read. */
	posting?: JsonData;
}

/** What an owner implements; every call that takes a manager joins the caller's transaction. */
export interface IBusinessDocumentAdapter<TManager = unknown> {
	snapshot(manager: TManager, ref: IDocumentRef): Promise<IBusinessDocumentSnapshot>;
	apply(manager: TManager, ref: IDocumentRef, input: IDocumentApplyInput): Promise<void>;
	perform(
		manager: TManager,
		action: DocumentAction,
		ref: IDocumentRef,
		input: Record<string, unknown>
	): Promise<IDocumentActionResult>;
	check?(manager: TManager, ref: IDocumentRef, action: DocumentAction): Promise<IDocumentFinding[]>;
	createFrom?(manager: TManager, request: ICreateFromRequest): Promise<IDocumentRef>;
	copy?(manager: TManager, ref: IDocumentRef, options: ICopyOptions): Promise<IDocumentRef>;
	applyChangeSet?(manager: TManager, ref: IDocumentRef, changes: IChangeSetChanges): Promise<void>;
	proposeChangeSet?(
		manager: TManager,
		ref: IDocumentRef,
		changes: IChangeSetChanges,
		reason: string
	): Promise<IOwnerChangeRef>;
	link?(manager: TManager, link: ILinkRequest): Promise<{ ownerLinkId: ID }>;
	toleranceLevels?(manager: TManager, line: IDocumentLineRef, rollUp: DocumentRollUp): Promise<IToleranceLevel[]>;
	totalsStage?(manager: TManager, stage: TotalsStage, input: ITotalsInput): Promise<ITotalsStageResult | null>;
	history?(ref: IDocumentRef): Promise<IDocumentHistoryEntry[]>;
	canCloseLine?(manager: TManager, line: IDocumentLineRef): Promise<IDocumentFinding | null>;
	eventData?(manager: TManager, ref: IDocumentRef, verb: string): Promise<IDocumentEventData>;
	deleteDraft?(manager: TManager, ref: IDocumentRef): Promise<void>;
	enumerate?(organizationId: ID, cursor?: string): Promise<IIndexPage>;
}

/* -------------------------------------------------------------------------------------------------
 * The engine facade
 * ---------------------------------------------------------------------------------------------- */

export interface IDocumentConfirmOptions {
	version: number;
	overrideReason?: string;
	previewToken?: string;
}

export interface IDocumentVersionedActionOptions {
	version: number;
	reason?: string;
}

export interface IDocumentCancelOptions {
	version: number;
	reason: string;
}

export interface IDocumentRemaining {
	base: DecimalString;
	rolled: DecimalString;
	remaining: DecimalString;
	allowedMax: DecimalString;
}

export interface IDocumentAllocateOptions {
	documentType: string;
	organizationId: ID;
	date: string;
	selector?: Record<string, unknown>;
}

export interface IDocumentRefSummary {
	ref: IDocumentRef;
	number?: string;
	state: BusinessDocumentState;
	documentDate: string;
}

/** The facade every owner's port token binds to. */
export interface IBusinessDocumentEngine<TManager = unknown> {
	register(registration: IBusinessDocumentTypeRegistration<TManager>): void;
	track(manager: TManager, snapshot: IBusinessDocumentSnapshot, links?: ILinkRequest[]): Promise<IBusinessDocument>;
	numberNow(manager: TManager, ref: IDocumentRef): Promise<IAllocatedNumber>;
	confirm(manager: TManager, ref: IDocumentRef, options: IDocumentConfirmOptions): Promise<IDocumentActionResult>;
	cancel(manager: TManager, ref: IDocumentRef, options: IDocumentCancelOptions): Promise<IDocumentActionResult>;
	hold(
		manager: TManager,
		ref: IDocumentRef,
		options: IDocumentVersionedActionOptions
	): Promise<IDocumentActionResult>;
	release(
		manager: TManager,
		ref: IDocumentRef,
		options: IDocumentVersionedActionOptions
	): Promise<IDocumentActionResult>;
	close(
		manager: TManager,
		ref: IDocumentRef,
		options: IDocumentVersionedActionOptions
	): Promise<IDocumentActionResult>;
	reopen(
		manager: TManager,
		ref: IDocumentRef,
		options: IDocumentVersionedActionOptions
	): Promise<IDocumentActionResult>;
	closeLines(manager: TManager, ref: IDocumentRef, lineIds: ID[], reason: string): Promise<IDocumentActionResult>;
	reopenLines(manager: TManager, ref: IDocumentRef, lineIds: ID[], reason: string): Promise<IDocumentActionResult>;
	remaining(line: IDocumentLineRef, rollUp: DocumentRollUp): Promise<IDocumentRemaining>;
	/**
	 * Pure: a preview and a confirmation share it. It knows no version; the engine sets the version when it freezes
	 * the result as the snapshot of the confirmed document.
	 */
	totals(input: ITotalsInput): Promise<ITotalsSummary>;
	preview(ref: IDocumentRef, action: DocumentAction, payload?: Record<string, unknown>): Promise<IDocumentEffects>;
	proposeChangeSet(
		manager: TManager,
		ref: IDocumentRef,
		changes: IChangeSetChanges,
		reason: string
	): Promise<IChangeSet>;
	applyChangeSet(manager: TManager, changeSetId: ID): Promise<IDocumentActionResult>;
	amend(manager: TManager, ref: IDocumentRef, options: IDocumentVersionedActionOptions): Promise<IDocumentRef>;
	dependents(ref: IDocumentRef, options?: { draftsOnly?: boolean }): Promise<IDocumentRefSummary[]>;
	flow(ref: IDocumentRef): Promise<IDocumentFlow>;
	allocate(manager: TManager, options: IDocumentAllocateOptions): Promise<IAllocatedNumber>;
}

/* -------------------------------------------------------------------------------------------------
 * The engine's records
 * ---------------------------------------------------------------------------------------------- */

/** The engine's index entry of one owner document. */
export interface IBusinessDocument extends IBasePerTenantAndOrganizationEntityModel {
	type: string;
	/** The owner's id. */
	sourceId: ID;
	number?: string;
	seriesId?: ID;
	state: BusinessDocumentState;
	ownerStatus?: string;
	version: number;
	/** The first document of the amendment chain; events of one chain share its partition. */
	rootId: ID;
	amendmentNo: number;
	amendedById?: ID;
	title?: string;
	partyType?: string;
	partyId?: ID;
	documentDate: string;
	postingDate?: string;
	currency?: CurrencyCode;
	rate?: DecimalString;
	netAmount?: DecimalString;
	taxAmount?: DecimalString;
	grandTotal?: DecimalString;
	orgGrandTotal?: DecimalString;
	isOnHold: boolean;
	holdReason?: string;
	progress?: IDocumentProgress;
	isOutOfDate: boolean;
	confirmedAt?: Date;
	confirmedByUserId?: ID;
	actorKind?: DocumentActorKind;
	cancelledAt?: Date;
	closedAt?: Date;
	lines?: IBusinessDocumentLine[];
}

export interface IBusinessDocumentLine extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	sourceLineId: ID;
	lineNo: number;
	itemId?: ID;
	variantId?: ID;
	description?: string;
	quantity?: DecimalString;
	unitCode?: string;
	isWholeUnit: boolean;
	unitPrice?: DecimalString;
	netAmount?: DecimalString;
	orgNetAmount?: DecimalString;
	state: BusinessDocumentLineState;
	completedWithinTolerance: boolean;
	closedAt?: Date;
	closedByUserId?: ID;
	closeReason?: string;
	amendedFromLineId?: ID;
	rollups?: IBusinessDocumentLineRollup[];
}

export interface IBusinessDocumentLineRollup extends IBasePerTenantAndOrganizationEntityModel {
	lineId: ID;
	rollUp: DocumentRollUp;
	quantity: DecimalString;
	amount: DecimalString;
	pendingQuantity: DecimalString;
}

export interface IDocumentLinkOverride {
	reason: string;
	userId: ID;
	excess?: DecimalString;
}

export interface IBusinessDocumentLink extends IBasePerTenantAndOrganizationEntityModel {
	kind: DocumentLinkKind;
	rollUp?: DocumentRollUp;
	sourceDocumentId: ID;
	sourceLineId?: ID;
	targetDocumentId: ID;
	targetLineId?: ID;
	quantity?: DecimalString;
	amount?: DecimalString;
	currency?: CurrencyCode;
	state: DocumentLinkState;
	override?: IDocumentLinkOverride;
	/** The owner's own link row, for example `order_line_invoice.id`. */
	ownerLinkId?: ID;
}

export interface INumberingSeries extends IBasePerTenantAndOrganizationEntityModel {
	documentType: string;
	name: string;
	pattern: string;
	/** Its counters are the core sequence rows keyed `<sequenceKeyBase>@<prefix>`. */
	sequenceKeyBase: string;
	isDefault: boolean;
	position: number;
	selector?: Record<string, unknown>;
	numberOn: DocumentNumberOn;
	dateBasis: NumberingDateBasis;
	isGapFree: boolean;
	isChronological: boolean;
	amendmentNaming: AmendmentNaming;
	validFrom?: string;
	validUntil?: string;
	lastNumberedDate?: string;
	lastNumberedDocumentId?: ID;
}

export interface INumberRecord extends IBasePerTenantAndOrganizationEntityModel {
	seriesId: ID;
	sequenceKey: string;
	value: number;
	number: string;
	documentId?: ID;
	state: NumberRecordState;
	documentDate?: string;
	allocatedAt: Date;
	allocatedByUserId?: ID;
	voidReason?: string;
	voidedByUserId?: ID;
	voidedAt?: Date;
}

export interface ITolerance extends IBasePerTenantAndOrganizationEntityModel {
	rollUp: DocumentRollUp;
	subjectType: ToleranceSubjectType;
	subjectId?: ID;
	overPercent?: DecimalString;
	overQuantity?: DecimalString;
	underPercent?: DecimalString;
	underQuantity?: DecimalString;
}

/**
 * The organization's policy for one type, kept in the settings store. For a preexisting type every rule is
 * off (or `WARN`) until set.
 */
export interface IDocumentTypePolicy {
	changeApproval?: ChangeSetApproval;
	approvalAmountThreshold?: DecimalString;
	approvalPercentThreshold?: DecimalString;
	changeSetExpiryDays?: number;
	lockConfirmed?: boolean;
	refuseCancelWithDependents?: boolean;
	refuseDelete?: boolean;
	requireNumberOverride?: boolean;
	refuseSourceState?: boolean;
	returnChecks?: boolean;
	mergeChecks?: boolean;
	createFromChecks?: DocumentPolicyCheck;
	backgroundRecalculation?: boolean;
}

/** `businessDocuments.typePolicies`: one policy per registered type. */
export type DocumentTypePolicies = Record<string, IDocumentTypePolicy>;

export interface IChangeSetFieldDiff {
	path: string;
	before: unknown;
	after: unknown;
}

export interface IChangeSetLineDiff {
	sourceLineId?: ID;
	change: 'ADDED' | 'REMOVED' | 'CHANGED';
	fields: IChangeSetFieldDiff[];
}

export interface IChangeSetDiff {
	fields: IChangeSetFieldDiff[];
	lines: IChangeSetLineDiff[];
	totalsBefore?: ITotalsSnapshot;
	totalsAfter?: ITotalsSummary;
	effects?: IDocumentEffects;
}

export interface IChangeSet extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	fromVersion: number;
	toVersion?: number;
	state: ChangeSetState;
	reason: string;
	changes: IChangeSetChanges;
	diff?: IChangeSetDiff;
	approvalRequestId?: ID;
	/** The owner's change record when the type's store is `OWNER`. */
	externalRef?: string;
	requestedByUserId: ID;
	decidedByUserId?: ID;
	decidedAt?: Date;
	decisionNote?: string;
	appliedAt?: Date;
	expiresAt?: Date;
}

/* -------------------------------------------------------------------------------------------------
 * Totals
 * ---------------------------------------------------------------------------------------------- */

export interface ITotalsLineInput {
	sourceLineId: ID;
	quantity?: DecimalString;
	unitCode?: string;
	unitPrice?: DecimalString;
	discountAmount?: DecimalString;
	itemId?: ID;
}

export interface ITotalsInput {
	documentType: string;
	organizationId: ID;
	currency: CurrencyCode;
	rate?: DecimalString;
	documentDate: string;
	party?: IDocumentParty;
	lines: ITotalsLineInput[];
	documentDiscount?: { amount?: DecimalString; percent?: DecimalString; onGrandTotal?: boolean };
	advanceAmount?: DecimalString;
	data?: JsonData;
}

export interface ITotalsStageResult {
	stage: TotalsStage;
	lines?: { sourceLineId: ID; netAmount: DecimalString; taxAmount?: DecimalString }[];
	amount?: DecimalString;
	/** Core `tax_line` rows the tax stage wrote. */
	taxLineIds?: ID[];
	warnings?: IDocumentFinding[];
}

/** The totals the pipeline computes for one input. */
export interface ITotalsSummary {
	currency: CurrencyCode;
	rate?: DecimalString;
	stages: ITotalsStageResult[];
	netAmount: DecimalString;
	discountAmount: DecimalString;
	taxAmount: DecimalString;
	chargesAmount: DecimalString;
	roundingAdjustment: DecimalString;
	grandTotal: DecimalString;
	advanceAmount: DecimalString;
	amountDue: DecimalString;
	orgGrandTotal?: DecimalString;
	amountInWords?: string;
	netWeight?: DecimalString;
	weightUnit?: string;
}

/** The frozen totals of one document version. */
export interface ITotalsSnapshot extends ITotalsSummary {
	version: number;
}

/* -------------------------------------------------------------------------------------------------
 * Recurrence and bulk runs
 * ---------------------------------------------------------------------------------------------- */

/** A document repeated on the core recurrence rules. */
export interface IDocumentRecurrence extends IRecurrenceRule, IBasePerTenantAndOrganizationEntityModel {
	originDocumentId: ID;
	documentType: string;
	/** The organization's time zone the day keys are read in. */
	timeZone: string;
	skipDates?: string[];
	holidayPolicy: RecurrenceHolidayPolicy;
	catchUp: RecurrenceCatchUp;
	occurrenceCount: number;
	nextOn?: string;
	mode: DocumentCreationMode;
	state: DocumentRecurrenceState;
	pausedUntil?: string;
	pauseReason?: string;
	/** The recurrence runs with this user's permissions, read again on every run. */
	ownerUserId: ID;
	notifyUserIds?: ID[];
	lastRunAt?: Date;
	failureCount: number;
}

export interface IDocumentRecurrenceRun extends IBasePerTenantAndOrganizationEntityModel {
	recurrenceId: ID;
	occurrenceOn: string;
	outcome: DocumentRecurrenceRunOutcome;
	documentId?: ID;
	reason?: string;
	error?: string;
	attempts: number;
}

export interface IBulkRunSelection {
	sourceIds?: ID[];
	savedViewId?: ID;
	filter?: Record<string, unknown>;
}

/** The input of a core operation of type `BUSINESS_DOCUMENT_BULK`. */
export interface IBulkRunInput {
	sourceType: string;
	targetType: string;
	kind: DocumentLinkKind;
	mode: DocumentCreationMode;
	grouping: BulkRunGrouping;
	selection: IBulkRunSelection;
	preview?: boolean;
}

export interface IBulkItem extends IBasePerTenantAndOrganizationEntityModel {
	/** The core operation of the run. */
	operationId: ID;
	position: number;
	sourceDocumentId: ID;
	sourceNumber?: string;
	groupKey?: string;
	status: BulkItemStatus;
	targetDocumentId?: ID;
	targetNumber?: string;
	reason?: string;
	error?: string;
	attempts: number;
}

export interface IDependentDraftResolution {
	ref: IDocumentRef;
	action: DependentDraftAction;
}

/* -------------------------------------------------------------------------------------------------
 * Flow, effects and events
 * ---------------------------------------------------------------------------------------------- */

export interface IDocumentFlowNode {
	ref: IDocumentRef;
	number?: string;
	state: BusinessDocumentState;
	documentDate: string;
	grandTotal?: DecimalString;
	currency?: CurrencyCode;
	progress?: IDocumentProgress;
	/** The owning feature is switched off: shown, never created from. */
	isAvailable: boolean;
}

export interface IDocumentFlowEdge {
	kind: DocumentLinkKind;
	source: IDocumentRef;
	target: IDocumentRef;
	quantity?: DecimalString;
	amount?: DecimalString;
}

export interface IDocumentFlow {
	root: IDocumentRef;
	nodes: IDocumentFlowNode[];
	edges: IDocumentFlowEdge[];
	/** Linked documents the reader may not read: counted, never described. */
	hiddenCount: number;
}

export interface IDocumentAreaEffects {
	area: DocumentEffectArea;
	/** The area did not answer in time; the preview is shown without it. */
	isAvailable: boolean;
	entries: JsonData[];
	findings: IDocumentFinding[];
}

export interface IDocumentEffects {
	ref: IDocumentRef;
	action: DocumentAction;
	areas: IDocumentAreaEffects[];
	findings: IDocumentFinding[];
	/** Required for an agent's confirmation of the same action and payload. */
	previewToken?: string;
}

export interface IBusinessDocumentEventLink {
	kind: DocumentLinkKind;
	sourceType: string;
	sourceId: ID;
	sourceLineId?: ID;
	targetLineId?: ID;
	quantity?: DecimalString;
	amount?: DecimalString;
}

/** The document of an event, as the posting engines read it. */
export interface IBusinessDocumentEventDocument {
	type: string;
	id: ID;
	indexId: ID;
	number?: string;
	version: number;
	state: BusinessDocumentState;
	tenantId: ID;
	organizationId: ID;
	documentDate: string;
	postingDate?: string;
	currency?: CurrencyCode;
	rate?: DecimalString;
	party?: IDocumentParty;
	totals?: ITotalsSnapshot;
	rootId: ID;
}

/** The payload of `document.<type>.confirmed`, `.cancelled`, `.amended`, `.closed` and `.reopened`. */
export interface IBusinessDocumentEvent {
	document: IBusinessDocumentEventDocument;
	previousVersion?: number;
	previous?: { id: ID; number?: string; version: number };
	changeSetId?: ID;
	changedFields?: string[];
	accountingFieldsChanged?: boolean;
	links: IBusinessDocumentEventLink[];
	reason?: string;
	actor: IDocumentActor;
	/** The facts the posting engines read. */
	posting?: JsonData;
	data?: JsonData;
}
