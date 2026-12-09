import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IRecordRef } from './record-type.model';

/**
 * Personal data and retention: data copy and erasure requests, the platform's one retention model, legal holds and
 * residency. Features declare where personal data lives through the personal-data handlers, and which records and logs
 * they keep through the retention sources. The ports are shapes only; with nothing bound, no record or log entry is
 * touched.
 */

// ------------------------------------------------------------------ enums

/** What a privacy request asks for. */
export enum PrivacyRequestKind {
	EXPORT = 'EXPORT',
	ERASURE = 'ERASURE'
}

/** Who a privacy request is about. */
export enum SubjectKind {
	USER = 'USER',
	EMPLOYEE = 'EMPLOYEE',
	CONTACT_PERSON = 'CONTACT_PERSON',
	CANDIDATE = 'CANDIDATE',
	SUPPLIER_CONTACT = 'SUPPLIER_CONTACT'
}

/** Who filed a privacy request. */
export enum PrivacyRequestOrigin {
	/** A signed-in user, from their profile. */
	SELF = 'SELF',
	/** A contact person or candidate, through the public form confirmed by a code. */
	PUBLIC = 'PUBLIC',
	/** A handler, for someone. */
	HANDLER = 'HANDLER'
}

export enum PrivacyRequestState {
	RECEIVED = 'RECEIVED',
	VERIFIED = 'VERIFIED',
	APPROVED = 'APPROVED',
	RUNNING = 'RUNNING',
	COMPLETED = 'COMPLETED',
	REJECTED = 'REJECTED',
	FAILED = 'FAILED'
}

/** What a request did, or will do, to one record. */
export enum PrivacyAction {
	EXPORT = 'EXPORT',
	DELETE = 'DELETE',
	ANONYMIZE = 'ANONYMIZE',
	/** Kept under legal retention with the subject's fields replaced. */
	PSEUDONYMIZE = 'PSEUDONYMIZE',
	KEEP = 'KEEP'
}

/** What an erasure does to a record a handler found. */
export type ErasureAction = Exclude<PrivacyAction, PrivacyAction.EXPORT>;

export enum PrivacyStepState {
	PENDING = 'PENDING',
	DONE = 'DONE',
	FAILED = 'FAILED',
	SKIPPED = 'SKIPPED'
}

/** What a retention policy does to what is past its period. */
export enum RetentionAction {
	DELETE = 'DELETE',
	ANONYMIZE = 'ANONYMIZE',
	ARCHIVE = 'ARCHIVE',
	/** Removes for good what is already in the recycle bin or archive. */
	PURGE = 'PURGE'
}

/** What a retention kind covers. */
export enum RetentionSourceCategory {
	RECORD = 'RECORD',
	LOG = 'LOG',
	/** The recycle bin. */
	BIN = 'BIN'
}

/** What a residency policy does with a send to a processor outside the allowed regions. */
export enum ResidencyMode {
	REFUSE = 'REFUSE',
	/** Sends only the permitted fields. */
	REDUCE = 'REDUCE'
}

// ------------------------------------------------------------------ constants

/** The period of a kind kept without a time limit; kinds whose data exists today declare it. */
export const RETENTION_KEEP = 'KEEP';

// ------------------------------------------------------------------ entities

/**
 * A data copy or an erasure for a subject.
 *
 * The subject's kind is `subjectRef.kind`, the reference the personal-data handlers receive, and nowhere else: a
 * stored copy kept to filter requests by kind is written from it and never set on its own.
 */
export interface IPrivacyRequest extends IBasePerTenantAndOrganizationEntityModel {
	kind: PrivacyRequestKind;
	subjectRef: ISubjectRef;
	subjectEmailHash?: string | null;
	requestedBy: PrivacyRequestOrigin;
	state: PrivacyRequestState;
	dueAt: Date;
	verifiedAt?: Date | null;
	approvalId?: ID | null;
	/** The core account deletion request it came from. */
	accountDeletionRequestId?: ID | null;
	operationId?: ID | null;
	preview?: IErasureResult[] | null;
	resultFileId?: ID | null;
	fileExpiresAt?: Date | null;
	handlerUserId?: ID | null;
	completedAt?: Date | null;
}

/** One record a request touched: the legal record of what it did. */
export interface IPrivacyRequestStep extends IBasePerTenantAndOrganizationEntityModel {
	requestId: ID;
	handlerKey: string;
	recordType: string;
	recordRef: ID;
	action: PrivacyAction;
	reason?: string | null;
	state: PrivacyStepState;
	error?: string | null;
	at?: Date | null;
}

