import { ID, IOutboxWriteInput } from '@gauzy/contracts';

/** What a write did to a record, as the last segment of its event name. */
export enum RecordChangeAction {
	CREATED = 'created',
	UPDATED = 'updated',
	DELETED = 'deleted'
}

/**
 * A core record type whose writes are told of as `<record_type>.created`, `.updated` and `.deleted`.
 */
export interface IRecordChangeType {
	/** The entity class, which is what a MikroORM subscriber names the entities it listens to by. */
	readonly entityName: string;
	/** The table, which names the record type and leads its event names. */
	readonly recordType: string;
	/**
	 * The ids of the records this one points at, carried by each of its events beside its own id. Ids only: a
	 * consumer reads anything else through the API, under its own permissions.
	 */
	readonly referenceFields: readonly string[];
}

/**
 * The core record types that publish no events of their own. Each event names the changed record and the records it
 * points at by id, and an update lists the fields it changed by name, never their values: an email address or a pay
 * rate never leaves in a payload.
 */
export const RECORD_CHANGE_TYPES: readonly IRecordChangeType[] = [
	{
		entityName: 'Employee',
		recordType: 'employee',
		referenceFields: ['userId', 'contactId', 'organizationPositionId']
	},
	{
		entityName: 'OrganizationTeamEmployee',
		recordType: 'organization_team_employee',
		referenceFields: ['organizationTeamId', 'employeeId', 'roleId']
	},
	{
		entityName: 'OrganizationProjectEmployee',
		recordType: 'organization_project_employee',
		referenceFields: ['organizationProjectId', 'employeeId', 'roleId']
	},
	{ entityName: 'TimeOffRequest', recordType: 'time_off_request', referenceFields: ['policyId', 'documentId'] },
	{
		entityName: 'Expense',
		recordType: 'expense',
		referenceFields: ['employeeId', 'vendorId', 'categoryId', 'projectId', 'organizationContactId']
	},
	{
		entityName: 'Candidate',
		recordType: 'candidate',
		referenceFields: ['userId', 'employeeId', 'contactId', 'organizationPositionId', 'sourceId']
	}
];

/**
 * Record types that tell of their own changes: time entries through their `time_log.*` facts, timesheets through
 * `time_tracking.timesheet.status_changed`. One change has one event name, so these never get record-change events.
 */
export const RECORD_TYPES_WITH_OWN_EVENTS: readonly string[] = ['time_log', 'timesheet'];

/**
 * Columns every write stamps on its own, so a change of them alone is no change of the record. `deletedAt` is not one
 * of them: setting it deletes the record, and clearing it restores it, which is an update.
 */
const BOOKKEEPING_FIELDS: ReadonlySet<string> = new Set([
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId'
]);

/** The column a soft deletion sets and a restoration clears. */
const DELETED_AT_FIELD = 'deletedAt';

const RECORD_CHANGE_TYPES_BY_TABLE: ReadonlyMap<string, IRecordChangeType> = new Map(
	RECORD_CHANGE_TYPES.filter((type) => !RECORD_TYPES_WITH_OWN_EVENTS.includes(type.recordType)).map((type) => [
		type.recordType,
		type
	])
);

/**
 * One write of one record, as a subscriber saw it.
 */
export interface IRecordChange {
	readonly type: IRecordChangeType;
	readonly action: RecordChangeAction;
	/** The record as the write left it: its columns, and the relations it was written with. */
	readonly record: Readonly<Record<string, unknown>>;
	/** The columns an update changed, by name; empty for a creation and a deletion. */
	readonly changedFields: readonly string[];
}

/** Whose change it is: the tenant and organization the record belongs to, and its type. */
export interface IRecordChangeScope {
	readonly tenantId: ID;
	readonly organizationId: ID;
	readonly recordType: string;
}

/**
 * The record type a table holds, when its writes are told of as record changes.
 *
 * @param tableName The table an ORM wrote to.
 * @returns The record type, or undefined for any other table.
 */
export function recordChangeTypeOf(tableName: string | undefined): IRecordChangeType | undefined {
	if (!tableName) {
		return undefined;
	}
	return RECORD_CHANGE_TYPES_BY_TABLE.get(tableName);
}

/**
 * @param recordType The record type.
 * @param action What the write did.
 * @returns `<record_type>.<action>`.
 */
