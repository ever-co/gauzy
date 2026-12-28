import { EntityManager as MikroOrmEntityManager, LockMode } from '@mikro-orm/core';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import { EntityManager as TypeOrmEntityManager, In, LessThanOrEqual } from 'typeorm';
import { IBusinessDocument, IBusinessDocumentLine, ID } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { BusinessDocument } from '../entities/business-document.entity';
import { BusinessDocumentLine } from '../entities/business-document-line.entity';
import { DocumentManager, isMikroOrmManager } from '../persistence/document-manager';
import { IDocumentScope } from '../persistence/document-scope';
import { DocumentHeaderValues, DocumentLineValues } from './document-snapshot.values';

/** The columns of a new entry. */
export type NewIndexEntry = DocumentHeaderValues &
	Required<Pick<IBusinessDocument, 'id' | 'type' | 'sourceId' | 'state' | 'rootId' | 'amendmentNo'>> &
	Required<Pick<IBusinessDocument, 'isOnHold' | 'isOutOfDate' | 'tenantId' | 'organizationId'>>;

/** The columns of a new line. */
export type NewIndexLine = DocumentLineValues &
	Required<Pick<IBusinessDocumentLine, 'id' | 'documentId' | 'sourceLineId' | 'tenantId' | 'organizationId'>> &
	Pick<IBusinessDocumentLine, 'state' | 'completedWithinTolerance'>;

/**
 * The statements of the index, once per ORM, all on the caller's transaction. A row is read from its table and answered
 * as its columns, whichever ORM read it, and every statement names the tenant.
 *
 * The unique rules of the index cover retired rows too, so what looks a row up before a write sees them.
 */
export interface IBusinessDocumentIndexStore {
	/** The live entry of a document of the scope's organization. */
	find(scope: IDocumentScope): Promise<IBusinessDocument | null>;
	/**
	 * The entry of a document, retired or not, of any organization of the tenant. The row is held until the transaction
	 * ends on PostgreSQL and MySQL; SQLite has no row locks and runs one writer at a time.
	 */
	lock(scope: IDocumentScope): Promise<IBusinessDocument | null>;
	insert(entry: NewIndexEntry, createdByUserId: ID | null): Promise<void>;
	/**
	 * Writes the owner's values on an entry whose version is not newer than theirs, and brings a retired entry back.
	 *
	 * @returns Whether the entry was written: not when a newer version was stored first.
	 */
	update(entry: IBusinessDocument, values: DocumentHeaderValues): Promise<boolean>;
	/** The lines of an entry, retired ones included, held like {@link lock} holds the entry. */
	lockLines(entry: IBusinessDocument): Promise<IBusinessDocumentLine[]>;
	insertLines(lines: NewIndexLine[], createdByUserId: ID | null): Promise<void>;
	updateLine(line: IBusinessDocumentLine, values: DocumentLineValues): Promise<void>;
	/** Deletes lines of an entry for good; what they rolled up goes with them. */
	deleteLines(entry: IBusinessDocument, lineIds: ID[]): Promise<void>;
}

export function indexStoreOf(manager: DocumentManager): IBusinessDocumentIndexStore {
	return isMikroOrmManager(manager) ? new MikroOrmIndexStore(manager) : new TypeOrmIndexStore(manager);
}

/** The databases TypeORM has row locks for; it refuses to ask SQLite for one. */
const ROW_LOCK_DATABASES: ReadonlySet<string> = new Set(['postgres', 'mysql', 'mariadb']);

class TypeOrmIndexStore implements IBusinessDocumentIndexStore {
	constructor(private readonly manager: TypeOrmEntityManager) {}

	async find(scope: IDocumentScope): Promise<IBusinessDocument | null> {
		return this.manager.findOne(BusinessDocument, { where: { ...scope } });
	}

	async lock({ tenantId, type, sourceId }: IDocumentScope): Promise<IBusinessDocument | null> {
		return this.manager.findOne(BusinessDocument, {
			where: { tenantId, type, sourceId },
			withDeleted: true,
			...this.rowLock()
		});
	}

	async insert(entry: NewIndexEntry, createdByUserId: ID | null): Promise<void> {
		await this.manager.insert(BusinessDocument, { ...entry, createdByUserId } as object);
	}

	async update({ id, tenantId }: IBusinessDocument, values: DocumentHeaderValues): Promise<boolean> {
		const notNewer = { id, tenantId, version: LessThanOrEqual(values.version) };
		const written = await this.manager.update(BusinessDocument, notNewer, { ...values, deletedAt: null } as object);
		return Boolean(written.affected);
	}

	async lockLines({ id, tenantId }: IBusinessDocument): Promise<IBusinessDocumentLine[]> {
		return this.manager.find(BusinessDocumentLine, {
			where: { documentId: id, tenantId },
			withDeleted: true,
			...this.rowLock()
		});
	}

