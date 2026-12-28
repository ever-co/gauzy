import { IViewer } from './advanced-access.model';
import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import {
	DocumentKindEnum,
	DocumentShareAccessEnum,
	DocumentSourceEnum,
	DocumentSpaceKindEnum,
	DocumentVersionSourceEnum,
	IDocument,
	IDocumentVersion
} from './document.model';
import { IRecordRef } from './record-type.model';

/**
 * The drive of the Documents hub: what files, folders and saved addresses gain on top of `document.model.ts`. All of
 * it belongs to `FEATURE_DRIVE`, which is off by default.
 */

/** Bytes read piece by piece. A Node.js `Readable` is one; the shape names none, so a browser build can import it. */
export type DocumentByteStream = AsyncIterable<Uint8Array>;

/** The space an item is created or looked for in: the organization's, one team's or the caller's private one. */
export interface IDocumentSpaceRef {
	kind: DocumentSpaceKindEnum;
	/** The team of a team space. */
	organizationTeamId?: ID;
}

/** A level on an item: a share level, or the owner's. */
export type DocumentAccessLevel = DocumentShareAccessEnum | 'OWNER';

// ------------------------------------------------------------------ public links

/** What the holder of a public link may do with the linked item. */
export enum DocumentLinkAccessEnum {
	VIEW = 'VIEW',
	/** A file request: the holder sends files in and sees nothing. */
	UPLOAD = 'UPLOAD',
	VIEW_UPLOAD = 'VIEW_UPLOAD'
}

/** Why a link stopped answering while nobody revoked it. */
export enum DocumentLinkSuspendReasonEnum {
	/** The person who created it was deactivated; a manager of the item can confirm the link again. */
	CREATOR_DEACTIVATED = 'CREATOR_DEACTIVATED',
	/** Public links were switched off for the organization. */
	LINKS_DISABLED = 'LINKS_DISABLED'
}

/** The options of a public link: the `sharedOptions` of the shared entity row the link is kept in. */
export interface IDocumentLinkOptions {
	access: DocumentLinkAccessEnum;
	allowDownload?: boolean;
	/** Never sent to a client: {@link IDocumentPublicLink.hasPassword} tells whether there is one. */
	passwordHash?: string | null;
	/** The link stops after so many downloads; none = no limit. */
	maxDownloads?: number | null;
	/** The outside recipient's address, encrypted. */
	recipientEmailEncrypted?: string | null;
	/** Ask for the reader's name before a download. */
	requireAcknowledgement?: boolean;
	/** Stamp previews and downloads of PDF and image files. */
	watermark?: boolean;
	/** Tell the owner of the first access. */
	notifyFirstAccess?: boolean;
	/** A name for the owner's own list. */
	label?: string | null;
	/** An ISO 8601 time. */
	suspendedAt?: string | null;
	suspendReason?: DocumentLinkSuspendReasonEnum | null;
}

/** A public link as its owner sees it: without its password hash, its token or the recipient's sealed address. */
export interface IDocumentPublicLink extends Omit<IDocumentLinkOptions, 'passwordHash' | 'recipientEmailEncrypted'> {
	id: ID;
	documentId: ID;
	hasPassword: boolean;
	/** The recipient's address, for those who may manage the link. */
	recipientEmail?: string | null;
	expiresAt?: Date | null;
	revokedAt?: Date | null;
	createdAt?: Date;
	createdByUserId?: ID;
	viewCount: number;
	downloadCount: number;
	uploadCount: number;
	lastAccessedAt?: Date | null;
}

export enum DocumentLinkAccessActionEnum {
	VIEW = 'VIEW',
	DOWNLOAD = 'DOWNLOAD',
	UPLOAD = 'UPLOAD',
	/** The reader confirmed their name. */
	ACKNOWLEDGE = 'ACKNOWLEDGE',
	/** A refused try, such as a wrong password. */
	DENIED = 'DENIED'
}

/** One access through a public link; append-only. A `DOWNLOAD` or an `ACKNOWLEDGE` is the link's receipt. */
export interface IDocumentLinkAccess extends IBasePerTenantAndOrganizationEntityModel {
	sharedEntityId: ID;
	/** The item reached: the linked one, or one inside a linked folder. */
	documentId: ID;
	action: DocumentLinkAccessActionEnum;
	/** A hash of the network address, never the address. */
	addressHash: string;
	recipientEmailHash?: string | null;
	acknowledgedName?: string | null;
	/** The digest and the version of the file delivered. */
	fileSha256?: string | null;
	versionNumber?: number | null;
	/** Proves later that the platform wrote the receipt. */
	signature?: string | null;
}

