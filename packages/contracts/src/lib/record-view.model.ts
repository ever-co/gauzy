import { ActorTypeEnum, ID } from './base-entity.model';
import { IRecordRef } from './record-type.model';

/** The order a record timeline is read in. */
export enum RecordTimelineOrderEnum {
	NEWEST_FIRST = 'NEWEST_FIRST',
	OLDEST_FIRST = 'OLDEST_FIRST'
}

/** Who did what a timeline entry tells. */
export interface IRecordTimelineActor {
	type: ActorTypeEnum;
	userId?: ID | null;
	employeeId?: ID | null;
}

/** One dated item of a record's history, contributed by a timeline source. */
export interface IRecordTimelineEntry {
	/** Unique in the timeline: the source's key, a colon and the source's own id, for example `comment:<uuid>`. */
	id: string;
	/** What the entry is, one of its source's `kinds`: `comment`, `note`, `field_change`, `email`, `call`, … */
	kind: string;
	occurredAt: Date;
	title: string;
	body?: string | null;
	actor?: IRecordTimelineActor | null;
	/** Shown above the other entries (a pinned note). */
	isPinned?: boolean;
	/** The other record the entry comes from, when a source carries it over (a lead's history on its deal). */
	via?: IRecordRef | null;
	/** Where the entry opens, when it has a page of its own. */
	link?: string | null;
	/** What its kind needs to be drawn, such as a field change's values before and after. */
	data?: Record<string, unknown> | null;
}

/** A place in a timeline: entries are read in order of `occurredAt`, then of `id`. */
export interface IRecordTimelinePosition {
	occurredAt: Date;
	id: string;
}

/** Who reads a timeline: a source answers only the entries this person may see. */
export interface IRecordTimelineViewer {
	tenantId: ID;
	organizationId: ID;
	userId: ID;
	employeeId?: ID | null;
}

/** What a timeline source is asked for. */
export interface IRecordTimelineQuery {
	/** Only the entries after this place, in the reading order; from the start when absent. */
	after?: IRecordTimelinePosition | null;
	/** At most this many entries. */
	limit: number;
	/** Only entries of these kinds; every kind of the source when absent. */
	kinds?: string[] | null;
	/** Newest first when absent. */
	order?: RecordTimelineOrderEnum;
	viewer: IRecordTimelineViewer;
}

/** What contributes entries to the timeline of records (`RECORD_TIMELINE_SOURCES`). */
export interface IRecordTimelineSource {
	/** Unique among the sources: the first part of its entries' ids. */
	key: string;
	/** The kinds of entry it contributes. */
	kinds: string[];
	/**
	 * The entries of the record that the viewer may read, in the query's order, after its place, at most its limit.
	 * A record the source holds nothing about has no entries.
	 */
	list(ref: IRecordRef, query: IRecordTimelineQuery): Promise<IRecordTimelineEntry[]>;
}
