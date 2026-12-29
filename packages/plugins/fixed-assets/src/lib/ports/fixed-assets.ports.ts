import type { EntityManager } from 'typeorm';
import {
	AssetAccountRole,
	AssetMaintenanceKind,
	CurrencyCode,
	DecimalString,
	DocumentAction,
	DocumentFindingSeverity,
	IAllocatedNumber,
	IAssetPostingFacts,
	IAssetPreviewJournal,
	IBusinessDocument,
	IBusinessDocumentSnapshot,
	IBusinessDocumentTypeRegistration,
	ID,
	IDocumentActionResult,
	IDocumentAllocateOptions,
	IDocumentCancelOptions,
	IDocumentConfirmOptions,
	IDocumentEffects,
	IDocumentFinding,
	IDocumentFlow,
	IDocumentRef,
	IDocumentRefSummary,
	ILinkRequest,
	JsonData
} from '@gauzy/contracts';

/**
 * What fixed assets need from other features, as small interfaces of their own. The installation binds each to the
 * service that answers it in `apps/api/src/plugin-composition.ts`; a port left unbound falls back to its no-op, so the
 * plugin works without any of those features and imports none of them.
 *
 * Services inject `FixedAssetsPorts` instead of the tokens. An answer of `null` means that nobody answers: the
 * feature is not installed, or it is switched off for the tenant.
 */

/** The organization a call is for. It is always passed, because runs and sweeps have no request to read it from. */
export interface IFixedAssetsScope {
	tenantId: ID;
	organizationId: ID;
}

// ------------------------------------------------------------------ ledger

/** An asset document as the ledger judges it, before or while it is confirmed. */
export interface IFixedAssetsPostingRequest extends IFixedAssetsScope {
	document: IDocumentRef;
	action: DocumentAction;
	postingDate: string;
	posting: IAssetPostingFacts;
}

/** A lock on postings of asset documents. */
export interface IFixedAssetsLedgerLock {
	/** The last locked day. */
	throughDate: string;
	/** The first day that is open again. */
	firstOpenDate: string | null;
	/** What is locked, in the words of the ledger. */
	label: string;
}

export interface IFixedAssetsLedgerBook {
	id: ID;
	name: string;
	currency: CurrencyCode;
	isDefault: boolean;
}

/** An account as the mapping of a category checks it. */
export interface IFixedAssetsLedgerAccount {
	id: ID;
	code: string;
	name: string;
	/** None for an account that takes every currency. */
	currency: CurrencyCode | null;
	/** The roles the type of the account allows it to hold. */
	allowedRoles: AssetAccountRole[];
}

/** A difference between the register and the ledger, or a gap in the mapping, kept in the ledger's finding store. */
export interface IFixedAssetsLedgerFinding extends IFixedAssetsScope {
	kind: string;
	/** With the subject it identifies the finding: raising it again updates the open one. */
	checkKey: string;
	severity: DocumentFindingSeverity;
	subject: { type: string; id: ID };
	details?: JsonData;
}

/** Accounting: whether documents post, what they would post, and the store of integrity findings. */
export interface IFixedAssetsLedgerPort {
	/** Whether the organization keeps a ledger. Without one, asset documents are confirmed without postings. */
	isPosting(scope: IFixedAssetsScope): Promise<boolean>;
	/** What stands against posting a document; a blocking finding refuses its confirmation. */
	check(request: IFixedAssetsPostingRequest): Promise<IDocumentFinding[]>;
	/** The journals a document would post, one per ledger book. */
	preview(request: IFixedAssetsPostingRequest): Promise<IAssetPreviewJournal[] | null>;
	/** The lock that covers a day, if any. */
	lockOn(scope: IFixedAssetsScope, date: string): Promise<IFixedAssetsLedgerLock | null>;
	books(scope: IFixedAssetsScope): Promise<IFixedAssetsLedgerBook[]>;
	/** The accounts among the ids that the organization has. */
	accounts(scope: IFixedAssetsScope, accountIds: ID[]): Promise<IFixedAssetsLedgerAccount[]>;
	raiseFinding(finding: IFixedAssetsLedgerFinding): Promise<void>;
	/** Closes the open finding of a check about a subject, once the difference is gone. */
	resolveFinding(
		finding: Pick<IFixedAssetsLedgerFinding, 'tenantId' | 'organizationId' | 'checkKey' | 'subject'>
	): Promise<void>;
}

