import { IURLMetaData } from './timesheet.model';
import { IBasePerEntityType, ID, OmitFields } from './base-entity.model';
import { IEmployeeEntityInput } from './employee.model';
import { IRecordRef } from './record-type.model';

/** Who made a link between two records. */
export enum RecordLinkedByEnum {
	/** A person linked them. */
	PERSON = 'PERSON',
	/** A feature linked them as part of its own work, for example a task it made from a record. */
	SYSTEM = 'SYSTEM',
	/** A matching rule linked them, for example a call by its phone number. */
	MATCH = 'MATCH',
	/** Something that arrived from outside brought the link with it. */
	INTAKE = 'INTAKE'
}

/** The roles of a record link every feature shares. A feature may state a role of its own instead. */
export enum RecordLinkRoleEnum {
	PRIMARY = 'PRIMARY',
	RELATED = 'RELATED'
}

/** A record link as one of its two records sees it. */
export enum RecordLinkDirectionEnum {
	/** The record is the source of the link. */
	OUTGOING = 'OUTGOING',
	/** The record is the target of the link. */
	INCOMING = 'INCOMING'
}

/**
 * A link a record carries, to a URL. The resource link routes answer these.
 *
 * Links between two records are kept in the same table, with the record link fields below and without a `url`. They are
 * answered as {@link IRecordLink} and by no resource link route.
 */
export interface IResourceLink extends IBasePerEntityType, IEmployeeEntityInput {
	title: string;
	url: string;
	metaData?: string | IURLMetaData;
	/** The record type of the linked record: a `BaseEntityEnum` value or a registered record type key. */
	targetEntity?: string | null;
	targetEntityId?: ID | null;
	/** How the two records are linked: a `RecordLinkRoleEnum` value or a feature's own role. */
	role?: string | null;
	linkedBy?: RecordLinkedByEnum | null;
}

/** The fields only a link between two records has. */
type RecordLinkFields = 'targetEntity' | 'targetEntityId' | 'role' | 'linkedBy';

export interface IResourceLinkCreateInput extends OmitFields<IResourceLink, RecordLinkFields> {}

export interface IResourceLinkUpdateInput extends Partial<
	OmitFields<IResourceLinkCreateInput, 'employee' | 'employeeId' | 'entity' | 'entityId'>
> {}

/** A link between two records, to be made. */
export interface IRecordLinkInput {
	source: IRecordRef;
	target: IRecordRef;
	/** `RELATED` when it is not stated. */
	role?: string;
	/**
	 * `PERSON` when it is not stated: the signed-in user links two records they may read. Every other value is the
	 * platform's own work, which is not held to what a user may read: never take it from a request.
	 */
	linkedBy?: RecordLinkedByEnum;
	/** The tenant of both records, for work done without a signed-in user. A request's own tenant always wins. */
	tenantId?: ID;
}

/** A link between two records, as it is answered to somebody who may read both. */
export interface IRecordLink {
	id: ID;
	source: IRecordRef;
	target: IRecordRef;
	role: string;
	linkedBy: RecordLinkedByEnum;
	organizationId?: ID | null;
	/** The user in whose request the link was made; empty when it was made outside any request. */
	createdByUserId?: ID | null;
	createdAt?: Date;
}

/** A link of one record: the link, the side the record is on, and the record on the other side. */
export interface IRecordLinkView extends IRecordLink {
	direction: RecordLinkDirectionEnum;
	other: IRecordRef;
}

/** Who removes a link between two records, stated as {@link IRecordLinkInput} states who makes one. */
export interface IRecordUnlinkOptions {
	/** `PERSON` when it is not stated: the signed-in user has to be able to read both records. */
	unlinkedBy?: RecordLinkedByEnum;
	tenantId?: ID;
}

export interface IRecordLinksQuery {
	/** The side the record is on; both when it is not stated. */
	direction?: RecordLinkDirectionEnum;
}
