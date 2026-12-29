import { ICatalogCollection } from '../../models/catalog.model';
import { collection } from '../../testing/catalog-fixtures';
import { collectionTree, flatten, ICollectionNode, possibleParents } from './collection-tree';
import { fromFieldTime, slugOf, toFieldTime } from './collection-values';

jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());

/** The tree as text: a line per collection, a dash per level. */
function drawn(nodes: ICollectionNode[]): string[] {
	return flatten(nodes).map(({ collection: { id }, depth }) => '-'.repeat(depth) + id);
}

const SEASONS: ICatalogCollection[] = [
	collection('winter', { sortOrder: 2 }),
	collection('gloves', { parentId: 'winter', sortOrder: 1 }),
	collection('hats', { parentId: 'winter', sortOrder: 0 }),
	collection('wool', { parentId: 'hats' }),
	collection('summer', { sortOrder: 1 })
];

describe('collectionTree', () => {
	it('puts each collection under its parent, every level in its own order', () => {
		expect(drawn(collectionTree(SEASONS))).toEqual(['summer', 'winter', '-hats', '--wool', '-gloves']);
	});

	it('orders by name where the order is the same', () => {
		const same = [collection('b'), collection('c'), collection('a')];
		expect(drawn(collectionTree(same))).toEqual(['a', 'b', 'c']);
	});

	it('keeps a collection whose parent is not in the list, at the top level', () => {
		expect(drawn(collectionTree([collection('lost', { parentId: 'gone' })]))).toEqual(['lost']);
	});

	it('shows collections that name each other as parents once, instead of never or forever', () => {
		const ring = [collection('a', { parentId: 'b' }), collection('b', { parentId: 'a' })];
		expect(drawn(collectionTree(ring))).toEqual(['a', '-b']);
	});
});

describe('possibleParents', () => {
	const idsFor = (id: string | null) =>
		possibleParents(collectionTree(SEASONS), id).map(({ collection: parent }) => parent.id);

	it('leaves out the collection itself and everything under it', () => {
		expect(idsFor('winter')).toEqual(['summer']);
		expect(idsFor('hats')).toEqual(['summer', 'winter', 'gloves']);
	});

	it('offers every collection to a new one', () => {
		expect(idsFor(null)).toEqual(['summer', 'winter', 'hats', 'wool', 'gloves']);
	});
});

// cspell:disable
describe('slugOf', () => {
	it.each([
		['Summer sale 2027', 'summer-sale-2027'],
		['  Café & Crème!  ', 'cafe-creme'],
		['Зимние шапки', 'зимние-шапки'],
		['قبعات الشتاء', 'قبعات-الشتاء'],
		['***', '']
	])('makes %j into %j', (name, slug) => {
		expect(slugOf(name)).toBe(slug);
	});
});
// cspell:enable

describe('The times of a collection', () => {
	it('come back as the moment they were read from', () => {
		const moment = new Date(2027, 0, 5, 9, 30).toISOString();
		expect(toFieldTime(moment)).toBe('2027-01-05T09:30');
		expect(fromFieldTime(toFieldTime(moment))).toBe(moment);
	});

	it('are empty where none is set', () => {
		expect(toFieldTime(null)).toBe('');
		expect(fromFieldTime('')).toBeNull();
	});
});