// ------------------------------------------------------------------ stock

/** `ISSUE` takes parts for a repair or capitalization, `RECEIPT` gives them back when it is cancelled. */
export type FixedAssetsStockMovementKind = 'ISSUE' | 'RECEIPT';

/** A movement of stock that an asset document asks for. */
export interface IFixedAssetsStockMovementRequest {
	warehouseId: ID;
	variantId: ID;
	binId?: ID;
	/** Signed: negative takes from stock, positive gives back. */
	quantity: DecimalString;
	kind: FixedAssetsStockMovementKind;
	/** The type and id of the asset document. */
	referenceType: string;
	referenceId: ID;
	reason?: string;
	occurredAt?: Date;
}

export interface IFixedAssetsStockMovement {
	movementId: ID;
	quantityAfter: DecimalString;
	/** What the units are worth, when stock is valued. */
	value?: DecimalString;
}

/** The stock ledger. It alone decides whether the units are there. */
export interface IFixedAssetsStockPort {
	/** Records a movement on the transaction of the asset document, so the two are written together or not at all. */
	recordMovement(
		request: IFixedAssetsStockMovementRequest,
		transaction?: EntityManager
	): Promise<IFixedAssetsStockMovement | null>;
	/** What a location, or one of its bins, holds of a variant. */
	readPositionBalance(
		query: { warehouseId: ID; variantId: ID; binId?: ID | null },
		transaction?: EntityManager
	): Promise<DecimalString | null>;
}

// ------------------------------------------------------------------ invoicing

/** The sale of an asset, as the customer invoice that is drafted for it reads it. */
export interface IFixedAssetsSaleInvoiceRequest extends IFixedAssetsScope {
	disposalId: ID;
	assetId: ID;
	customerId: ID;
	description: string;
	quantity: DecimalString;
	unitPrice: DecimalString;
	currency: CurrencyCode;
	invoiceDate: string;
}

export interface IFixedAssetsSaleInvoice {
	invoiceId: ID;
	invoiceItemId: ID;
}

/** A supplier bill line. What a repair may still take of it is counted from the repairs that already use it. */
export interface IFixedAssetsBillLine {
	id: ID;
	billId: ID;
	billNumber: string | null;
	amount: DecimalString;
	currency: CurrencyCode;
}

/** Customer invoices and supplier bills. */
export interface IFixedAssetsInvoicingPort {
	/** Drafts the customer invoice of a sale; without an answer the user picks the asset on an invoice line. */
	draftSaleInvoice(
		request: IFixedAssetsSaleInvoiceRequest,
		transaction?: EntityManager
	): Promise<IFixedAssetsSaleInvoice | null>;
	/** The lines among the ids that belong to a confirmed bill of the organization. */
	billLines(scope: IFixedAssetsScope, lineIds: ID[]): Promise<IFixedAssetsBillLine[]>;
}

// ------------------------------------------------------------------ documents

/**
 * The part of the business document engine that asset documents use: numbering, lifecycle, links, history and effects
 * preview. The engine's facade, `IBusinessDocumentEngine`, answers it as it is.
 */
export interface IFixedAssetsDocumentsPort {
	register(registration: IBusinessDocumentTypeRegistration<EntityManager>): void;
	track(
		manager: EntityManager,
		snapshot: IBusinessDocumentSnapshot,
		links?: ILinkRequest[]
	): Promise<IBusinessDocument | null>;
	confirm(
		manager: EntityManager,
		ref: IDocumentRef,
		options: IDocumentConfirmOptions
	): Promise<IDocumentActionResult | null>;
	cancel(
		manager: EntityManager,
		ref: IDocumentRef,
		options: IDocumentCancelOptions
	): Promise<IDocumentActionResult | null>;
	preview(
		ref: IDocumentRef,
		action: DocumentAction,
		payload?: Record<string, unknown>
	): Promise<IDocumentEffects | null>;
	/** The documents that depend on one and stand against cancelling it. */
	dependents(ref: IDocumentRef, options?: { draftsOnly?: boolean }): Promise<IDocumentRefSummary[]>;
	flow(ref: IDocumentRef): Promise<IDocumentFlow | null>;
	/** A number of the series of a document type. */
	allocate(manager: EntityManager, options: IDocumentAllocateOptions): Promise<IAllocatedNumber | null>;
}