	async insertLines(lines: NewIndexLine[], createdByUserId: ID | null): Promise<void> {
		await this.manager.insert(
			BusinessDocumentLine,
			lines.map((line) => ({ ...line, createdByUserId })) as object[]
		);
	}

	async updateLine({ id, tenantId }: IBusinessDocumentLine, values: DocumentLineValues): Promise<void> {
		await this.manager.update(BusinessDocumentLine, { id, tenantId }, { ...values, deletedAt: null } as object);
	}

	async deleteLines({ id, tenantId }: IBusinessDocument, lineIds: ID[]): Promise<void> {
		await this.manager.delete(BusinessDocumentLine, { id: In(lineIds), documentId: id, tenantId });
	}

	private rowLock(): { lock?: { mode: 'pessimistic_write' } } {
		const hasRowLocks = ROW_LOCK_DATABASES.has(this.manager.dataSource.options.type);
		return hasRowLocks ? { lock: { mode: 'pessimistic_write' } } : {};
	}
}

/** Reaches retired rows, which MikroORM's soft-delete filter keeps out of every statement. */
const WITH_RETIRED = { filters: { [SOFT_DELETABLE_FILTER]: false } };

/**
 * MikroORM's statements are native ones: they write `tenantId`, `organizationId` and `documentId` by those names, which
 * its mapping leaves to the relations beside them. They fill in no id, creation or update time by themselves, and run no
 * subscriber, which is what names the person who changed a row on TypeORM.
 */
class MikroOrmIndexStore implements IBusinessDocumentIndexStore {
	private readonly manager: MikroOrmEntityManager;

	constructor(manager: MikroOrmEntityManager) {
		this.manager = manager.getContext(false) as MikroOrmEntityManager;
	}

	async find(scope: IDocumentScope): Promise<IBusinessDocument | null> {
		const entry = await this.manager.findOne(BusinessDocument, { ...scope }, { disableIdentityMap: true });
		return entry && this.columnsOf(BusinessDocument, entry);
	}

	async lock({ tenantId, type, sourceId }: IDocumentScope): Promise<IBusinessDocument | null> {
		const entry = await this.manager.findOne(
			BusinessDocument,
			{ tenantId, type, sourceId },
			{ ...WITH_RETIRED, disableIdentityMap: true, lockMode: LockMode.PESSIMISTIC_WRITE }
		);
		return entry && this.columnsOf(BusinessDocument, entry);
	}

	async insert(entry: NewIndexEntry, createdByUserId: ID | null): Promise<void> {
		await this.manager.insert(BusinessDocument, { ...entry, createdByUserId, ...createdNow() } as object);
	}

	async update({ id, tenantId }: IBusinessDocument, values: DocumentHeaderValues): Promise<boolean> {
		const written = await this.manager.nativeUpdate(
			BusinessDocument,
			{ id, tenantId, version: { $lte: values.version } },
			{ ...values, deletedAt: null, ...updatedNow() } as object,
			WITH_RETIRED
		);
		return written > 0;
	}

	async lockLines({ id, tenantId }: IBusinessDocument): Promise<IBusinessDocumentLine[]> {
		const lines = await this.manager.find(
			BusinessDocumentLine,
			{ documentId: id, tenantId },
			{ ...WITH_RETIRED, disableIdentityMap: true, lockMode: LockMode.PESSIMISTIC_WRITE }
		);
		return lines.map((line) => this.columnsOf(BusinessDocumentLine, line));
	}

	async insertLines(lines: NewIndexLine[], createdByUserId: ID | null): Promise<void> {
		const rows = lines.map((line) => ({ ...line, createdByUserId, ...createdNow() }));
		await this.manager.insertMany(BusinessDocumentLine, rows as object[]);
	}

	async updateLine({ id, tenantId }: IBusinessDocumentLine, values: DocumentLineValues): Promise<void> {
		const written = { ...values, deletedAt: null, ...updatedNow() };
		await this.manager.nativeUpdate(BusinessDocumentLine, { id, tenantId }, written as object, WITH_RETIRED);
	}

	async deleteLines({ id, tenantId }: IBusinessDocument, lineIds: ID[]): Promise<void> {
		const ofEntry = { id: { $in: lineIds }, documentId: id, tenantId };
		await this.manager.nativeDelete(BusinessDocumentLine, ofEntry, WITH_RETIRED);
	}

	/** A row without the relations MikroORM hangs on it, each of which stands beside the id it was read from. */
	private columnsOf<T extends object>(entity: new () => T, row: T): T {
		const relations = this.manager
			.getMetadata()
			.get(entity.name)
			.relations.map((relation) => relation.name);
		const columns = Object.entries(row).filter(([name]) => !relations.includes(name as never));
		return Object.fromEntries(columns) as T;
	}
}

function createdNow(): { createdAt: Date; updatedAt: Date } {
	const now = new Date();
	return { createdAt: now, updatedAt: now };
}

function updatedNow(): { updatedAt: Date; updatedByUserId: ID | null } {
	return { updatedAt: new Date(), updatedByUserId: RequestContext.currentUserId() };
}
