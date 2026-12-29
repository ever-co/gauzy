import { BaseEntityEnum, IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { IEmployee } from './employee.model';
import { IDocumentSearchSnippet } from './document-comment-anchor.model';
import { FileStorageProviderEnum } from './file-provider';
import { IOrganizationTeam } from './organization-team.model';
import { ITag } from './tag.model';

/**
 * Document node kind enum
 *
 * The Documents tree has a single node type discriminated by `kind`:
 * folders and pages can contain children; files are leaves.
 */
export enum DocumentKindEnum {
	FOLDER = 'FOLDER',
	PAGE = 'PAGE',
	FILE = 'FILE',
	/** A saved web address (`linkUrl`), a leaf like a file. Part of the drive: nothing creates one without it. */
	LINK = 'LINK'
}

/** The kinds the Documents hub creates, lists and filters by without the drive. */
export const DOCUMENT_HUB_KINDS = [DocumentKindEnum.FOLDER, DocumentKindEnum.PAGE, DocumentKindEnum.FILE] as const;

/**
 * Document processing status enum
 *
 * FILE documents are born `UPLOADED` and run the processing pipeline;
 * PAGE/FOLDER documents are born `READY`.
 */
export enum DocumentStatusEnum {
	UPLOADED = 'UPLOADED',
	PROCESSING = 'PROCESSING',
	READY = 'READY',
	FAILED = 'FAILED'
}

/**
 * Document source enum
 *
 * How the document entered the platform. Immutable after create.
 */
export enum DocumentSourceEnum {
	UPLOAD = 'UPLOAD',
	EDITOR = 'EDITOR',
	CHAT = 'CHAT',
	EMAIL = 'EMAIL',
	INTEGRATION = 'INTEGRATION',
	SYSTEM = 'SYSTEM',
	IMPORT = 'IMPORT',
	/** Sent in through a file request by somebody without an account. Part of the drive. */
	GUEST = 'GUEST'
}

/** The sources the Documents hub writes and filters by without the drive. */
export const DOCUMENT_HUB_SOURCES = [
	DocumentSourceEnum.UPLOAD,
	DocumentSourceEnum.EDITOR,
	DocumentSourceEnum.CHAT,
	DocumentSourceEnum.EMAIL,
	DocumentSourceEnum.INTEGRATION,
	DocumentSourceEnum.SYSTEM,
	DocumentSourceEnum.IMPORT
] as const;

/**
 * Document AI knowledge status enum
 *
 * Importing into AI knowledge is a choice, not automatic — plain uploads stay `NONE`;
 * `EXCLUDED` means explicitly opted out.
 */
export enum DocumentKnowledgeStatusEnum {
	NONE = 'NONE',
	QUEUED = 'QUEUED',
	INDEXING = 'INDEXING',
	INDEXED = 'INDEXED',
	FAILED = 'FAILED',
	EXCLUDED = 'EXCLUDED'
}

/**
 * Document review status enum
 *
 * The review circuit breaker: a `PENDING` document with an AI-related review reason
 * is excluded from AI retrieval until approved.
 */
export enum DocumentReviewStatusEnum {
	NONE = 'NONE',
	PENDING = 'PENDING',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED'
}

/**
 * Document review reason enum
 *
 * Wire/storage values are kebab-case; keys are SCREAMING_CASE.
 */
export enum DocumentReviewReasonEnum {
	EXTRACTION_FAILED = 'extraction-failed',
	LOW_CONFIDENCE = 'low-confidence',
	AI_GENERATED = 'ai-generated',
	MANUAL = 'manual',
	/** A guest sent the file through a file request: it waits for a review before AI knowledge may use it. */
	GUEST_UPLOAD = 'guest-upload'
}

/**
 * Document visibility enum
 *
 * `ORGANIZATION` documents are visible to everyone in the organization holding read
 * permission; `PRIVATE` documents are visible to the creator, admins, and explicit
 * share grantees. Children do not inherit visibility.
 */
export enum DocumentVisibilityEnum {
	ORGANIZATION = 'ORGANIZATION',
	PRIVATE = 'PRIVATE',
	/** The page belongs to a team space (`organizationTeamId`): its members and `DOCS_MANAGE` holders reach it. */
	TEAM = 'TEAM'
}

/**
 * The spaces a page tree is listed in: the organization's, one per team (its members' pages), and each person's
 * private one. A document's space follows from its `visibility` and `organizationTeamId`.
 */
export enum DocumentSpaceKindEnum {
	ORGANIZATION = 'organization',
	TEAM = 'team',
	PRIVATE = 'private'
}

/** One space as the caller sees it, with how many documents of theirs it lists. */
export interface IDocumentSpace {
	kind: DocumentSpaceKindEnum;
	/** The team of a team space. */
	organizationTeamId?: ID;
	name: string;
	documentCount: number;
}

/** Moves a page (and, when asked, its subtree) to a space: the organization's, a team's, or the caller's private one. */
export interface IDocumentSpaceMoveInput extends IBasePerTenantAndOrganizationEntityModel {
	visibility: DocumentVisibilityEnum;
	organizationTeamId?: ID | null;
	/** Also move every descendant the caller may write (default true). */
	applyToSubtree?: boolean;
}

/** Whether the caller follows a page (gets told of comments and changes) or muted it. */
export interface IDocumentFollowState {
	following: boolean;
	muted: boolean;
}

/**
 * Document share access enum
 *
 * `VIEW` (read only) · `COMMENT` (read + comment) · `EDIT` (read + comment + modify
 * content/metadata). Escalation beyond `EDIT` always requires ownership or manage rights.
 *
 * The drive adds `UPLOAD` (folders only: add items and change one's own) and `MANAGE` (`EDIT` plus sharing,
 * links and settings).
 */
export enum DocumentShareAccessEnum {
	VIEW = 'VIEW',
	COMMENT = 'COMMENT',
	EDIT = 'EDIT',
	UPLOAD = 'UPLOAD',
	MANAGE = 'MANAGE'
}

/** The levels a share of the Documents hub can grant without the drive. */
export const DOCUMENT_HUB_SHARE_ACCESS = [
	DocumentShareAccessEnum.VIEW,
	DocumentShareAccessEnum.COMMENT,
	DocumentShareAccessEnum.EDIT
] as const;

/** What wrote a version of a document. */
export enum DocumentVersionSourceEnum {
	/** The debounced capture of a page save. */
	AUTO = 'AUTO',
	/** Kept on a person's request. */
	MANUAL = 'MANUAL',
	/** The bytes a new upload replaced. */
	REPLACE = 'REPLACE',
	/** A restore of an earlier version. */
	RESTORE = 'RESTORE',
	/** Saved by the editor app of the file's kind. */
	APP = 'APP',
	/** Saved over the network drive. */
	DAV = 'DAV',
	IMPORT = 'IMPORT'
}

/**
 * Document entity interface
 *
 * The single node of the Documents tree: a folder (`kind = FOLDER`), an authored
 * wiki page (`kind = PAGE`), an uploaded file (`kind = FILE`) or a saved web address (`kind = LINK`).
 */
export interface IDocument extends IBasePerTenantAndOrganizationEntityModel {
	kind: DocumentKindEnum;
	parentId?: ID; // Self-reference to the parent node; undefined/null = root
	parent?: IDocument;
	children?: IDocument[];
	index: number; // Sibling sort order within the parent
	name: string; // Display name / page title
	icon?: string; // Emoji or icon name for tree/card chrome
	color?: string; // Hex color for tree/card chrome
	description?: string; // Short plain-text description
	contentJson?: JsonData; // PAGE only. Canonical TipTap JSON document
	contentHtml?: string; // PAGE only. Render cache derived from `contentJson`
	contentBinary?: Uint8Array; // PAGE only. CRDT state for future realtime collaboration
	isLocked: boolean; // View-only lock on a PAGE
	storageProvider?: FileStorageProviderEnum; // FILE only. Storage provider of the blob
	storageKey?: string; // FILE only. Provider object key
	thumbKey?: string; // FILE only. Provider key of the generated thumbnail
	readonly fileUrl?: string; // Virtual. Resolved from `storageProvider` + `storageKey`
	readonly thumbUrl?: string; // Virtual. Resolved from `storageProvider` + `thumbKey`
	/**
	 * Virtual. Answered by a single-document read only: whether the caller may change this document (its own, a
	 * team's page for a member, an `EDIT` share, or `DOCS_MANAGE`, with `DOCS_UPDATE` held). The lock is not part
	 * of it: `isLocked` tells it. Absent from lists and from an API that predates the field.
	 */
	readonly canWrite?: boolean;
	mimeType?: string; // FILE only. Sniffed (magic-byte) canonical MIME
	fileSize?: number; // FILE only. Bytes
	sha256?: string; // FILE only. Hex digest of the blob; dedup key
	originalFilename?: string; // FILE only. As uploaded; kept for download naming
	version: number; // FILE: bumped on re-upload in place. PAGE: bumped per version snapshot
	extractedText?: string; // FILE only. Markdown extraction result (human-correctable)
	extractedTextEdited: boolean; // True after a human edits `extractedText`
	summary?: string; // AI-generated 1–2 sentence summary
	status: DocumentStatusEnum;
	statusMessage?: string; // Failure reason, set with `FAILED`
	source: DocumentSourceEnum;
	knowledgeStatus: DocumentKnowledgeStatusEnum;
	aiConfidence?: number; // Classification confidence 0–1; undefined = never classified
	searchable: boolean; // False = metadata-only search (content excluded from lexical search)
	reviewStatus: DocumentReviewStatusEnum;
	reviewReason?: DocumentReviewReasonEnum; // Machine-set with `PENDING`
	reviewedById?: ID; // Employee who approved/rejected
	reviewedBy?: IEmployee;
	reviewedAt?: Date;
	visibility: DocumentVisibilityEnum;
	organizationTeamId?: ID; // TEAM visibility: the team whose space the document is in
	organizationTeam?: IOrganizationTeam;
	/** Moves on every content change (content save, Markdown update, version restore): the compare-and-set token of API writers. */
	contentRevision?: number;
	externalSource?: string; // Importer/integration namespace
	externalId?: string; // Id inside `externalSource`; together they make importers idempotent
	metadata?: JsonData; // Catch-all provenance/extension dict
	tags?: ITag[];
	categories?: IDocumentCategory[];
	versions?: IDocumentVersion[];
	shares?: IDocumentShare[];
	links?: IDocumentLink[];
	/** Drive. The user who owns the document; none = its creator. */
	ownerUserId?: ID | null;
	/** Drive. False once the item is restricted: shares of the folders above it stop reaching it. */
	inheritsAccess?: boolean;
	/** Drive. The ids from the root of the tree to this item. */
	treePath?: string | null;
	/** Drive. The ids from the nearest restricted item, or the root, to this item: the shares that reach it. */
	accessPath?: string | null;
	/** Drive. The retention label on the item. */
	retentionLabelId?: ID | null;
	/** Drive. Before this date the item is neither deleted forever nor purged. */
	retainUntil?: Date | null;
	/** Drive. FILE only. The registered file kind whose editor app opens the file. */
	editorKind?: string | null;
	/** Drive. LINK only. The address the item leads to. */
	linkUrl?: string | null;
	/** Drive. The user who archived the item, shown in the trash. */
	archivedByUserId?: ID | null;
	/** Virtual. A search's plain-text snippet with its match offsets (`GET /documents?q=…` only). */
	readonly searchSnippet?: IDocumentSearchSnippet;
}

/**
 * Document category entity interface
 *
 * Per-tenant/org controlled catalog of business-document categories. AI classification
 * assigns categories from this catalog only; unlike tags, categories are a managed vocabulary.
 */
export interface IDocumentCategory extends IBasePerTenantAndOrganizationEntityModel {
	name: string; // Display name, unique per organization (case-insensitive)
	slug: string; // Kebab-case machine key
	color?: string; // Hex color for chips
	icon?: string; // Eva icon name for chips
	description?: string; // Shown in catalog management UI; used as classification hint text
	isSystem: boolean; // True for seeded defaults; system rows can be renamed but not deleted
	documents?: IDocument[];
	/** Drive. The folder suggested for documents of the category. */
	defaultFolderId?: ID | null;
	/** Drive. The retention label suggested for documents of the category. */
	defaultRetentionLabelId?: ID | null;
	/** Drive. File into the default folder and label without asking; every automatic filing can be undone. */
	autoFile?: boolean;
}

/**
 * Document version entity interface
 *
 * Point-in-time snapshot of PAGE content, captured automatically with a
 * server-side debounce; restore is non-destructive. With the drive, also the previous bytes of a replaced FILE.
 */
export interface IDocumentVersion extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	document?: IDocument;
	name: string; // Document title at capture time
	contentJson?: JsonData; // Snapshot
	contentHtml?: string; // Snapshot
	contentBinary?: Uint8Array; // Snapshot (only when the live column was populated)
	lastSavedAt: Date; // Capture timestamp; history ordering key
	createdById?: ID; // Employee whose save triggered the capture; undefined for system writes
	createdBy?: IEmployee;
	/** Drive. Counts up within the document, from 1. */
	versionNumber?: number;
	/** Drive. A name somebody gave the version. */
	label?: string | null;
	/** Drive. A pinned version is never pruned. */
	isPinned?: boolean;
	/** Drive. What wrote the version. */
	source?: DocumentVersionSourceEnum;
	/** Drive. FILE only, as the fields below: where the version's bytes are. */
	storageProvider?: FileStorageProviderEnum | null;
	/** Drive. The provider's object key, never sent to a client. */
	storageKey?: string | null;
	mimeType?: string | null;
	fileSize?: number | null;
	sha256?: string | null;
	originalFilename?: string | null;
}

