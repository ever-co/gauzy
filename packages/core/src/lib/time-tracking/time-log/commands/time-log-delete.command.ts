import { ICommand } from '@nestjs/cqrs';
import type { EntityManager } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { TimeLog } from './../time-log.entity';
import type { TimeLogHistoryOptions } from '../time-log-history.writer';

/** What a deletion checks before it deletes, and what it leaves. */
export interface TimeLogDeleteOptions {
	/**
	 * Checked in the deletion's transaction, on the entries as read there under their rows' locks (where the database
	 * locks rows), before any is deleted: a check that throws deletes no entry, and its error is the command's. The time
	 * slots the entries alone hold are deleted before it, so it is accepted only with `keepTimeSlots`: a command that
	 * gives it without is refused before anything is read or deleted.
	 */
	assertBeforeWrite?: (manager: EntityManager, stored: TimeLog[]) => Promise<void>;
	/** The entries' time slots are left as they are: the caller has linked them to the entry that keeps their time. */
	keepTimeSlots?: boolean;
}

export class TimeLogDeleteCommand implements ICommand {
	static readonly type = '[TimeLog] delete';

	/**
	 * @param history Given by the route through which a person deletes entries: records what each one held.
	 * @param options What the deletion checks under the entries' locks before deleting, and leaves.
	 */
	constructor(
		public readonly ids: ID | ID[] | TimeLog | TimeLog[],
		public readonly forceDelete = false,
		public readonly history?: TimeLogHistoryOptions,
		public readonly options: TimeLogDeleteOptions = {}
	) {}
}