// ------------------------------------------------------------------ approvals

/** The record an approval is about. */
export interface IFixedAssetsApprovalSubject {
	recordType: string;
	recordId: ID;
}

export interface IFixedAssetsApprovalRequest extends IFixedAssetsApprovalSubject {
	organizationId: ID;
	title: string;
	summary?: string;
	amount?: DecimalString;
	currency?: CurrencyCode;
	facts?: Array<{ label: string; value: string }>;
	requestedByUserId?: ID;
	/** The same key answers with the same request. */
	idempotencyKey: string;
}

export type FixedAssetsApprovalState = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

export interface IFixedAssetsApproval {
	/** The approval request. */
	approvalId: ID;
	state: FixedAssetsApprovalState;
}

/** Approvals, for an impairment above the organization's threshold. */
export interface IFixedAssetsApprovalsPort {
	/** Without an answer there is no approval to wait for: the permission to post decides alone. */
	requestApproval(request: IFixedAssetsApprovalRequest): Promise<IFixedAssetsApproval | null>;
	status(subject: IFixedAssetsApprovalSubject): Promise<IFixedAssetsApproval | null>;
	withdraw(subject: IFixedAssetsApprovalSubject, reason: string): Promise<void>;
}

// ------------------------------------------------------------------ field service

/** A maintenance occurrence whose work an outside team does. */
export interface IFixedAssetsVisitRequest extends IFixedAssetsScope {
	/** One visit per occurrence, however often it is asked for. */
	occurrenceId: ID;
	assetId: ID;
	kind: AssetMaintenanceKind;
	title: string;
	dueOn: string;
	notes?: string;
}

/** Field-service visits. */
export interface IFixedAssetsFieldServicePort {
	/** Without an answer the occurrence becomes a task, like work done inside. */
	requestVisit(request: IFixedAssetsVisitRequest): Promise<{ visitId: ID } | null>;
}

// ------------------------------------------------------------------ tokens

/** Every port, by the name `FixedAssetsPorts` gives it. */
export interface IFixedAssetsPorts {
	ledger: IFixedAssetsLedgerPort;
	stock: IFixedAssetsStockPort;
	invoicing: IFixedAssetsInvoicingPort;
	documents: IFixedAssetsDocumentsPort;
	approvals: IFixedAssetsApprovalsPort;
	fieldService: IFixedAssetsFieldServicePort;
}

export type FixedAssetsPortName = keyof IFixedAssetsPorts;

/** The token {@link IFixedAssetsLedgerPort} is bound to. */
export const FIXED_ASSETS_LEDGER = Symbol('FIXED_ASSETS_LEDGER');
/** The token {@link IFixedAssetsStockPort} is bound to. */
export const FIXED_ASSETS_STOCK = Symbol('FIXED_ASSETS_STOCK');
/** The token {@link IFixedAssetsInvoicingPort} is bound to. */
export const FIXED_ASSETS_INVOICING = Symbol('FIXED_ASSETS_INVOICING');
/** The token {@link IFixedAssetsDocumentsPort} is bound to. */
export const FIXED_ASSETS_DOCUMENTS = Symbol('FIXED_ASSETS_DOCUMENTS');
/** The token {@link IFixedAssetsApprovalsPort} is bound to. */
export const FIXED_ASSETS_APPROVALS = Symbol('FIXED_ASSETS_APPROVALS');
/** The token {@link IFixedAssetsFieldServicePort} is bound to. */
export const FIXED_ASSETS_FIELD_SERVICE = Symbol('FIXED_ASSETS_FIELD_SERVICE');
