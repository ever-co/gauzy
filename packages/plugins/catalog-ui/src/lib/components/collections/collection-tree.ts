import { ID } from '@gauzy/contracts';
import { ICatalogCollection } from '../../models/catalog.model';

/** A collection with the ones under it. */
export interface ICollectionNode {
	collection: ICatalogCollection;
	/** 0 for a collection at the top level. */
	depth: number;
	children: ICollectionNode[];
}

function bySortOrder(a: ICatalogCollection, b: ICatalogCollection): number {
	return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
}

/**
 * The collections as a tree, each level in its own order.
 *
 * Every collection is in it once: one whose parent is not in the list stands at the top level, and so does the first
 * of a ring of collections that name each other as parents, so none of them is out of reach.
 */
export function collectionTree(collections: readonly ICatalogCollection[]): ICollectionNode[] {
	const known = new Set(collections.map(({ id }) => id));
	const sorted = [...collections].sort(bySortOrder);
	const placed = new Set<ID>();
	const nodeOf = (collection: ICatalogCollection, depth: number): ICollectionNode => {
		placed.add(collection.id);
		const children = sorted
			.filter(({ id, parentId }) => parentId === collection.id && !placed.has(id))
			.map((child) => nodeOf(child, depth + 1));
		return { collection, depth, children };
	};
	const roots = sorted.filter(({ parentId }) => !parentId || !known.has(parentId)).map((root) => nodeOf(root, 0));
	for (const collection of sorted) {
		if (!placed.has(collection.id)) roots.push(nodeOf(collection, 0));
	}
	return roots;
}

/** The nodes one after the other, each followed by the ones under it. */
export function flatten(nodes: readonly ICollectionNode[]): ICollectionNode[] {
	return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/**
 * Where a collection may be put: under any other one but itself and those under it. A new collection may go anywhere.
 */
export function possibleParents(nodes: readonly ICollectionNode[], id: ID | null): ICollectionNode[] {
	return nodes.flatMap((node) => (node.collection.id === id ? [] : [node, ...possibleParents(node.children, id)]));
}
