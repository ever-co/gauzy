import { ForbiddenException } from '@nestjs/common';
import { canonicalizeFindOptionsRelations, normalizeRelationsToPaths } from '../core/utils';

/** The relations a report may be read with. */
export const REPORT_CATALOGUE_RELATIONS: ReadonlySet<string> = new Set(['category', 'category.reports']);

/** The relations a category may be read with. */
export const CATEGORY_CATALOGUE_RELATIONS: ReadonlySet<string> = new Set(['reports', 'reports.category']);

/**
 * The relations of a catalogue row that lead out of the catalogue: to the menu switches of every organization, and to
 * the people who filed the row. Catalogue rows have no tenant, so nothing would scope what is reached through them.
 */
const RELATIONS_OUT_OF_THE_CATALOGUE: ReadonlySet<string> = new Set([
	'reportOrganizations',
	'createdByUser',
	'updatedByUser',
	'deletedByUser'
]);

/**
 * Keeps the requested relations that stay inside the catalogue and drops the others, so a client that asks for more
 * still gets its reports.
 *
 * @param relations The `relations` of a read, in any form a query string carries them.
 * @param allowed The paths the read may load.
 * @returns The paths to load.
 */
export function relationsInsideCatalogue(relations: unknown, allowed: ReadonlySet<string>): string[] {
	const requested = normalizeRelationsToPaths(canonicalizeFindOptionsRelations(relations));
	return requested.filter((path) => allowed.has(path));
}

/**
 * Refuses a `where`, an `order` or a `select` that reaches out of the catalogue: which rows a condition answers would
 * tell whether a record of another tenant matches it.
 *
 * @param criterion The criterion in object form.
 * @throws ForbiddenException when it names a relation that leads out of the catalogue.
 */
export function assertInsideCatalogue(criterion: unknown): void {
	if (typeof criterion !== 'object' || criterion === null) {
		return;
	}
	for (const [key, value] of Object.entries(criterion)) {
		if (RELATIONS_OUT_OF_THE_CATALOGUE.has(key)) {
			throw new ForbiddenException(`The report catalogue cannot be read by '${key}'.`);
		}
		assertInsideCatalogue(value);
	}
}