// ------------------------------------------------------------------ uploads

export enum DocumentUploadSessionStatusEnum {
	/** Takes parts. */
	OPEN = 'OPEN',
	/** Every part arrived; the file is being put together and checked. */
	ASSEMBLING = 'ASSEMBLING',
	DONE = 'DONE',
	FAILED = 'FAILED',
	EXPIRED = 'EXPIRED'
}

/** Bytes `start` to `end`, both included. */
export interface IDocumentByteRange {
	start: number;
	end: number;
}

/** What happens to an item that meets a sibling of the same name. */
export enum DocumentNameCollisionEnum {
	/** Both stay; the new one is numbered. */
	KEEP_BOTH = 'KEEP_BOTH',
	/** Files only: the new bytes become a version of the existing file. */
	REPLACE = 'REPLACE',
	SKIP = 'SKIP'
}

/** A resumable upload: the client names the size, then sends the parts in any order. */
export interface IDocumentUploadSession extends IBasePerTenantAndOrganizationEntityModel {
	/** The folder the file lands in; none = the top of the space. */
	parentId?: ID | null;
	/** The file whose bytes the upload replaces. */
	targetDocumentId?: ID | null;
	/** The path inside an uploaded folder, whose sub-folders are created on the way. */
	relativePath?: string | null;
	fileName: string;
	/** Bytes. */
	declaredSize: number;
	/** Bytes of each part but the last. */
	partSize: number;
	/** The ranges the server holds, in order and merged. */
	receivedParts: IDocumentByteRange[];
	receivedBytes: number;
	status: DocumentUploadSessionStatusEnum;
	reservationId?: ID | null;
	/** The operation that puts the file together. */
	operationId?: ID | null;
	expiresAt: Date;
	/** The document of a `DONE` upload. */
	resultDocumentId?: ID | null;
	/** Why a `FAILED` upload failed: a stable code. */
	error?: string | null;
}

// ------------------------------------------------------------------ versions

/** A version as the list of a file's or a page's versions shows it, without its content. */
export type IDocumentVersionSummary = Pick<
	IDocumentVersion,
	| 'id'
	| 'documentId'
	| 'name'
	| 'versionNumber'
	| 'label'
	| 'isPinned'
	| 'source'
	| 'mimeType'
	| 'fileSize'
	| 'sha256'
	| 'originalFilename'
	| 'lastSavedAt'
	| 'createdById'
> & {
	/** The version the document shows now. */
	isCurrent: boolean;
};

// ------------------------------------------------------------------ retention and filing

/** The date a label's period counts from. */
export enum DocumentRetentionAnchorEnum {
	CREATED = 'CREATED',
	MODIFIED = 'MODIFIED',
	LABELLED = 'LABELLED'
}

/** What happens to an item once its label's period is over. */
export enum DocumentRetentionEndActionEnum {
	NONE = 'NONE',
	/** Ask the owner to look at it. */
	REVIEW = 'REVIEW',
	/** Move it to the trash. */
	TRASH = 'TRASH'
}

/** Keeps the items that carry it from being deleted forever for a period. */
export interface IDocumentRetentionLabel extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique in the organization. */
	name: string;
	description?: string | null;
	keepForDays: number;
	anchor: DocumentRetentionAnchorEnum;
	endAction: DocumentRetentionEndActionEnum;
}

export enum DocumentFilingKindEnum {
	FOLDER = 'FOLDER',
	LABEL = 'LABEL'
}

/** One accepted or automatic filing of an item, kept so it can be undone. */
export interface IDocumentFilingLog extends IBasePerTenantAndOrganizationEntityModel {
	documentId: ID;
	kind: DocumentFilingKindEnum;
	/** The folder or label before and after; none = the top of the space, or no label. */
	fromValue?: ID | null;
	toValue?: ID | null;
	automatic: boolean;
	undoneAt?: Date | null;
}

// ------------------------------------------------------------------ storage

/** Whose storage is counted. */
export enum DocumentStorageScopeEnum {
	USER = 'USER',
	TEAM = 'TEAM',
	ORG = 'ORG'
}

