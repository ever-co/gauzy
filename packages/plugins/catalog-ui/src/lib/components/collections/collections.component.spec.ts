jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());
jest.mock('@gauzy/ui-core/shared', () => jest.requireActual('../../testing/ui-core-stubs').sharedStubs());

import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { defer, Observable, of, Subject, switchMap, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	CollectionType,
	ICatalogCollection,
	ICatalogItem,
	ICollectionChange,
	PublicationStatus
} from '../../models/catalog.model';
import {
	ALL_PERMISSIONS,
	apiError,
	CHANNELS,
	collection,
	dialogsAnswering,
	ITEMS,
	render,
	SCOPE,
	textOf
} from '../../testing/catalog-fixtures';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { CollectionFormComponent } from './collection-form.component';
import { CollectionsComponent } from './collections.component';

const WINTER = collection('winter', { name: 'Winter', slug: 'winter' });
const HATS = collection('hats', { name: 'Hats', slug: 'hats', parentId: 'winter', status: PublicationStatus.DRAFT });
const SUMMER = collection('summer', { name: 'Summer', slug: 'summer', sortOrder: 5 });

/** The API with a memory: a set written is the set read after it. */
function catalogApi(collections: ICatalogCollection[]) {
	const sets = { products: ['mug', 'lamp'], variants: ['mug-red'], channels: [] as object[] };
	const products = () => sets.products.map((productId, position) => ({ productId, position }));
	const variants = () =>
		sets.variants.map((variantId, position) => ({
			variantId,
			position,
			variant: { id: variantId, productId: 'mug', options: [{ id: 'red', name: 'Red' }] }
		}));
	return {
		sets,
		items: jest.fn<Observable<ICatalogItem[]>, unknown[]>(() => of(ITEMS)),
		channels: jest.fn(() => of(CHANNELS)),
		collections: jest.fn(() => of([...collections])),
		createCollection: jest.fn((_scope: object, change: ICollectionChange) => {
			const created = collection('new-one', change as Partial<ICatalogCollection>);
			collections.push(created);
			return of(created);
		}),
		updateCollection: jest.fn((id: string, change: ICollectionChange) => {
			const at = collections.findIndex((one) => one.id === id);
			collections[at] = { ...collections[at], ...change } as ICatalogCollection;
			return of(collections[at]);
		}),
		deleteCollection: jest.fn((id: string) => {
			collections.splice(
				collections.findIndex((one) => one.id === id),
				1
			);
			return of(null);
		}),
		// Like a request, it is answered when it is sent, not when it is put together.
		collectionProducts: jest.fn(() => defer(() => of(products()))),
		replaceCollectionProducts: jest.fn((_id: string, ids: string[]) => {
			sets.products = ids;
			return of(products());
		}),
		collectionVariants: jest.fn(() => of(variants())),
		replaceCollectionVariants: jest.fn((_id: string, ids: string[]) => {
			sets.variants = ids;
			return of(variants());
		}),
		collectionChannels: jest.fn(() => of(sets.channels)),
		replaceCollectionChannels: jest.fn((_id: string, rows: object[]) => {
			sets.channels = rows;
			return of(rows);
		}),
		variants: jest.fn(() => of([]))
	};
}

async function open(query = '', collections = [WINTER, HATS, SUMMER], permissions = ALL_PERMISSIONS) {
	const api = catalogApi([...collections]);
	const dialogs = dialogsAnswering(true);
	const page = render(CollectionsComponent, {
		api,
		permissions,
		providers: [dialogs.provider, provideRouter([{ path: '', children: [] }])]
	});
	const router = TestBed.inject(Router);
	const settled = async () => {
		await page.fixture.whenStable();
		page.settle();
	};
	await router.navigateByUrl(`/${query}`);
	await settled();
	return { api, dialogs, page, router, settled };
}

/** The names of a list of members, in the order shown. */
function names(list: Element | null): string[] {
	return [...(list?.querySelectorAll('.name') ?? [])].map(textOf);
}

