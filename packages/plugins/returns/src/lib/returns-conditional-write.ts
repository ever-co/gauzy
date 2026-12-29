import { NotFoundException } from '@nestjs/common';
import { readAffectedRows } from '@gauzy/core';

/**
 * Runs a write predicated on the status a decision was read in, and tells whether it landed.
 *
 * @param write The conditional write, made through the scoped CRUD update.
 * @returns False when the row had left that status, in which case nothing was written.
 */
export async function conditionalWriteLanded(write: () => Promise<unknown>): Promise<boolean> {
	try {
		// Whichever ORM and driver answered: a count read as zero would be a refusal of a write that landed.
		return readAffectedRows(await write()) > 0;
	} catch (error) {
		// The scoped update reads the row under the same criteria first; a row whose status moved on reads as
		// missing there, which is the same lost race as a statement that changed no row.
		if (error instanceof NotFoundException) {
			return false;
		}

		throw error;
	}
}