/** The scopes a quota can be set for one by one: the organization's own quota is the operator's. */
export type DocumentQuotaOverrideScope = DocumentStorageScopeEnum.USER | DocumentStorageScopeEnum.TEAM;

/** The quota of one person or team space, in place of the organization's default. */
export interface IDocumentQuotaOverride extends IBasePerTenantAndOrganizationEntityModel {
	scope: DocumentQuotaOverrideScope;
	subjectId: ID;
	/** 0 = unlimited. */
	quotaBytes: number;
}

/** Bytes set aside before a feature writes them. They count against the quota until used, released or expired. */
export interface IDocumentStorageReservation extends IBasePerTenantAndOrganizationEntityModel {
	scope: DocumentStorageScopeEnum;
	subjectId: ID;
	bytes: number;
	/** What they are for, such as `meeting-recording`. */
	purpose: string;
	expiresAt: Date;
	/** The document that used them. */
	consumedDocumentId?: ID | null;
	releasedAt?: Date | null;
}

/** What one scope uses of its quota, in bytes. */
export interface IDocumentStorageUsage {
	scope: DocumentStorageScopeEnum;
	subjectId: ID;
	currentBytes: number;
	versionBytes: number;
	trashBytes: number;
	reservedBytes: number;
	/** 0 = unlimited. */
	quotaBytes: number;
}

/** One item of an archive's manifest. */
export interface IDocumentZipManifestItem {
	documentId: ID;
	kind: DocumentKindEnum;
	/** The path inside the archive. A saved address has none: only the manifest names it. */
	path?: string;
	/** The address of a `LINK` item. */
	linkUrl?: string;
	/** Bytes. */
	size?: number;
	/** Why the item is not in the archive: a stable code. */
	skippedReason?: string;
}

/** The result of the operation that builds an archive in the background. */
export interface IDocumentZipResult {
	/** Where the archive is kept, never sent to a client. */
	storageKey: string;
	fileName: string;
	/** Bytes. */
	size: number;
	manifest: IDocumentZipManifestItem[];
	/** An ISO 8601 time: the archive is deleted after it. */
	expiresAt: string;
}

// ------------------------------------------------------------------ who has access

/** Whom one line of the access panel is about. */
export enum DocumentAccessSubjectEnum {
	EMPLOYEE = 'EMPLOYEE',
	TEAM = 'TEAM',
	/** An outside recipient, reached by email. */
	EXTERNAL = 'EXTERNAL'
}

/** One line of the access panel. */
export interface IDocumentAccessEntry {
	subject: DocumentAccessSubjectEnum;
	/** The employee or the team; none for an outside recipient. */
	subjectId?: ID;
	name: string;
	access: DocumentShareAccessEnum;
	/** The share, or the shared entity row of an outside recipient. */
	shareId: ID;
	/** The folder an inherited share comes from; none = a share of the item itself. */
	inheritedFrom?: { documentId: ID; name: string };
	expiresAt?: Date | null;
	/** Whether the caller may remove it. */
	canRemove: boolean;
}

/** Who reaches an item, and why. */
export interface IDocumentAccessPanel {
	documentId: ID;
	owner?: { userId: ID; name: string };
	space: IDocumentSpaceRef & { name: string };
	inheritsAccess: boolean;
	entries: IDocumentAccessEntry[];
	/** The item's public links, for those who may manage them. */
	links?: IDocumentPublicLink[];
	/** The caller's own level. */
	access: DocumentAccessLevel | null;
}

// ------------------------------------------------------------------ views, asking and duplicates

export enum DocumentViewModeEnum {
	LIST = 'LIST',
	GRID = 'GRID'
}

/** How an employee looks at one view of their documents. */
export interface IDocumentViewChoice {
	mode?: DocumentViewModeEnum;
	sort?: { field: string; direction: 'ASC' | 'DESC' };
	kinds?: DocumentKindEnum[];
}

/** The `data` of an employee setting of type `DOCS_VIEWS`, by view key such as `recent` or `trash`. */
export type DocumentViewChoices = Record<string, IDocumentViewChoice>;

/** Limits an assistant conversation to documents: a folder with its contents, a space, or a list of items. */
export type IDocumentChatScope =
	| { kind: 'folder'; folderId: ID }
	| { kind: 'space'; space: IDocumentSpaceRef }
	| { kind: 'documents'; documentIds: ID[] };