/**
 * Document chunk entity interface
 *
 * Retrieval-augmentation chunk of a document's content. Chunks are replaced
 * transactionally as a set on every re-index; they are never edited in place.
 */
export interface IDocumentChunk extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	chunkIndex: number; // 0-based position within the document
	content: string; // Chunk text
	embedding?: number[]; // Embedding vector; undefined until embedded
	tokenCount?: number; // Token estimate for budget math
	metadata?: IDocumentChunkMetadata; // Citation locators
}

/**
 * Document chunk metadata interface (citation locators)
 */
export interface IDocumentChunkMetadata {
	headingPath: string[];
	page?: number;
	sheet?: string;
	charRange?: { start: number; end: number };
}

/**
 * Document index state entity interface
 *
 * Exactly one bookkeeping row per document that has ever been indexed into AI
 * knowledge: which embedding model produced the chunks, at what dimensionality,
 * how many, when, and from which content hash.
 */
export interface IDocumentIndexState extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	embeddingModel: string; // Model id used at index time
	embeddingDims: number; // Vector dimensionality at index time
	chunkCount: number; // Chunks written in the last successful index run
	lastIndexedAt: Date; // Last successful index completion
	contentHash: string; // SHA-256 of the exact text that was chunked
}

/**
 * Document share entity interface
 *
 * Overlay sharing for PRIVATE documents. Exactly one of `employeeId` / `teamId`
 * is set per row (XOR).
 */
