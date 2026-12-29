import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import {
	CurrencyService,
	OrganizationVendorsService,
	ProductService,
	ProductVariantService,
	Store,
	WarehouseService
} from '@gauzy/ui-core/core';
import { storeOf } from '../../testing/fixtures';
import { PurchasingChoice } from '../purchasing-ui.types';
import { PRODUCT_PAGE_SIZE, PurchasingCatalogService, variantLabel } from './purchasing-catalog.service';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

const scope = { organizationId: 'org-1', tenantId: 'tenant-1' };

describe('PurchasingCatalogService', () => {
	const products = { getAllTranslated: jest.fn(), getOneTranslated: jest.fn() };
	const variants = { getProductVariant: jest.fn() };
	const vendors = { getAll: jest.fn() };
	const warehouses = { getAll: jest.fn() };
	let catalog: PurchasingCatalogService;

	beforeEach(() => {
		jest.resetAllMocks();
		TestBed.configureTestingModule({
			providers: [
				PurchasingCatalogService,
				{ provide: Store, useValue: storeOf([]) },
				{ provide: OrganizationVendorsService, useValue: vendors },
				{ provide: WarehouseService, useValue: warehouses },
				{ provide: ProductService, useValue: products },
				{ provide: ProductVariantService, useValue: variants },
				{ provide: CurrencyService, useValue: {} }
			]
		});
		catalog = TestBed.inject(PurchasingCatalogService);
	});

	it('offers the vendors with the currency each is paid in', () => {
		vendors.getAll.mockReturnValue(
			of({
				items: [
					{ id: 'v1', name: 'Acme', currency: 'USD' },
					{ id: 'v2', name: 'Bolt' }
				]
			})
		);
		let choices: PurchasingChoice[] = [];
		catalog.vendors(scope).subscribe((read) => (choices = read));
		expect(choices).toEqual([
			{ value: 'v1', label: 'Acme', currency: 'USD' },
			{ value: 'v2', label: 'Bolt' }
		]);
	});

	it('offers the variants of every page of products, sorted by name', () => {
		const page = Array.from({ length: PRODUCT_PAGE_SIZE }, (_, index) => ({
			id: `p${index}`,
			name: `Zinc ${index}`,
			variants: []
		}));
		const last = [
			{
				id: 'lamp',
				name: 'Lamp',
				variants: [
					{ id: 'black', internalReference: 'Black' },
					{ id: 'amber', internalReference: 'Amber' }
				]
			}
		];
		products.getAllTranslated.mockReturnValueOnce(of({ items: page })).mockReturnValueOnce(of({ items: last }));
		let choices: PurchasingChoice[] = [];
		catalog.variants(scope).subscribe((read) => (choices = read));
		expect(products.getAllTranslated).toHaveBeenCalledTimes(2);
		expect(choices).toEqual([
			{ value: 'amber', label: 'Lamp (Amber)' },
			{ value: 'black', label: 'Lamp (Black)' }
		]);
	});

	it('names each variant once, and asks again only for one that could not be read', () => {
		variants.getProductVariant.mockImplementation((id: string) =>
			id === 'gone'
				? throwError(() => new Error('404'))
				: of({ id, productId: 'lamp', internalReference: 'Black' })
		);
		products.getOneTranslated.mockReturnValue(of({ name: 'Lamp' }));
		let names = new Map<string, string>();
		catalog.variantNames(['black', 'gone', 'black', null]).subscribe((read) => (names = read));
		catalog.variantNames(['black', 'gone']).subscribe();
		expect([...names]).toEqual([['black', 'Lamp (Black)']]);
		expect(variants.getProductVariant.mock.calls.map(([id]) => id)).toEqual(['black', 'gone', 'gone']);
	});

	it('answers at once when there is nothing to name', () => {
		let size = -1;
		catalog.variantNames([]).subscribe((read) => (size = read.size));
		expect(size).toBe(0);
	});

	it('labels a variant by what is known of it', () => {
		expect(variantLabel({ name: 'Lamp', code: 'L-1' }, { internalReference: 'Black' })).toBe('Lamp (Black)');
		expect(variantLabel({ name: '', code: 'L-1' } as never, { internalReference: '' })).toBe('L-1');
		expect(variantLabel(null, { internalReference: 'Black' })).toBe('Black');
	});
});
