jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());
jest.mock('@gauzy/ui-core/shared', () => jest.requireActual('../../testing/ui-core-stubs').sharedStubs());

import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject, Observable, of, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { ImageAssetService } from '@gauzy/ui-core/core';
import { ICatalogItem, ICatalogScope, ICatalogVariant, PublicationStatus } from '../../models/catalog.model';
import {
	ALL_PERMISSIONS,
	answering,
	apiError,
	CHANNELS,
	item,
	ITEMS,
	render,
	SCOPE,
	storeWith,
	textOf
} from '../../testing/catalog-fixtures';
import { CatalogShellComponent } from '../shell/catalog-shell.component';
import { VariantMediaComponent } from '../variant-media/variant-media.component';
import { CatalogItemComponent } from './catalog-item.component';
import { CatalogItemsComponent } from './catalog-items.component';

describe('The items', () => {
	function open(items: ICatalogItem[]) {
		const api = { items: jest.fn(() => of(items)) };
		const page = render(CatalogItemsComponent, { api });
		const names = () => [...(page.find('items')?.querySelectorAll('.name') ?? [])].map(textOf);
		return { api, page, names };
	}

	it('are found by name or code, and lead to their own page', () => {
		const { page, names } = open(ITEMS);
		expect(names()).toEqual(['Desk lamp', 'Enamel mug', 'Oak chair', 'Oak table']);
		page.type('search', 'OAK');
		expect(names()).toEqual(['Oak chair', 'Oak table']);
		expect(page.text('count')).toBe('2 of 4 items');
		page.type('search', 'mug-code');
		expect(names()).toEqual(['Enamel mug']);
		expect(page.find('items')?.querySelector('a')?.getAttribute('href')).toBe('/pages/catalog/items/mug');
	});

	it('name the ones that no channel can sell', () => {
		const { page } = open([item('a', 'Lamp', { notSold: 'DISABLED' }), item('b', 'Mug', { notSold: 'DRAFT' })]);
		expect(textOf(page.find('items'))).toContain('Turned off');
		expect(textOf(page.find('items'))).toContain('Draft');
	});

	it('come fifty at a time', () => {
		const many = Array.from({ length: 120 }, (_, index) => item(`i${index}`, `Item ${1000 + index}`));
		const { page, names } = open(many);
		expect(names()).toHaveLength(50);
		page.click('more');
		page.click('more');
		expect(names()).toHaveLength(120);
		expect(page.find('more')).toBeNull();
	});

	it('are read again only when asked for', () => {
		const { api, page } = open(ITEMS);
		page.type('search', 'oak');
		expect(api.items).toHaveBeenCalledTimes(1);
		page.click('refresh');
		expect(api.items).toHaveBeenCalledTimes(2);
	});

	it('lead to the inventory while there are none', () => {
		const { page } = open([]);
		expect(page.text('empty')).toBe('No items yet. Add the first one under Inventory.');
	});
});

