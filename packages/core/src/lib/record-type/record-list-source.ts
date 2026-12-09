import type { IRecordReader, RecordReadScope } from './record-access';

/**
 * How the shared list reads the records of one type.
 *
 * What a list may filter, sort, select and search by is the query schema the record type names (`querySchema`);
 * this adds what a list needs beyond it.
 */
export interface IRecordListSource {
	/** The key of the record type it lists. */
	readonly recordType: string;
	/** The field that titles a record in a list. */
	readonly titleField: string;
	/** The field that holds a record's image, for a type whose records have one. */
	readonly imageField?: string;
	/** The field that holds a record's parent, for a type whose records form a tree. */
	readonly parentField?: string;
	/** The events a record of the type changes with, which a live list listens to. */
	readonly events: readonly string[];
	/**
	 * The records a reader may read. Applied after every filter a view, a share or a search states, so none of them
	 * reaches a record the type's own routes would not answer to that reader.
	 */
	readScope(reader: IRecordReader): Promise<RecordReadScope>;
}