export interface IDocumentShare extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	document?: IDocument;
	employeeId?: ID;
	employee?: IEmployee;
	teamId?: ID;
	team?: IOrganizationTeam;
	access: DocumentShareAccessEnum;
	/** Drive. The share ends at this time; none = it stays until somebody removes it. */
	expiresAt?: Date | null;
	/** Drive. What the sharer wrote to the recipient. */
	message?: string | null;
}

/**
 * Document link entity interface
 *
 * Attaches a document to any business record (polymorphic by `entity` + `entityId`).
 * Idempotent per (document, entity, entityId).
 */
export interface IDocumentLink extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	document?: IDocument;
	entity: BaseEntityEnum; // The type of the target record
	entityId: ID; // Target record id
	metadata?: JsonData; // Display label captured at link time
}

/**
 * Document create input interface
 */
export interface IDocumentCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	kind: DocumentKindEnum;
	name: string;
	parentId?: ID;
	index?: number;
	icon?: string;
	color?: string;
	description?: string;
	contentJson?: JsonData; // PAGE only
	contentHtml?: string; // PAGE only
	contentBinary?: Uint8Array; // PAGE only
	visibility?: DocumentVisibilityEnum;
	organizationTeamId?: ID | null; // With TEAM visibility: the team's space
	tags?: ITag[];
	categoryIds?: ID[];
	importToKnowledge?: boolean;
	mentionEmployeeIds?: ID[];
}

