import { BadRequestException } from '@nestjs/common';
import { EntityMetadata } from 'typeorm';

/** One condition of the caller: the property it names, its value, and its column in each entity it applies to. */
export interface SyncedProjectsCondition {
	readonly property: string;
	readonly value: unknown;
	readonly columns: readonly string[];
}

/**
 * The conditions the `where` of the synced projects list states. Each applies to every entity given (the project,
 * and its repository where it is joined) and is written into the query as a column name, so a key that is not a
 * column of all of them is refused: left out, the list would answer more rows than were asked for.
 *
 * @param where The caller's conditions, as the query string carries them.
 * @param entities The entities the conditions apply to.
 * @throws BadRequestException For a key that is not a column of every entity, or a value that is not a plain one.
 */
export function syncedProjectsConditionsOf(
	where: object | null | undefined,
	entities: ReadonlyArray<EntityMetadata | undefined>
): SyncedProjectsCondition[] {
	const conditions: SyncedProjectsCondition[] = [];
	for (const [property, value] of Object.entries(where ?? {})) {
		const columns = entities.map((metadata) => columnOf(metadata, property));
		const isPlainValue = value === null || typeof value !== 'object';
		if (!isPlainValue) {
			throw new BadRequestException(`Invalid value for where.${property}`);
		}
		conditions.push({ property, value, columns });
	}
	return conditions;
}

function columnOf(metadata: EntityMetadata | undefined, property: string): string {
	// A virtual column is the join column of a relation, found under the relation's name
	const column = metadata?.columns.find((candidate) => candidate.propertyPath === property && !candidate.isVirtual);
	if (!column) {
		throw new BadRequestException(`The synced projects cannot be filtered by where.${property}`);
	}
	return column.databaseName;
}
