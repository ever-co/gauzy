import { randomUUID } from 'node:crypto';
import { EntityManager as MikroOrmEntityManager } from '@mikro-orm/core';
import { isBetterSqlite3, isSqlite } from '@gauzy/config';
import {
	ActionTypeEnum,
	ActorTypeEnum,
	DOCUMENT_HISTORY_ENTITY_PREFIX,
	IActivityLogUpdatedValues,
	ID
} from '@gauzy/contracts';
import { ActivityLog, RequestContext } from '@gauzy/core';
import { DocumentManager, isMikroOrmManager } from '../persistence/document-manager';
import { IDocumentScope } from '../persistence/document-scope';

/** The columns the activity log lists changes from; left out when there is nothing to compare with. */
export interface IHistoryRowChanges {
	updatedFields?: string[];
	previousValues?: IActivityLogUpdatedValues[];
	updatedValues?: IActivityLogUpdatedValues[];
}

/** The JSON columns of an activity row that the engine writes. */
interface IHistoryRowJson<TData> extends IHistoryRowChanges {
	data: TData;
}

/** An activity row of the engine, before it is written. */
export interface IHistoryRow<TData> extends IHistoryRowJson<TData> {
	action: ActionTypeEnum;
	actorType: ActorTypeEnum;
	/** The person who acted, when they are an employee; none for an agent or the platform. */
	employeeId: ID | null;
}

/** An activity row of the engine, as the history reads it. */
export interface IStoredHistoryRow<TData> {
	createdAt: Date;
	actorType: ActorTypeEnum;
	data: TData;
}

/** SQLite keeps the JSON columns of an activity row as text, and the platform writes them serialized there. */
function jsonColumns(columns: object): object {
	if (!isSqlite() && !isBetterSqlite3()) {
		return columns;
	}
	return Object.fromEntries(Object.entries(columns).map(([column, value]) => [column, JSON.stringify(value)]));
}

/** Text when nothing parsed it on the way out of SQLite; the platform's subscriber does in a running application. */
function parsed<TData>(data: unknown): TData {
	return typeof data === 'string' ? JSON.parse(data) : (data as TData);
}

/**
 * The activity rows of one document: `document.<type>` is the entity, the owner's id the entity id. The prefix keeps
 * them out of the general activity log, and apart from the rows the platform writes for a record of the same name:
 * MySQL compares names without case, so the type `invoice` alone would also find the rows of `Invoice`.
 */
function rowsOfDocument({ tenantId, organizationId, type, sourceId }: IDocumentScope) {
	return { tenantId, organizationId, entity: `${DOCUMENT_HISTORY_ENTITY_PREFIX}${type}`, entityId: sourceId };
}

/**
 * Appends one row to the platform's activity log, on the caller's transaction.
 *
 * The time is stated rather than left to the database: PostgreSQL's default is the start of the transaction and SQLite's
 * is cut to the second, so two actions on one document could not be told apart.
 */
export async function insertHistoryRow<TData>(
	manager: DocumentManager,
	scope: IDocumentScope,
	{ action, actorType, employeeId, ...json }: IHistoryRow<TData>
): Promise<void> {
	const now = new Date();
	const row: object = {
		...rowsOfDocument(scope),
		...jsonColumns(json),
		id: randomUUID(),
		action,
		actorType,
		employeeId,
		createdByUserId: RequestContext.currentUserId(),
		createdAt: now,
		updatedAt: now
	};
	if (isMikroOrmManager(manager)) {
		await (manager.getContext(false) as MikroOrmEntityManager).insert(ActivityLog, row);
		return;
	}
	await manager.insert(ActivityLog, row);
}

/** The activity rows the engine wrote for a document, the oldest first. */
export async function findHistoryRows<TData>(
	manager: DocumentManager,
	scope: IDocumentScope
): Promise<IStoredHistoryRow<TData>[]> {
	const where: object = rowsOfDocument(scope);
	const rows = isMikroOrmManager(manager)
		? await manager.find(ActivityLog, where, { disableIdentityMap: true, orderBy: { createdAt: 'asc' } })
		: await manager.find(ActivityLog, { where, order: { createdAt: 'ASC' } });
	return rows.map((row) => ({
		createdAt: row.createdAt as Date,
		actorType: row.actorType as ActorTypeEnum,
		data: parsed<TData>(row.data)
	}));
}