export enum DocumentDuplicateKindEnum {
	/** The same bytes. */
	EXACT = 'EXACT',
	/** Nearly the same text. */
	NEAR = 'NEAR'
}

/** Files that repeat one another. */
export interface IDocumentDuplicateGroup {
	kind: DocumentDuplicateKindEnum;
	documents: IDocument[];
	/** From 0 to 1; 1 for the same bytes. */
	similarity: number;
	/** What trashing all but the largest would free. */
	reclaimableBytes: number;
}

/** The limits of files attached to records of one type; an absent member sets none. */
export interface IDocumentRecordFileLimits {
	maxFiles?: number;
	mimeTypes?: string[];
	/** Whether outside users may upload to the record. */
	allowExternalUploads?: boolean;
}

/** The value of the setting `drive.records.limits`, by record type key. */
export type DocumentRecordFileLimits = Record<string, IDocumentRecordFileLimits>;

/** How the network drive answers in an organization, once the deployment switched it on. */
export enum DocumentNetworkDriveModeEnum {
	OFF = 'OFF',
	READ_ONLY = 'READ_ONLY',
	READ_WRITE = 'READ_WRITE'
}

// ------------------------------------------------------------------ registries

/** What a blank file is created for. */
export interface IDocumentFileKindContext {
	viewer: IViewer;
	/** The name the file is given. */
	name?: string;
}

/** A new, empty file of a kind. */
export interface IDocumentBlankFile {
	/** The downloadable copy. */
	bytes?: Uint8Array;
	/** The editor app's own state. */
	state?: Uint8Array;
	mimeType: string;
	fileName: string;
}

/** A file ready to be sent. */
export interface IDocumentRenderedFile {
	stream: DocumentByteStream;
	mimeType: string;
	fileName: string;
}

/**
 * A kind of file an editor app opens. Its files are ordinary `FILE` documents with `editorKind` set to the key, so
 * sharing, trash, quota, search and record links need nothing from the app.
 */
export interface IDocumentFileKind {
	/** Unique, such as `sheet`; kept on every file of the kind. */
	key: string;
	/** The translation key of its name. */
	labelKey: string;
	icon: string;
	/** The content types and the extensions (without the dot) it opens. */
	mimeTypes: readonly string[];
	extensions: readonly string[];
	/** Whether the New menu offers it: such a kind has a `createBlank`. */
	canCreate: boolean;
	createBlank?(context: IDocumentFileKindContext): Promise<IDocumentBlankFile>;
	/** The downloadable copy, in the format asked for. */
	render?(document: IDocument, format?: string): Promise<IDocumentRenderedFile>;
	/** The text the search and AI knowledge read. */
	extractText?(document: IDocument): Promise<string>;
	/** An image of the file. */
	thumbnail?(document: IDocument): Promise<Uint8Array>;
	/** The client route that opens a file, with `:id`, a path segment of its own, for the document. */
	openRoute: string;
	/** The kind brings its own co-editing logic to the live server. */
	live?: boolean;
	/** The most bytes the app's state may take; none = the cap of a page's state. */
	maxStateBytes?: number;
}

/** Creates a record from a file, such as an expense from a receipt. */
export interface IDocumentRecordAction {
	/** Unique, such as `expense.from-receipt`. */
	key: string;
	/** The key of the record type it creates. */
	recordType: string;
	/** The translation key of its name. */
	labelKey: string;
	/** The content types it is offered on; `image/*` stands for every image. */
	mimeTypes: readonly string[];
	create(documentId: ID, viewer: IViewer): Promise<IRecordRef>;
}

// ------------------------------------------------------------------ ports the Documents hub offers

/** The injection token of {@link IDocumentFileStore}. */
export const DOCS_FILE_STORE = 'DOCS_FILE_STORE';

export interface IDocumentFileCreate {
	parentId?: ID;
	/** The space of a file without a parent. */
	space?: IDocumentSpaceRef;
	name: string;
	/** The key of the file's registered kind. */
	editorKind?: string;
	bytes?: Uint8Array;
	state?: Uint8Array;
	mimeType: string;
	source: DocumentSourceEnum;
}

export interface IDocumentFileContent {
	document: IDocument;
	stream: DocumentByteStream;
	state?: Uint8Array;
}