/** How long a record type or a log kind is kept, tenant-wide or for one organization. */
export interface IPrivacyRetentionPolicy extends IBasePerTenantAndOrganizationEntityModel {
	/** A record type or a log kind a retention source declares. */
	kind: string;
	/** An ISO 8601 period, such as `P180D`, or {@link RETENTION_KEEP}. */
	keepFor: string;
	anchor: string;
	action: RetentionAction;
	lastRunAt?: Date | null;
	lastCounts?: Partial<Record<RetentionAction, number>> | null;
	/** The organization id of an organization policy, `*` for the tenant-wide one. */
	organizationKey: string;
}

/** A stop on deletion for one record or a whole type. */
export interface IPrivacyLegalHold extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	/** Empty for the whole type. */
	recordId?: ID | null;
	reason: string;
	until?: Date | null;
	placedByUserId: ID;
	releasedAt?: Date | null;
}

/** Where the files of a record type are stored and where its data may be sent. */
export interface IPrivacyResidencyPolicy extends IBasePerTenantAndOrganizationEntityModel {
	recordType: string;
	storageProviderKey?: string | null;
	allowedRegions: string[];
	mode: ResidencyMode;
	permittedFields: string[];
}

// ------------------------------------------------------------------ ports

/** What every subject reference holds: the tenant and the kind of person. */
export interface ISubjectRefBase {
	tenantId: ID;
	kind: SubjectKind;
}

/** A subject found by the id of its record, with its email when known. */
export interface ISubjectRefById extends ISubjectRefBase {
	id: ID;
	email?: string;
}

/** A subject found by its email alone, such as a contact person who asked through the public form. */
export interface ISubjectRefByEmail extends ISubjectRefBase {
	id?: ID;
	email: string;
}

/** The person a request is about, found by an id, an email or both, never by neither. */
export type ISubjectRef = ISubjectRefById | ISubjectRefByEmail;

/**
 * One record a handler found for a subject: the platform's record reference (`IRecordRef` of the record type
 * registry) with the organization the record belongs to, where it belongs to one.
 */
export interface IPrivacyRecordRef extends IRecordRef {
	organizationId?: ID | null;
}

/** Collects a data copy: rows per record type, and the subject's own files. */
export interface IPackageWriter {
	addRecords(recordType: string, rows: Record<string, unknown>[]): Promise<void>;
	addFile(name: string, content: Uint8Array | string): Promise<void>;
}

/** What an erasure did, or would do, to one record. */
export interface IErasureResult {
	ref: IPrivacyRecordRef;
	action: ErasureAction;
	/** Why the record is kept, for `KEEP` and `PSEUDONYMIZE`. */
	reason?: string;
}

/** What a handler keeps by law, and until when. */
export interface IPersonalDataRetention {
	keepReason: string;
	until(ref: IPrivacyRecordRef): Promise<Date | null>;
}

/**
 * Where a feature keeps personal data of a subject, and how to find, export and erase it. `TManager` is the
 * transaction manager of the ORM the run uses, so the shape names no ORM.
 */
export interface IPersonalDataHandler<TManager = unknown> {
	key: string;
	subjectKinds: SubjectKind[];
	recordType: string;
	find(subject: ISubjectRef): Promise<IPrivacyRecordRef[]>;
	export(subject: ISubjectRef, writer: IPackageWriter): Promise<void>;
	erase(subject: ISubjectRef, refs: IPrivacyRecordRef[], manager: TManager): Promise<IErasureResult[]>;
	retention?: IPersonalDataRetention;
}

/** One run of a retention kind for a tenant, or one organization of it. */
export interface IRetentionContext {
	tenantId: ID;
	organizationId?: ID | null;
	kind: string;
	keepFor: string;
	anchor: string;
	action: RetentionAction;
	/** Records whose anchor is before this moment are past their period. */
	before: Date;
	dryRun: boolean;
	/** Whether a legal hold keeps a record. */
	isHeld(ref: IPrivacyRecordRef): Promise<boolean>;
}

export interface IRetentionResult {
	matched: number;
	applied: number;
	skippedHeld: number;
	/** No record past its period is left for this run. */
	done: boolean;
}

/** A record type or a log kind a feature keeps, with its default period. */
export interface IRetentionSource {
	kind: string;
	labels: Record<string, string>;
	category: RetentionSourceCategory;
	/** An ISO 8601 period, or {@link RETENTION_KEEP} for data kept today without a limit. */
	defaultKeepFor: string;
	anchors: string[];
	actions: RetentionAction[];
	count(context: IRetentionContext): Promise<number>;
	/** Applies the action to one slice of records past their period, skipping held ones. */
	apply(context: IRetentionContext, slice: number): Promise<IRetentionResult>;
}
