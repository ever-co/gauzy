import { FindOptionsWhere, IsNull } from 'typeorm';
import {
	IRecordLink,
	IRecordLinkView,
	IRecordRef,
	RecordLinkDirectionEnum,
	RecordLinkedByEnum
} from '@gauzy/contracts';
import { ResourceLink } from './resource-link.entity';

/** The conditions a read states: one set, a list of alternatives, or none. */
type LinkConditions = FindOptionsWhere<ResourceLink> | FindOptionsWhere<ResourceLink>[];

/**
 * Conditions that match only links to a URL, among those the given ones match. A condition the caller states on the
 * linked record is replaced: a link to a URL has none.
 *
 * @param where The caller's conditions.
 */
export function urlLinksOnly(where?: LinkConditions): LinkConditions {
	if (!Array.isArray(where)) {
		return { ...where, targetEntityId: IsNull() };
	}
	// An empty list of alternatives is no condition at all.
	return where.length
		? where.map((alternative) => urlLinksOnly(alternative) as FindOptionsWhere<ResourceLink>)
		: urlLinksOnly();
}

/** One of the two records of a link, in a form two references to the same record share. */
export function recordKey({ recordType, recordId }: IRecordRef): string {
	return `${recordType}:${recordId}`;
}

/** The link between two records a stored row holds. */
export function toRecordLink(row: ResourceLink): IRecordLink {
	return {
		id: row.id,
		source: { recordType: row.entity, recordId: row.entityId },
		target: { recordType: row.targetEntity, recordId: row.targetEntityId },
		role: row.role,
		linkedBy: row.linkedBy as RecordLinkedByEnum,
		organizationId: row.organizationId ?? null,
		createdByUserId: row.createdByUserId ?? null,
		createdAt: row.createdAt
	};
}

/**
 * A link as one of its two records sees it.
 *
 * @param link The link.
 * @param record The record that looks at it.
 */
export function viewedFrom(link: IRecordLink, record: IRecordRef): IRecordLinkView {
	return recordKey(link.source) === recordKey(record)
		? { ...link, direction: RecordLinkDirectionEnum.OUTGOING, other: link.target }
		: { ...link, direction: RecordLinkDirectionEnum.INCOMING, other: link.source };
}
