jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../testing/ui-core-stubs').coreStubs());

import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ICatalogChannel, ICatalogCollection, ICatalogItem, PublicationStatus } from '../models/catalog.model';
import { channel, collection, SCOPE } from '../testing/catalog-fixtures';
import { CatalogApiService } from './catalog-api.service';
import { UnitApiService } from './unit-api.service';

describe('The requests of the catalog', () => {
	let api: CatalogApiService;
	let units: UnitApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		api = TestBed.inject(CatalogApiService);
		units = TestBed.inject(UnitApiService);
		http = TestBed.inject(HttpTestingController);
	});

	afterEach(() => http.verify());

	/** The one request to this path. */
	const sent = (method: string, path: string) =>
		http.expectOne((request) => request.method === method && request.url === `/api${path}`);

	it('names an item in the language asked for, or by its code, and says why it is not sold', () => {
		let items: ICatalogItem[] = [];
		api.items(SCOPE, 'fr').subscribe((answer) => (items = answer));
		const request = sent('GET', '/products/local/fr');
		expect(JSON.parse(request.request.params.get('data') ?? '')).toEqual({
			relations: ['featuredImage'],
			findInput: SCOPE
		});
		request.flush({
			items: [
				{ id: '1', name: 'Tasse', code: 'MUG', enabled: true, featuredImage: { thumbUrl: '/t.png' } },
				{ id: '2', name: null, code: 'LAMP', enabled: true, status: 'DRAFT', imageUrl: '/l.png' },
				{ id: '3', name: 'Chaise', code: 'CHAIR', enabled: false, status: 'ACTIVE' }
			]
		});
		expect(items).toEqual([
			{ id: '1', name: 'Tasse', code: 'MUG', imageUrl: '/t.png', notSold: null },
			{ id: '2', name: 'LAMP', code: 'LAMP', imageUrl: '/l.png', notSold: 'DRAFT' },
			{ id: '3', name: 'Chaise', code: 'CHAIR', imageUrl: null, notSold: 'DISABLED' }
		]);
	});

	it('does not show an item of another organization, which the API answers as well', () => {
		const answers: unknown[] = [];
		const read = (organizationId: string) => {
			api.item(SCOPE, 'mug', 'fr').subscribe({
				next: ({ name }) => answers.push(name),
				error: ({ status }) => answers.push(status)
			});
			sent('GET', '/products/local/fr/mug').flush({ id: 'mug', name: 'Tasse', code: 'MUG', organizationId });
		};
		read('org-1');
		read('org-2');
		expect(answers).toEqual(['Tasse', 404]);
	});

	it('reads every channel, page after page', () => {
		let channels: ICatalogChannel[] = [];
		api.channels(SCOPE).subscribe((answer) => (channels = answer));
		const page = (from: number, count: number) =>
			Array.from({ length: count }, (_, index) => channel(`c${from + index}`, 'Channel'));
		const first = sent('GET', '/channels');
		expect(first.request.params.get('take')).toBe('100');
		first.flush({ items: page(0, 100), total: 130 });
		const second = sent('GET', '/channels');
		expect(second.request.params.get('skip')).toBe('100');
		second.flush({ items: page(100, 30), total: 130 });
		expect(channels).toHaveLength(130);
	});

	it('leaves the saved lists of buyers out of the collections', () => {
		let collections: ICatalogCollection[] = [];
		api.collections(SCOPE).subscribe((answer) => (collections = answer));
		const request = sent('GET', '/collections');
		expect(request.request.params.get('where[organizationId]')).toBe('org-1');
		request.flush({ items: [collection('winter'), collection('wishes', { customerId: 'buyer-1' })], total: 2 });
		expect(collections.map(({ id }) => id)).toEqual(['winter']);
	});

	it('publishes and takes off by item, and writes the channels of a variant and a collection whole', () => {
		const rows = [{ channelId: 'web', status: PublicationStatus.ACTIVE }];
		api.publishProduct('mug', ['web']).subscribe();
		expect(sent('POST', '/product-channels/by-product/mug/publish').request.body).toEqual({ channelIds: ['web'] });
		api.unpublishProduct('mug', ['web']).subscribe();
		expect(sent('POST', '/product-channels/by-product/mug/unpublish').request.body).toEqual({
			channelIds: ['web']
		});
		api.replaceVariantChannels('red', rows).subscribe();
		expect(sent('PUT', '/product-variant-channels/by-variant/red').request.body).toEqual({ items: rows });
		api.replaceCollectionChannels('winter', rows).subscribe();
		expect(sent('PUT', '/collection-channels/by-collection/winter').request.body).toEqual({ items: rows });
	});

	it('always names a main image among those a variant has', () => {
		const body = (ids: string[], primary?: string) => {
			api.replaceVariantMedia('red', ids, primary).subscribe();
			return sent('PUT', '/product-variant-media/by-variant/red').request.body;
		};
		expect(body(['a', 'b'], 'b')).toEqual({ imageAssetIds: ['a', 'b'], primaryImageAssetId: 'b' });
		expect(body(['a', 'b'], 'removed')).toEqual({ imageAssetIds: ['a', 'b'], primaryImageAssetId: 'a' });
		expect(body([])).toEqual({ imageAssetIds: [] });
	});

	it('writes units with the organization they belong to', () => {
		const change = { name: 'Ounce', symbol: 'oz', decimalPlaces: 2, factor: '28.349523125' };
		units.create(SCOPE, { ...change, categoryId: 'weight', code: 'oz' }).subscribe();
		expect(sent('POST', '/units').request.body).toEqual({ ...SCOPE, ...change, categoryId: 'weight', code: 'oz' });
		units.update('unit-oz', change).subscribe();
		expect(sent('PUT', '/units/unit-oz').request.body).toEqual(change);
		units.archive('unit-oz').subscribe();
		sent('DELETE', '/units/unit-oz');
	});
});