/**
 * Document update input interface
 */
export interface IDocumentUpdateInput extends Partial<Omit<IDocumentCreateInput, 'kind'>> {}

/**
 * Document move input interface
 */
export interface IDocumentMoveInput extends IBasePerTenantAndOrganizationEntityModel {
	parentId: ID | null; // Null = move to root
	index: number; // Target sibling position
}

/**
 * Document link create input interface
 */
export interface IDocumentLinkCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	entity: BaseEntityEnum;
	entityId: ID;
	metadata?: JsonData;
}

/**
 * How an organization's inbound capture address is hosted.
 *
 * `PLATFORM` — the zero-config default. The address lives on the deployment-wide inbound domain
 * (`GAUZY_DOCS_INBOUND_DOMAIN`) and is distinguished only by an unguessable per-organization token:
 * `docs-<token>@<platform domain>`. One relay, one webhook secret, every tenant served.
 *
 * `CUSTOM_DOMAIN` — the organization publishes its own domain and routes it at us. The address is
 * `<localPart>@<domain>` with a local part they choose, so it can be `docs@acme.com`. Because the
 * local part is then guessable, ownership of the domain must be proven before the address is armed.
 */
export enum DocumentInboundAddressKindEnum {
	PLATFORM = 'PLATFORM',
	CUSTOM_DOMAIN = 'CUSTOM_DOMAIN'
}

