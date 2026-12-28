import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ID } from '@gauzy/contracts';

/** What the check needs of a CRUD service. */
interface IReadsRowById {
	findOneByIdString(id: ID, options?: { withDeleted?: boolean }): Promise<unknown>;
}

/**
 * Refuses a create that names a stored row, a removed one included. `create` of the CRUD base writes the row its id
 * names, so a create route that passes its body on unchecked would edit that row without the rules of its update.
 * An id no row has is kept for the new one.
 *
 * The row is read as the caller. A row hidden from them passes here, and the CRUD base refuses to write it.
 *
 * @param service The service of the rows.
 * @param id The id the body states, if any.
 * @param refusal What the caller is told.
 * @throws BadRequestException When a row has this id.
 */
export async function assertNamesNoStoredRow(
	service: IReadsRowById,
	id: ID | undefined,
	refusal: string
): Promise<void> {
	if (!id) {
		return;
	}
	try {
		await service.findOneByIdString(id, { withDeleted: true });
	} catch (error) {
		if (error instanceof NotFoundException) {
			return;
		}
		throw error;
	}
	throw new BadRequestException(refusal);
}
