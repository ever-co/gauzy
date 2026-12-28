import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
	BusinessDocumentLineState,
	IBusinessDocument,
	IBusinessDocumentLine,
	IBusinessDocumentLineSnapshot,
	IBusinessDocumentSnapshot,
	IBusinessDocumentTypeRegistration,
	IDocumentRef
} from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { DocumentManager } from '../persistence/document-manager';
import { assertOrganizationOfTenant } from '../persistence/document-organization';
import { IDocumentScope, documentNotFound, documentScopeOf } from '../persistence/document-scope';
import { BusinessDocumentTypeRegistry } from '../registry/business-document-type.registry';
import {
	IBusinessDocumentIndexStore,
	NewIndexEntry,
	NewIndexLine,
	indexStoreOf
} from './business-document-index.store';
import { DocumentLineValues, documentHeaderValues, documentLineValues, firstStateOf } from './document-snapshot.values';
import { DocumentVersionStaleException } from './document-version-stale.exception';

/** Rows per insert: a row takes some twenty parameters, and SQLite takes about 32,000 in one statement. */
const LINES_PER_INSERT = 500;

/** A document about to be tracked: its type, its scope and the entry it has, if any. */
interface ITracking {
	readonly registration: IBusinessDocumentTypeRegistration;
	readonly scope: IDocumentScope;
	readonly stored: IBusinessDocument | null;
}

/**
 * The engine's index: one entry per owner document, with its lines, written from what the owner's adapter reads. Links,
 * roll-ups, the document flow and the lists read the entry and never another feature's table.
 *
 * The owner decides the number, status, version, party, dates, amounts and lines of its entry. The state, the hold, the
 * progress, the amendment chain and the confirmation are the engine's, and tracking a document leaves them as they are.
 *
 * Every write joins the caller's transaction. Another tenant's or another organization's document answers `404`, as one
 * that does not exist does.
 */
@Injectable()
export class BusinessDocumentIndexService {
	constructor(private readonly registry: BusinessDocumentTypeRegistry) {}

	/**
	 * Reads a document through its owner's adapter and writes its entry: a new one the first time, the same one after.
	 *
	 * @param manager The manager of the transaction the owner saves its document in.
	 * @param ref The document.
	 * @returns The entry with its lines.
	 * @throws NotFoundException when no loaded feature owns the type, or the caller's organization has no such document.
	 * @throws DocumentVersionStaleException when the entry already holds a newer version.
	 */
	async track(manager: DocumentManager, ref: IDocumentRef): Promise<IBusinessDocument> {
		const tracking = await this.startTracking(manager, ref);
		const snapshot = await tracking.registration.adapter.snapshot(manager, {
			...ref,
			tenantId: tracking.scope.tenantId
		});
		if (!isSnapshotOf(snapshot, tracking.scope)) {
			throw documentNotFound(ref);
		}
		return this.write(manager, tracking, snapshot);
	}

	/**
	 * {@link track} for an owner that hands over its snapshot, because it has just written the document.
	 *
	 * @param manager The manager of the transaction the owner saves its document in.
	 * @param snapshot The document as the owner has it now.
	 */
	async trackSnapshot(manager: DocumentManager, snapshot: IBusinessDocumentSnapshot): Promise<IBusinessDocument> {
		const tracking = await this.startTracking(manager, snapshot.ref);
		return this.write(manager, tracking, snapshot);
	}

	/**
	 * The entry of a document, without its lines.
	 *
	 * @throws NotFoundException when the caller's organization has no such document.
	 */
	async get(manager: DocumentManager, ref: IDocumentRef): Promise<IBusinessDocument> {
		const entry = await indexStoreOf(manager).find(documentScopeOf(ref));
		if (!entry) {
			throw documentNotFound(ref);
		}
		return entry;
	}

	/**
	 * The entry of a document an action is about to change, held until the transaction ends.
	 *
	 * @param version The version the user or the client acts on.
	 * @throws NotFoundException when the caller's organization has no such document.
	 * @throws DocumentVersionStaleException when the entry holds another version.
	 */
	async getForAction(manager: DocumentManager, ref: IDocumentRef, version: number): Promise<IBusinessDocument> {
		const entry = await heldEntry(manager, ref, documentScopeOf(ref));
		if (!entry || entry.deletedAt) {
			throw documentNotFound(ref);
		}
		if (entry.version !== version) {
			throw new DocumentVersionStaleException(ref, version);
		}
		return entry;
	}

	private async startTracking(manager: DocumentManager, ref: IDocumentRef): Promise<ITracking> {
		const registration = this.registry.get(ref.type);
		if (!registration) {
			throw new NotFoundException(`No feature of this installation owns the document type ${ref.type}.`);
		}
		const scope = documentScopeOf(ref);
		return { registration, scope, stored: await heldEntry(manager, ref, scope) };
	}

	private async write(
		manager: DocumentManager,
		tracking: ITracking,
		snapshot: IBusinessDocumentSnapshot
	): Promise<IBusinessDocument> {
		const store = indexStoreOf(manager);
		if (!tracking.stored) {
			await assertOrganizationOfTenant(manager, snapshot.ref, tracking.scope);
			const created = await insertEntry(store, tracking, snapshot);
			return { ...created, lines: await writeLines(store, created, snapshot.lines, []) };
		}
		const updated = await updateEntry(store, tracking.stored, snapshot);
		const storedLines = await store.lockLines(updated);
		return { ...updated, lines: await writeLines(store, updated, snapshot.lines, storedLines) };
	}
}