/**
 * Lifecycle of a `CUSTOM_DOMAIN` address. `PLATFORM` addresses are born `VERIFIED` — there is
 * nothing to prove, the platform already owns the domain.
 */
export enum DocumentInboundDomainStatusEnum {
	/** Created, DNS record not yet observed. Mail to this address is REJECTED. */
	PENDING = 'PENDING',
	/** The expected TXT record was observed. Mail is accepted. */
	VERIFIED = 'VERIFIED',
	/** Previously verified, but the record has since disappeared. Mail is REJECTED again. */
	FAILED = 'FAILED'
}

/**
 * An organization's inbound email capture address.
 *
 * One row per organization per address. Replaces the previous `tenant_setting`-encoded token, which
 * had no `organizationId` column (the id was parsed out of the setting *name*), no uniqueness
 * guarantee, and no index — making every delivery a full-table `LIKE` scan.
 */
export interface IDocumentInboundAddress extends IBasePerTenantAndOrganizationEntityModel {
	kind: DocumentInboundAddressKindEnum;
	/** Unguessable stem for `PLATFORM` addresses; null for `CUSTOM_DOMAIN`. */
	token?: string | null;
	/** Lower-cased domain for `CUSTOM_DOMAIN`; null for `PLATFORM` (the platform domain applies). */
	domain?: string | null;
	/** Chosen local part for `CUSTOM_DOMAIN` (e.g. `docs`); null for `PLATFORM`. */
	localPart?: string | null;
	/** The resolved address, maintained by the server. Unique across the deployment. */
	address: string;
	domainStatus: DocumentInboundDomainStatusEnum;
	/** Value the organization must publish at `_gauzy-docs.<domain>` in TXT. Never a secret. */
	domainVerificationToken?: string | null;
	domainVerifiedAt?: Date | null;
	domainLastCheckedAt?: Date | null;
	/**
	 * SHA-256 of a per-address relay secret. The plaintext is returned exactly once, at creation or
	 * rotation, and is never recoverable afterwards.
	 */
	webhookSecretHash?: string | null;
	/**
	 * Addresses/domains permitted to send here. Empty or absent means "accept any sender that passes
	 * SPF/DKIM" — mandated by spec 07 §17.2 and previously unimplemented.
	 */
	senderAllowlist?: string[] | null;
	/** Import the message body as a note alongside attachments (spec 07 §17.2). */
	importBodyAsNote?: boolean;
	/** A disabled address rejects mail without being deleted. */
	isActive?: boolean;
	lastMessageAt?: Date | null;
	messageCount?: number;
}

/**
 * Create input. `kind` decides which fields are required: `PLATFORM` takes none of them (the server
 * mints the token), `CUSTOM_DOMAIN` requires `domain` and `localPart`.
 */
export interface IDocumentInboundAddressCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	kind: DocumentInboundAddressKindEnum;
	domain?: string;
	localPart?: string;
	senderAllowlist?: string[];
	importBodyAsNote?: boolean;
}

/**
 * Update input. `kind`, `token` and `address` are server-owned and deliberately absent — changing an
 * address is a rotation, not an edit.
 */
export interface IDocumentInboundAddressUpdateInput extends IBasePerTenantAndOrganizationEntityModel {
	senderAllowlist?: string[];
	importBodyAsNote?: boolean;
	isActive?: boolean;
}

/**
 * Returned once when an address is created or its secret rotated. `webhookSecret` is plaintext here
 * and nowhere else.
 */
export interface IDocumentInboundAddressSecret {
	address: string;
	webhookSecret: string;
}