describe('The collections', () => {
	it('are a tree, each under its parent, with the state of each', async () => {
		const { api, page } = await open();
		expect(api.collections).toHaveBeenCalledWith(SCOPE);
		const top = [...(page.find('tree')?.querySelectorAll(':scope > ul > li') ?? [])];
		expect(top.map((node) => textOf(node.querySelector('a')))).toEqual(['Winter Active', 'Summer Active']);
		expect(textOf(top[0].querySelector('ul'))).toBe('Hats Draft');
		expect(page.text('choose')).toBe('Choose a collection to see what is in it');
	});

	it('open by a link that keeps the chosen one in the address', async () => {
		const { page, router, settled } = await open();
		page.click('node-hats');
		await settled();
		expect(router.url).toBe('/?collection=hats');
		expect(page.text('chosen')).toBe('Hats');
		expect(page.find('node-hats')?.getAttribute('aria-current')).toBe('true');
		expect(page.find('node-winter')?.hasAttribute('aria-current')).toBe(false);
	});

	it('say so when the one in the address is not there anymore', async () => {
		const { page } = await open('?collection=spring');
		expect(page.text('choose')).toBe('This collection is not there anymore');
	});

	it('say that there are none yet, and offer to make the first', async () => {
		const { page } = await open('', []);
		expect(page.text('empty')).toBe('No collections yet');
		expect(page.find('new')).not.toBeNull();
	});

	it('are made under the one that was open, with a link made of the name', async () => {
		const { api, page, router, settled } = await open('?collection=winter');
		page.click('new');
		await settled();
		page.type('name', 'Wool scarves');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		await settled();
		expect(api.createCollection).toHaveBeenCalledWith(SCOPE, {
			name: 'Wool scarves',
			slug: 'wool-scarves',
			description: null,
			parentId: 'winter',
			sortOrder: 0,
			status: PublicationStatus.DRAFT,
			startsAt: null,
			endsAt: null,
			isFeatured: false
		});
		expect(router.url).toBe('/?collection=new-one');
		expect(page.text('chosen')).toBe('Wool scarves');
	});

	it('move in the tree when the one they stand under changes', async () => {
		const { api, page, settled } = await open('?collection=hats');
		const form = page.fixture.debugElement.query(
			(one) => one.componentInstance instanceof CollectionFormComponent
		).componentInstance;
		form.form.controls.parentId.setValue(null);
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		await settled();
		expect(api.updateCollection).toHaveBeenCalledWith('hats', expect.objectContaining({ parentId: null }));
		const top = [...(page.find('tree')?.querySelectorAll(':scope > ul > li > a') ?? [])];
		expect(top.map(textOf)).toEqual(['Hats Draft', 'Winter Active', 'Summer Active']);
	});

	it('are deleted after a question that says what happens to the ones under them', async () => {
		const { api, dialogs, page, router, settled } = await open('?collection=winter');
		page.click('delete');
		await settled();
		const { context } = dialogs.open.mock.calls[0][1] as { context: { data: { message: string } } };
		expect(context.data.message).toBe(
			'Delete Winter? Its items stay in the catalog, and the collections right under it move to the top level.'
		);
		expect(api.deleteCollection).toHaveBeenCalledWith('winter');
		expect(router.url).toBe('/');
		expect(page.find('node-winter')).toBeNull();
	});

	it('do not call back a person who went on while one of them was saved or deleted', async () => {
		const { api, page, router, settled } = await open('?collection=winter');
		const saving = new Subject<ICatalogCollection>();
		api.updateCollection.mockReturnValue(saving);
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		page.click('node-summer');
		await settled();
		saving.next({ ...WINTER, name: 'Winter sale' });
		await settled();
		expect(router.url).toBe('/?collection=summer');
		expect(page.text('chosen')).toBe('Summer');

		const deleting = new Subject<null>();
		api.deleteCollection.mockReturnValue(deleting);
		page.click('delete');
		await router.navigateByUrl('/?collection=hats');
		page.fixture.destroy();
		deleting.next(null);
		await page.fixture.whenStable();
		expect(router.url).toBe('/?collection=hats');
	});

	it('say why one was not deleted beside that one only', async () => {
		const { api, page, settled } = await open('?collection=winter');
		api.deleteCollection.mockReturnValue(throwError(() => apiError(500, 'Not now.')));
		page.click('delete');
		expect(page.text('refused')).toContain('Not now.');
		page.click('node-summer');
		await settled();
		expect(page.find('refused')).toBeNull();

		const deleting = new Subject<null>();
		api.deleteCollection.mockReturnValue(deleting);
		page.click('delete');
		page.click('node-winter');
		await settled();
		deleting.error(apiError(500, 'Too late.'));
		page.settle();
		expect(page.text('chosen')).toBe('Winter');
		expect(page.find('refused')).toBeNull();
	});

	it('are only shown to a person who may not change them', async () => {
		const { page } = await open('?collection=winter', undefined, [
			PermissionsEnum.PRODUCTS_VIEW,
			PermissionsEnum.COLLECTIONS_VIEW,
			PermissionsEnum.CHANNELS_VIEW
		]);
		expect(names(page.find('members-products'))).toEqual(['Enamel mug', 'Desk lamp']);
		for (const control of ['new', 'delete', 'save', 'remove', 'picker-search', 'toggle']) {
			expect(page.find(control)).toBeNull();
		}
		expect((page.find('name') as HTMLInputElement).disabled).toBe(true);
	});
});