/** The entry a document has, held for a write, a retired one included; null when it was never tracked. */
async function heldEntry(
	manager: DocumentManager,
	ref: IDocumentRef,
	scope: IDocumentScope
): Promise<IBusinessDocument | null> {
	const entry = await indexStoreOf(manager).lock(scope);
	if (entry && entry.organizationId !== scope.organizationId) {
		throw documentNotFound(ref);
	}
	return entry;
}

/** Whether an adapter answered with the document it was asked for. */
function isSnapshotOf({ ref }: IBusinessDocumentSnapshot, scope: IDocumentScope): boolean {
	const isSameDocument = ref.type === scope.type && ref.id === scope.sourceId;
	const isSameTenant = !ref.tenantId || ref.tenantId === scope.tenantId;
	return isSameDocument && isSameTenant && ref.organizationId === scope.organizationId;
}

async function insertEntry(
	store: IBusinessDocumentIndexStore,
	{ registration, scope }: ITracking,
	snapshot: IBusinessDocumentSnapshot
): Promise<IBusinessDocument> {
	const id = randomUUID();
	const entry: NewIndexEntry = {
		...documentHeaderValues(snapshot),
		...scope,
		id,
		state: firstStateOf(registration, snapshot.ownerStatus),
		rootId: id,
		amendmentNo: 0,
		isOnHold: false,
		isOutOfDate: false
	};
	await store.insert(entry, RequestContext.currentUserId());
	return entry as IBusinessDocument;
}

async function updateEntry(
	store: IBusinessDocumentIndexStore,
	stored: IBusinessDocument,
	snapshot: IBusinessDocumentSnapshot
): Promise<IBusinessDocument> {
	const values = documentHeaderValues(snapshot);
	if (stored.seriesId) {
		// The engine numbered this document: an owner without a number field reports none.
		values.number ??= stored.number ?? null;
	}
	const isWritten = await store.update(stored, values);
	if (!isWritten) {
		throw new DocumentVersionStaleException(snapshot.ref, snapshot.version);
	}
	return { ...stored, ...values, deletedAt: null } as object as IBusinessDocument;
}

/** Makes the lines of an entry those its owner reports, matched by the owner's line id, and answers them in order. */
async function writeLines(
	store: IBusinessDocumentIndexStore,
	entry: IBusinessDocument,
	reported: IBusinessDocumentLineSnapshot[],
	stored: IBusinessDocumentLine[]
): Promise<IBusinessDocumentLine[]> {
	await deleteDroppedLines(store, entry, reported, stored);

	const storedBySourceId = new Map(stored.map((line) => [line.sourceLineId, line]));
	const kept: IBusinessDocumentLine[] = [];
	const added: NewIndexLine[] = [];
	for (const line of reported) {
		const values = documentLineValues(line);
		const known = storedBySourceId.get(line.sourceLineId);
		if (known) {
			kept.push(await updateLine(store, known, values));
		} else {
			added.push(newLineOf(entry, line, values));
		}
	}
	for (let start = 0; start < added.length; start += LINES_PER_INSERT) {
		await store.insertLines(added.slice(start, start + LINES_PER_INSERT), RequestContext.currentUserId());
	}

	const lines = [...kept, ...(added as IBusinessDocumentLine[])];
	return lines.sort((first, second) => first.lineNo - second.lineNo);
}

async function deleteDroppedLines(
	store: IBusinessDocumentIndexStore,
	entry: IBusinessDocument,
	reported: IBusinessDocumentLineSnapshot[],
	stored: IBusinessDocumentLine[]
): Promise<void> {
	const reportedIds = new Set(reported.map((line) => line.sourceLineId));
	const dropped = stored.filter((line) => !reportedIds.has(line.sourceLineId));
	if (dropped.length > 0) {
		const droppedIds = dropped.map((line) => line.id as string);
		await store.deleteLines(entry, droppedIds);
	}
}

/** Writes a line its owner changed, and leaves one that already holds what the owner reports. */
async function updateLine(
	store: IBusinessDocumentIndexStore,
	stored: IBusinessDocumentLine,
	values: DocumentLineValues
): Promise<IBusinessDocumentLine> {
	const columns = Object.keys(values) as (keyof DocumentLineValues)[];
	const isUpToDate = columns.every((column) => (stored[column] ?? null) === values[column]);
	if (isUpToDate && !stored.deletedAt) {
		return stored;
	}
	await store.updateLine(stored, values);
	return { ...stored, ...values, deletedAt: null } as object as IBusinessDocumentLine;
}

function newLineOf(
	entry: IBusinessDocument,
	{ sourceLineId }: IBusinessDocumentLineSnapshot,
	values: DocumentLineValues
): NewIndexLine {
	return {
		...values,
		id: randomUUID(),
		tenantId: entry.tenantId as string,
		organizationId: entry.organizationId as string,
		documentId: entry.id as string,
		sourceLineId,
		state: BusinessDocumentLineState.OPEN,
		completedWithinTolerance: false
	};
}