export function recordChangeEventName(recordType: string, action: RecordChangeAction): string {
	return `${recordType}.${action}`;
}

/**
 * The changed columns an update reports, without the bookkeeping columns, each once and in name order, so that both
 * ORMs report one change alike.
 *
 * @param fields The column names an ORM reported.
 * @returns The changed fields.
 */
export function recordChangedFields(fields: readonly string[]): string[] {
	const tracked = new Set(fields.filter((field) => !BOOKKEEPING_FIELDS.has(field)));
	return [...tracked].sort();
}

/**
 * The change of an update. An update that sets `deletedAt` is a soft deletion, which is how MikroORM writes every
 * removal of these records, and tells of no changed fields.
 *
 * @param type The record type.
 * @param record The record as the write left it.
 * @param changedFields The changed fields (see {@link recordChangedFields}).
 * @returns The change.
 */
export function recordUpdate(
	type: IRecordChangeType,
	record: Readonly<Record<string, unknown>>,
	changedFields: readonly string[]
): IRecordChange {
	const setsDeletedAt = changedFields.includes(DELETED_AT_FIELD);
	const isDeleted = record[DELETED_AT_FIELD] !== null && record[DELETED_AT_FIELD] !== undefined;
	if (setsDeletedAt && isDeleted) {
		return { type, action: RecordChangeAction.DELETED, record, changedFields: [] };
	}
	return { type, action: RecordChangeAction.UPDATED, record, changedFields };
}

/**
 * The change of a soft deletion's undoing: an update of `deletedAt`.
 *
 * @param type The record type.
 * @param record The restored record.
 * @returns The change.
 */
export function recordRestoration(type: IRecordChangeType, record: Readonly<Record<string, unknown>>): IRecordChange {
	return { type, action: RecordChangeAction.UPDATED, record, changedFields: [DELETED_AT_FIELD] };
}

/**
 * The id a record holds in a field, or through the relation of that field (`employee.id` for `employeeId`), which is
 * where a write that sets the relation alone leaves it.
 *
 * @param record The record as the write left it.
 * @param field The id field.
 * @returns The id, or null.
 */
export function recordReferenceId(record: Readonly<Record<string, unknown>>, field: string): ID | null {
	const value = record[field];
	if (isId(value)) {
		return value;
	}
	const relation = record[field.replace(/Id$/, '')] as { id?: unknown } | null | undefined;
	if (isId(relation?.id)) {
		return relation.id;
	}
	return null;
}

/**
 * The tenant, organization and type of a change, when the record states its tenant and organization. Without them
 * the outbox would take the request's, and an event stored with no organization is delivered to the webhooks of every
 * organization of the tenant.
 *
 * @param change The change.
 * @returns The scope, or undefined.
 */
export function recordChangeScopeOf(change: IRecordChange): IRecordChangeScope | undefined {
	const tenantId = recordReferenceId(change.record, 'tenantId');
	const organizationId = recordReferenceId(change.record, 'organizationId');
	if (!tenantId || !organizationId) {
		return undefined;
	}
	return { tenantId, organizationId, recordType: change.type.recordType };
}

/**
 * The outbox row of a change, under its record as the aggregate, so one record's events keep their order.
 *
 * @param change The change.
 * @param scope Its scope.
 * @returns The outbox row, or undefined when the record has no id.
 */
export function recordChangeOutboxInput(
	change: IRecordChange,
	scope: IRecordChangeScope
): IOutboxWriteInput | undefined {
	const recordId = recordReferenceId(change.record, 'id');
	if (!recordId) {
		return undefined;
	}
	return {
		name: recordChangeEventName(change.type.recordType, change.action),
		aggregateType: change.type.recordType,
		aggregateId: recordId,
		data: recordChangeData(change, recordId),
		tenantId: scope.tenantId,
		organizationId: scope.organizationId
	};
}

/**
 * What a record-change event carries: the record's type and id, the ids of the records it points at, and the
 * names of the fields an update changed.
 */
function recordChangeData(change: IRecordChange, recordId: ID): Record<string, string | string[] | null> {
	const data: Record<string, string | string[] | null> = { recordType: change.type.recordType, recordId };
	for (const field of change.type.referenceFields) {
		data[field] = recordReferenceId(change.record, field);
	}
	data.changedFields = [...change.changedFields];
	return data;
}

function isId(value: unknown): value is ID {
	return typeof value === 'string' && value.length > 0;
}
