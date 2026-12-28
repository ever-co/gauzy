import { EntityMetadata, getMetadataArgsStorage } from 'typeorm';

/** The entity a relation decorator names, as a class. */
function targetOf(type: unknown): Function | undefined {
	return typeof type === 'function' ? (type as () => Function)() : undefined;
}

/** An entity class and the classes it extends, the most derived first. */
function lineageOf(entity: Function): Function[] {
	const lineage: Function[] = [];
	let current: Function = entity;
	while (current && current !== Function.prototype) {
		lineage.push(current);
		current = Object.getPrototypeOf(current);
	}
	return lineage;
}

/**
 * The slice of an entity's TypeORM metadata that a walk over its relations reads, built from the decorators the
 * platform registers. A spec about relations then follows the real entities without opening a data source.
 *
 * Import `core/entities/internal` before the entity, as every spec that loads one does.
 *
 * @param entity The entity class.
 * @returns Its name, its columns by property name and its relations, each leading to the same view of the entity it
 * lands on.
 */
export function relationGraphOf(entity: Function): EntityMetadata {
	const lineage = lineageOf(entity);
	const relations = getMetadataArgsStorage().relations.filter((relation) =>
		lineage.includes(relation.target as Function)
	);
	const columns = getMetadataArgsStorage().columns.filter((column) => lineage.includes(column.target as Function));

	return {
		name: entity.name,
		tableName: entity.name.toLowerCase(),
		columns: columns.map(({ propertyName }) => ({ propertyName })),
		findRelationWithPropertyPath: (propertyPath: string) => {
			const relation = relations.find(({ propertyName }) => propertyName === propertyPath);
			const target = targetOf(relation?.type);
			if (!target) {
				return undefined;
			}
			return {
				inverseEntityMetadata: relationGraphOf(target),
				isManyToMany: relation.relationType === 'many-to-many',
				isOneToMany: relation.relationType === 'one-to-many'
			};
		}
	} as unknown as EntityMetadata;
}

/** A relation of an entity: where it starts, its name and the entity it lands on. */
export interface IRelationEdge {
	from: string;
	property: string;
	to: string | undefined;
}

/** Every relation the platform's entities declare. */
export function relationEdges(): IRelationEdge[] {
	return getMetadataArgsStorage().relations.map((relation) => ({
		from: (relation.target as Function).name,
		property: relation.propertyName,
		to: targetOf(relation.type)?.name
	}));
}