describe('The form of a collection', () => {
	it('leaves a link somebody typed alone when the name changes after it', async () => {
		const { api, page, settled } = await open('?collection=new');
		page.type('slug', 'sale');
		page.type('name', 'Clearance');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		await settled();
		expect(api.createCollection).toHaveBeenCalledWith(SCOPE, expect.objectContaining({ slug: 'sale' }));
	});

	it('is not sent without a name, or with an end before the start', async () => {
		const { api, page } = await open('?collection=winter');
		page.type('name', '  ');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		page.type('name', 'Winter');
		page.type('starts', '2027-02-01T10:00');
		page.type('ends', '2027-01-01T10:00');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		expect(page.text('ends-problem')).toBe('The end has to be after the start');
		expect(api.updateCollection).not.toHaveBeenCalled();
	});

	it('leaves the seconds of a time nobody changed as they are', async () => {
		const startsAt = '2027-01-01T05:00:00.000Z';
		const endsAt = '2027-01-31T04:59:59.999Z';
		const { api, page } = await open('?collection=winter', [{ ...WINTER, startsAt, endsAt }]);
		page.type('name', 'Winter sale');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		expect(api.updateCollection).toHaveBeenCalledWith(
			'winter',
			expect.objectContaining({ name: 'Winter sale', startsAt, endsAt })
		);
	});

	it('takes an end later in the minute it starts in', async () => {
		const startsAt = '2027-01-01T09:30:15.000Z';
		const endsAt = '2027-01-01T09:30:45.000Z';
		const { api, page } = await open('?collection=winter', [{ ...WINTER, startsAt, endsAt }]);
		page.type('name', 'Flash sale');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		expect(page.find('ends-problem')).toBeNull();
		expect(api.updateCollection).toHaveBeenCalledWith('winter', expect.objectContaining({ startsAt, endsAt }));
	});

	it('takes no more text while a new collection is being made, and goes on when it is refused', async () => {
		const { api, page } = await open('?collection=new');
		const making = new Subject<ICatalogCollection>();
		api.createCollection.mockReturnValue(making);
		const field = (test: string) => page.find(test) as HTMLInputElement;
		page.type('name', 'Clearance');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		page.settle();
		expect([field('name').disabled, field('description').disabled]).toEqual([true, true]);
		making.error(apiError(400, 'This link is taken.'));
		page.settle();
		expect([field('name').disabled, field('name').value]).toEqual([false, 'Clearance']);
		expect(textOf(page.find('collection-form'))).toContain('This link is taken.');
	});

	it('keeps what was typed while it was being saved', async () => {
		const { api, page, settled } = await open('?collection=winter');
		const description = () => (page.find('description') as HTMLTextAreaElement).value;
		const saving = new Subject<ICatalogCollection>();
		api.updateCollection.mockReturnValue(saving);
		page.type('name', 'Winter sale');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		page.type('description', 'Until the end of January');
		const saved = { ...WINTER, name: 'Winter sale' };
		api.collections.mockReturnValue(of([{ ...saved }, HATS, SUMMER]));
		saving.next(saved);
		await settled();
		expect(page.text('chosen')).toBe('Winter sale');
		expect(description()).toBe('Until the end of January');
		page.click('cancel');
		expect(description()).toBe('');
	});

	it('keeps what was typed and shows the reason when the API refuses', async () => {
		const { api, page } = await open('?collection=winter');
		api.updateCollection.mockReturnValue(throwError(() => apiError(400, 'This link is taken.')));
		page.type('slug', 'summer');
		page.find('collection-form')?.dispatchEvent(new Event('submit'));
		page.settle();
		expect(textOf(page.find('collection-form'))).toContain('The change was not saved. This link is taken.');
		expect((page.find('slug') as HTMLInputElement).value).toBe('summer');
	});
});