describe('One item', () => {
	const ON_WEB = [{ channelId: 'web', status: PublicationStatus.ACTIVE }];

	function open(shown: Partial<ICatalogItem> = {}, permissions = ALL_PERMISSIONS) {
		const store = storeWith(permissions);
		const params = new BehaviorSubject(convertToParamMap({ productId: 'mug' }));
		const api = {
			item: jest.fn((_scope: ICatalogScope, id: string) =>
				of(item(id, id === 'mug' ? 'Enamel mug' : 'Desk lamp', shown))
			),
			items: jest.fn(() => of(ITEMS)),
			channels: jest.fn(() => of(CHANNELS)),
			productChannels: jest.fn(() => of(ON_WEB)),
			relations: jest.fn(() => of([])),
			variants: jest.fn<Observable<ICatalogVariant[]>, unknown[]>(() =>
				of([
					{ id: 'red', productId: 'mug', options: [{ id: 'o1', name: 'Red' }] },
					{ id: 'blue', productId: 'mug', options: [{ id: 'o2', name: 'Blue' }] }
				])
			),
			variantChannels: answering([]),
			replaceVariantChannels: jest.fn((_id: string, rows: object[]) => of(rows)),
			variantMedia: jest.fn(() => of([])),
			variantTags: jest.fn(() => of([]))
		};
		TestBed.overrideComponent(VariantMediaComponent, {
			set: { providers: [{ provide: ImageAssetService, useValue: {} }] }
		});
		const page = render(CatalogItemComponent, {
			api,
			store,
			providers: [{ provide: ActivatedRoute, useValue: { paramMap: params } }]
		});
		return { api, page, params, store };
	}

	it('shows where it is sold and leads to the inventory page that edits it', () => {
		const { page } = open();
		expect(page.text('name')).toBe('Enamel mug');
		expect(textOf(page.find('channel-web'))).toContain('Published');
		expect(page.find('inventory')?.getAttribute('href')).toBe('/pages/organization/inventory/edit/mug');
		expect(page.find('not-sold')).toBeNull();
	});

	it('says that a draft is sold nowhere, whatever is published', () => {
		const { page } = open({ notSold: 'DRAFT' });
		expect(page.text('not-sold')).toContain('This item is a draft');
	});

	it('opens one variant at a time', () => {
		const { api, page } = open();
		expect(page.find('variant-panels')).toBeNull();
		page.click('variant-red');
		expect(api.variantChannels).toHaveBeenLastCalledWith('red');
		page.click('variant-blue');
		expect(api.variantChannels).toHaveBeenLastCalledWith('blue');
		expect(page.el.querySelectorAll('[data-test="variant-panels"]')).toHaveLength(1);
		expect(page.find('variant-red')?.getAttribute('aria-expanded')).toBe('false');
		page.click('variant-blue');
		expect(page.find('variant-panels')).toBeNull();
	});

	it('gives a variant the channels of the item to start from', () => {
		const { api, page } = open();
		page.click('variant-red');
		page.click('variant-mode-change');
		expect(api.replaceVariantChannels).toHaveBeenCalledWith(
			'red',
			expect.arrayContaining([{ channelId: 'web', status: PublicationStatus.ACTIVE }])
		);
	});

	it('changes with the address', () => {
		const { page, params } = open();
		page.click('variant-red');
		params.next(convertToParamMap({ productId: 'lamp' }));
		page.settle();
		expect(page.text('name')).toBe('Desk lamp');
		expect(page.find('variant-panels')).toBeNull();
	});

	it('goes when another organization is chosen, whose item it is not', () => {
		const { api, page, store } = open();
		expect(api.item).toHaveBeenLastCalledWith(SCOPE, 'mug', 'en');
		api.item.mockReturnValue(throwError(() => apiError(404)));
		store.selectedOrganization$.next({ id: 'org-2' });
		page.settle();
		expect(api.item).toHaveBeenLastCalledWith({ ...SCOPE, organizationId: 'org-2' }, 'mug', 'en');
		for (const part of ['name', 'channels', 'picker-search', 'variants']) expect(page.find(part)).toBeNull();
	});

	describe('for a person who may not see the inventory', () => {
		function openNameless(variants: ICatalogVariant[]) {
			const opened = open();
			opened.api.item.mockReturnValue(throwError(() => apiError(403)));
			opened.api.variants.mockReturnValue(of(variants));
			opened.params.next(convertToParamMap({ productId: 'lamp' }));
			opened.page.settle();
			return opened;
		}

		it('has no name, and everything else works', () => {
			const { api, page } = openNameless([{ id: 'red', organizationId: 'org-1', productId: 'lamp' }]);
			expect(page.text('notice')).toBe('You need the permission to view the inventory to see the items by name');
			expect(page.find('name')).toBeNull();
			expect(api.productChannels).toHaveBeenLastCalledWith('lamp');
			expect(api.relations).toHaveBeenLastCalledWith('lamp');
			expect(textOf(page.find('channel-web'))).toContain('Published');
			page.click('variant-red');
			expect(api.variantChannels).toHaveBeenLastCalledWith('red');
		});

		it('is not there when its variants belong to another organization', () => {
			const { page } = openNameless([{ id: 'red', organizationId: 'org-2', productId: 'lamp' }]);
			expect(page.find('notice')?.getAttribute('data-reason')).toBe('missing');
			for (const part of ['channels', 'picker-search', 'variants']) expect(page.find(part)).toBeNull();
		});

		it.each([
			['it has no variants', []],
			['a variant names no organization', [{ id: 'red', organizationId: null, productId: 'lamp' }]]
		])('stays closed while nothing says whose it is: %s', (_, variants) => {
			const { page } = openNameless(variants);
			expect(page.find('notice')?.getAttribute('data-reason')).toBe('permission');
			for (const part of ['channels', 'picker-search', 'variants']) expect(page.find(part)).toBeNull();
		});
	});

	it('does not lead a person to the inventory who may not edit it there', () => {
		const { page } = open({}, [PermissionsEnum.PRODUCTS_VIEW, PermissionsEnum.CHANNELS_VIEW]);
		expect(page.find('inventory')).toBeNull();
	});
});

describe('The menu of the catalog', () => {
	const sections = (el: Element) => [...el.querySelectorAll('[data-test="sections"] a')].map(textOf);

	it('names the pages the person may open', () => {
		expect(sections(render(CatalogShellComponent).el)).toEqual(['Items', 'Collections', 'Units']);
	});

	it('names only the items for a person with no more than the permission to view products', () => {
		const { el } = render(CatalogShellComponent, { permissions: [PermissionsEnum.PRODUCTS_VIEW] });
		expect(sections(el)).toEqual(['Items']);
	});

	it('does not name the items for a person who may not view products', () => {
		const { el } = render(CatalogShellComponent, { permissions: [PermissionsEnum.COLLECTIONS_VIEW] });
		expect(sections(el)).toEqual(['Collections']);
	});

	it('asks for one organization while all of them are chosen', () => {
		const store = storeWith();
		store.selectedOrganization$.next({ id: undefined });
		const page = render(CatalogShellComponent, { store });
		expect(page.text('no-organization')).toBe('Choose one organization in the header to see its catalog');
	});
});
