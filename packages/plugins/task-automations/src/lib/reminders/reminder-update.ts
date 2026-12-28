import { FindOptionsWhere, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Reminder } from './reminder.entity';

/** What a write changes of a reminder. A nullable column is cleared with `null`, which its entity type leaves out. */
export type ReminderPatch = { [Column in keyof Reminder]?: Reminder[Column] | null };

/**
 * Changes the reminders that are still as the caller read them.
 *
 * @returns How many rows it changed: none when another process, or the person, was there first.
 */
export async function updateReminders(
	reminders: Repository<Reminder>,
	asRead: FindOptionsWhere<Reminder>,
	patch: ReminderPatch
): Promise<number> {
	const result = await reminders.update(asRead, patch as QueryDeepPartialEntity<Reminder>);
	return result.affected ?? 0;
}