describe('The members of a collection', () => {
	it('are its items and its single variants, each in their order', async () => {
		const { page } = await open('?collection=winter');
		expect(names(page.find('members-products'))).toEqual(['Enamel mug', 'Desk lamp']);
		expect(names(page.find('members-variants'))).toEqual(['Enamel mug']);
		expect(textOf(page.find('members-variants')?.querySelector('.sub'))).toBe('Red');
	});

	it('get an item found by its name, at the end', async () => {
		const { api, page } = await open('?collection=winter');
		page.type('picker-search', 'oak ch');
		(page.find('picker-matches')?.querySelector('button') as HTMLButtonElement).click();
		page.settle();
		expect(api.replaceCollectionProducts).toHaveBeenCalledWith('winter', ['mug', 'lamp', 'chair']);
		expect(names(page.find('members-products'))).toEqual(['Enamel mug', 'Desk lamp', 'Oak chair']);
	});

	it('get the next item only once the last one is saved', async () => {
		const { api, page } = await open('?collection=winter');
		const saving = new Subject<{ productId: string; position: number }[]>();
		api.replaceCollectionProducts.mockReturnValueOnce(saving);
		page.type('picker-search', 'oak');
		const [chair, table] = [...(page.find('picker-matches')?.querySelectorAll('button') ?? [])];
		chair.click();
		page.settle();
		expect(table.getAttribute('aria-disabled')).toBe('true');
		table.click();
		expect(api.replaceCollectionProducts).toHaveBeenCalledTimes(1);
		saving.next(['mug', 'lamp', 'chair'].map((productId, position) => ({ productId, position })));
		page.settle();
		expect(table.getAttribute('aria-disabled')).toBe('false');
	});

	it('are searched only once they are there, and the picker says that it waits for them', async () => {
		const { api, page, settled } = await open('');
		const reading = new Subject<ICatalogItem[]>();
		api.items.mockReturnValue(reading);
		TestBed.inject(CatalogListsService).forget();
		page.click('node-winter');
		await settled();
		const picker = page.el.querySelector('ngx-item-picker') as HTMLElement;
		expect(page.find('loading', picker)).toBeNull();
		page.type('picker-search', 'oak');
		expect(page.find('loading', picker)).not.toBeNull();
		reading.next(ITEMS);
		page.settle();
		expect(page.find('loading', picker)).toBeNull();
		expect(names(page.find('picker-matches'))).toEqual(['Oak chair', 'Oak table']);
	});

	it('are taken out of the next collection once the last one is saved', async () => {
		const { api, page, settled } = await open('?collection=winter');
		const saving = new Subject<never>();
		api.replaceCollectionProducts.mockReturnValueOnce(saving);
		page.click('remove', page.find('members-products'));
		page.click('node-summer');
		await settled();
		page.click('remove', page.find('members-products'));
		expect(api.replaceCollectionProducts).toHaveBeenCalledTimes(1);
		saving.error(apiError(500, 'Winter was not saved.'));
		page.settle();
		expect(api.replaceCollectionProducts).toHaveBeenLastCalledWith('summer', ['lamp']);
		expect(names(page.find('members-products'))).toEqual(['Desk lamp']);
		expect(page.find('refused')).toBeNull();
	});

	it('stay out when another one is taken out after a look at another collection', async () => {
		const { api, page, settled } = await open('?collection=winter');
		const saving = new Subject<void>();
		const write = api.replaceCollectionProducts.getMockImplementation() as (id: string, ids: string[]) => never;
		api.replaceCollectionProducts.mockImplementationOnce(
			(id, ids) => saving.pipe(switchMap(() => write(id, ids))) as never
		);
		page.click('remove', page.find('members-products'));
		for (const node of ['node-summer', 'node-winter']) {
			page.click(node);
			await settled();
		}
		expect(names(page.find('members-products'))).toEqual(['Enamel mug', 'Desk lamp']);
		const [, lamp] = page.find('members-products')?.querySelectorAll('li') ?? [];
		page.click('remove', lamp);
		saving.next();
		page.settle();
		expect(api.sets.products).toEqual([]);
		expect(page.find('no-members-products')).not.toBeNull();
	});

	it('change places, and leave', async () => {
		const { api, page } = await open('?collection=winter');
		page.click('down', page.find('members-products'));
		expect(api.replaceCollectionProducts).toHaveBeenLastCalledWith('winter', ['lamp', 'mug']);
		page.click('remove', page.find('members-products'));
		expect(api.replaceCollectionProducts).toHaveBeenLastCalledWith('winter', ['mug']);
	});

	it('keep what somebody else added since the list was read', async () => {
		const { api, page } = await open('?collection=winter');
		api.sets.products = ['mug', 'lamp', 'table'];
		page.click('remove', page.find('members-products'));
		expect(api.replaceCollectionProducts).toHaveBeenCalledWith('winter', ['lamp', 'table']);
	});

	it('of one decided by rules are not offered for change, and the page says why', async () => {
		const rules = collection('rules', { type: CollectionType.RULE_BASED });
		const { api, page } = await open('?collection=rules', [rules]);
		expect(page.text('rules')).toContain('Rules decide which items are in this collection');
		expect(page.find('members-products')).toBeNull();
		expect(api.collectionProducts).not.toHaveBeenCalled();
	});
});

describe('The channels of a collection', () => {
	it('are published one by one, the rows of the others sent back as they were', async () => {
		const { api, page } = await open('?collection=winter');
		page.click('toggle', page.find('channel-web'));
		page.click('toggle', page.find('channel-pos'));
		expect(api.replaceCollectionChannels).toHaveBeenLastCalledWith('winter', [
			{ channelId: 'web', status: PublicationStatus.ACTIVE },
			{ channelId: 'pos', status: PublicationStatus.ACTIVE }
		]);
	});

	it('show nothing of a draft, and the page says so', async () => {
		const { page } = await open('?collection=hats');
		expect(page.text('hidden')).toBe('No channel shows this collection until its state is Active.');
	});
});