export interface IDocumentFileWrite {
	bytes?: Uint8Array;
	state?: Uint8Array;
	mimeType?: string;
	/** The `contentRevision` the writer read: a file that moved on since is not overwritten. */
	expectedRevision: number;
	versionSource: DocumentVersionSourceEnum.APP | DocumentVersionSourceEnum.DAV;
}

export interface IDocumentFileWriteResult {
	revision: number;
	versionNumber?: number;
}

/** A feature that keeps files in a folder of its own. */
export type DocumentFolderPurpose = 'mail' | 'meeting' | 'chat' | 'deck';

/** Files for other features, with every right, check and quota of the Documents hub. */
export interface IDocumentFileStore {
	create(input: IDocumentFileCreate, viewer: IViewer): Promise<IDocument>;
	read(id: ID, viewer: IViewer, options?: { versionNumber?: number }): Promise<IDocumentFileContent>;
	write(id: ID, viewer: IViewer, write: IDocumentFileWrite): Promise<IDocumentFileWriteResult>;
	/** The viewer's level on the document; none when they may not read it. */
	access(id: ID, viewer: IViewer): Promise<DocumentAccessLevel | null>;
	/** The folder a feature saves into, created on first use. */
	folderFor(input: { purpose: DocumentFolderPurpose; ownerUserId: ID; recordRef?: IRecordRef }): Promise<ID>;
}

/** The injection token of {@link IDocumentStorageReservations}. */
export const DOCS_STORAGE_RESERVATIONS = 'DOCS_STORAGE_RESERVATIONS';

/** Sets storage aside before a large write, such as a recording. */
export interface IDocumentStorageReservations {
	reserve(input: {
		scope: DocumentStorageScopeEnum;
		subjectId: ID;
		bytes: number;
		purpose: string;
		ttlMinutes?: number;
	}): Promise<ID>;
	consume(reservationId: ID, documentId: ID): Promise<void>;
	release(reservationId: ID): Promise<void>;
}

/** The injection token of {@link IDocumentRecordFiles}. */
export const DOCS_RECORD_FILES = 'DOCS_RECORD_FILES';

/** The files attached to a record. */
export interface IDocumentRecordFiles {
	list(ref: IRecordRef, viewer: IViewer): Promise<IDocument[]>;
	attach(ref: IRecordRef, documentId: ID, viewer: IViewer): Promise<void>;
}

/** The injection token of {@link IDocumentPublicLinkSource}. */
export const DOCS_PUBLIC_LINK_SOURCE = 'DOCS_PUBLIC_LINK_SOURCE';

/** The public links of a record, for the register of access links. */
export interface IDocumentPublicLinkSource {
	list(recordType: string, recordId: ID): Promise<IDocumentPublicLink[]>;
}

// ------------------------------------------------------------------ ports the Documents hub uses when bound

/** The injection token of {@link IDocumentLegalHolds}. */
export const DOCS_LEGAL_HOLDS = 'DOCS_LEGAL_HOLDS';

/** Tells which documents a legal hold keeps from being deleted. */
export interface IDocumentLegalHolds {
	/** @param documentIdsWithAncestors The items and the folders above them: a hold on a folder holds its contents. */
	heldIds(tenantId: ID, documentIdsWithAncestors: ID[]): Promise<Map<ID, { holdId: ID; reason: string }>>;
}

/** The injection token of {@link IDocumentPreviewConverter}. */
export const DOCS_PREVIEW_CONVERTER = 'DOCS_PREVIEW_CONVERTER';

/** A document conversion service of the deployment. */
export interface IDocumentPreviewConverter {
	toPdf(input: DocumentByteStream, mimeType: string): Promise<DocumentByteStream>;
	/** The first frame of a video, as an image. */
	frame?(input: DocumentByteStream, mimeType: string): Promise<Uint8Array>;
}

/** The injection token of the {@link IDocumentContentScanner} list. */
export const DOCS_CONTENT_SCANNERS = 'DOCS_CONTENT_SCANNERS';

/** Looks for malware in a file before anybody else may read it. */
export interface IDocumentContentScanner {
	/** Names the scanner in the item's activity. */
	readonly key: string;
	scan(input: DocumentByteStream, file: { fileName: string; mimeType: string }): Promise<IDocumentScanResult>;
}

export interface IDocumentScanResult {
	clean: boolean;
	/** What the scanner found in a file that is not clean. */
	finding?: string;
}