/**
 * The DNS record an organization must publish to prove it controls a `CUSTOM_DOMAIN`.
 */
export interface IDocumentInboundDomainVerification {
	recordType: 'TXT';
	recordName: string;
	recordValue: string;
	status: DocumentInboundDomainStatusEnum;
	verifiedAt?: Date | null;
	lastCheckedAt?: Date | null;
	/** Populated when a verification attempt fails, so the UI can say why. */
	message?: string;
}

// ---------------------------------------------------------------- import from exported workspaces

/** Where an import run is (`docs-import-export` spec FR-5). */
export enum DocumentImportStatusEnum {
	QUEUED = 'QUEUED',
	RUNNING = 'RUNNING',
	COMPLETED = 'COMPLETED',
	FAILED = 'FAILED'
}

/** What a running import is doing: reading the archive, creating the tree, writing the pages. */
export enum DocumentImportPhaseEnum {
	PLANNING = 'PLANNING',
	TREE = 'TREE',
	CONTENT = 'CONTENT',
	DONE = 'DONE'
}

/** The shape of the uploaded zip, as detected (`docs-import-export` spec FR-3). */
export enum DocumentImportLayoutEnum {
	/** Folders of `.md` pages with their attachments; `[[wiki links]]` and `![[embeds]]`. */
	MARKDOWN_VAULT = 'MARKDOWN_VAULT',
	/** Nested folders whose page files (`.md` or `.html`) carry a trailing 32-hex id in their name. */
	HTML_EXPORT = 'HTML_EXPORT'
}

/** What became of one entry of the zip. */
export enum DocumentImportItemStatusEnum {
	IMPORTED = 'IMPORTED',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED'
}

/** One entry of the zip in the report. */
export interface IDocumentImportReportItem {
	/** The entry's path inside the zip. */
	path: string;
	/** What the entry became (or would have become). */
	kind: DocumentKindEnum;
	status: DocumentImportItemStatusEnum;
	/** The document created for it. */
	documentId?: ID;
	/** Its name in Docs. */
	name?: string;
	/** Why it was skipped or failed: a stable code (`UNSUPPORTED_TYPE`, `TOO_LARGE`, `QUOTA_EXCEEDED`, …). */
	reason?: string;
	/** Links of the page that point at nothing the zip holds. */
	unresolvedLinks?: number;
}

/** The outcome of an import, item by item (at most 5,000 items; the counts are always complete). */
export interface IDocumentImportReport {
	items: IDocumentImportReportItem[];
	/** True when more items were processed than the report keeps. */
	truncated?: boolean;
}

/** One import run (`document_import`). */
export interface IDocumentImport extends IBasePerTenantAndOrganizationEntityModel {
	status: DocumentImportStatusEnum;
	phase?: DocumentImportPhaseEnum | null;
	layout?: DocumentImportLayoutEnum | null;
	/** The uploaded file's name. */
	fileName: string;
	fileSize?: number | null;
	/** The page or folder the tree lands under; none = the top of the space. */
	parentId?: ID | null;
	visibility?: DocumentVisibilityEnum | null;
	organizationTeamId?: ID | null;
	totalItems: number;
	processedItems: number;
	importedCount: number;
	skippedCount: number;
	failedCount: number;
	attempts?: number;
	/** Why a FAILED import failed: a stable code and a message. */
	errorCode?: string | null;
	errorMessage?: string | null;
	report?: IDocumentImportReport | null;
	startedAt?: Date | null;
	finishedAt?: Date | null;
	lastProgressAt?: Date | null;
}

/** The target of a new import (multipart fields beside the `file`). */
export interface IDocumentImportCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	/** A page or folder the caller may write. */
	parentId?: ID | null;
	/** The space of the imported pages (ignored when a parent is given: the pages take the parent's space). */
	visibility?: DocumentVisibilityEnum;
	/** The team of a `TEAM` space. */
	organizationTeamId?: ID | null;
}

/** The answer of the PDF capability probe (`GET /plugins/docs/exports/pdf`). */
export interface IDocumentPdfExportCapabilities {
	/** The most pages one subtree export takes. */
	maxPages: number;
}

/** The answer of the import capability probe and history (`GET /plugins/docs/imports`). */
export interface IDocumentImportList {
	items: IDocumentImport[];
	/** The largest zip the import accepts, in bytes. */
	maxZipBytes: number;
}
