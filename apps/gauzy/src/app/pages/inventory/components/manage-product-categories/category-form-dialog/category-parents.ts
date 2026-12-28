import { ID, IProductCategoryTranslated } from '@gauzy/contracts';

/** A category as the list of all of them answers it: its name in the person's language, and its place in the tree. */
export interface ICategoryRow extends IProductCategoryTranslated {
	parentId?: ID | null;
	/** Its place among the categories under the same parent. */
	sortOrder?: number;
}

/** A category another one can be put under. */
export interface ICategoryParent {
	id: ID;
	name: string;
	/** 0 at the top level. */
	depth: number;
}

function bySortOrder(a: ICategoryRow, b: ICategoryRow): number {
	return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.name ?? '').localeCompare(b.name ?? '');
}

/**
 * The categories one may be put under, as the tree reads from top to bottom: all of them but the category itself and
 * everything under it. One whose parent is not in the list stands at the top level.
 */
export function possibleParents(categories: readonly ICategoryRow[], id: ID | null): ICategoryParent[] {
	const known = new Set(categories.map((category) => category.id));
	const sorted = [...categories].sort(bySortOrder);
	const placed = new Set<ID | undefined>(id ? [id] : []);
	const under = (parentId: ID | null, depth: number): ICategoryParent[] =>
		sorted
			.filter((category) => {
				const parent = category.parentId && known.has(category.parentId) ? category.parentId : null;
				return parent === parentId && !placed.has(category.id);
			})
			.flatMap((category) => {
				placed.add(category.id);
				const categoryId = category.id as ID;
				return [{ id: categoryId, name: category.name ?? '', depth }, ...under(categoryId, depth + 1)];
			});
	return under(null, 0);
}
