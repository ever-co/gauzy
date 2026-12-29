import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { AddressType, IOrder, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { storeWith } from '../testing/returns-fixtures';
import { customerOf, ReturnsLookupService } from './returns-lookup.service';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('ReturnsLookupService', () => {
	function setup(...permissions: PermissionsEnum[]) {
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(),
				provideHttpClientTesting(),
				{ provide: Store, useValue: storeWith(permissions) }
			]
		});
		return { lookup: TestBed.inject(ReturnsLookupService), http: TestBed.inject(HttpTestingController) };
	}

	it('reads the orders of a page in one request, each once', async () => {
		const { lookup, http } = setup(PermissionsEnum.ORDERS_VIEW);
		const answer = firstValueFrom(lookup.orders(['order-1', null, 'order-2', 'order-1']));
		const request = http.expectOne((one) => one.url === '/api/orders');
		const query = decodeURIComponent(request.request.params.toString());
		expect(query).toContain('where[0][id]=order-1');
		expect(query).toContain('where[1][id]=order-2');
		expect(query).toContain('where[1][organizationId]=organization-1');
		expect(query).toContain('take=2');
		request.flush({ items: [{ id: 'order-1', number: 'SO-1', email: 'ada@example.com' }], total: 1 });
		const orders = await answer;
		expect(orders.get('order-1')).toMatchObject({ number: 'SO-1', customer: 'ada@example.com' });
		expect(orders.has('order-2')).toBe(false);
	});

	it('asks for nothing the person may not see', async () => {
		const { lookup, http } = setup();
		await expect(firstValueFrom(lookup.orders(['order-1']))).resolves.toEqual(new Map());
		await expect(firstValueFrom(lookup.order('order-1'))).resolves.toBeNull();
		await expect(firstValueFrom(lookup.warehouses())).resolves.toEqual([]);
		await expect(firstValueFrom(lookup.shippingOptions())).resolves.toEqual([]);
		http.verify();
	});

	it('does without what the API refuses', async () => {
		const { lookup, http } = setup(PermissionsEnum.ORDERS_VIEW, PermissionsEnum.SHIPPING_OPTIONS_VIEW);
		const order = firstValueFrom(lookup.order('order-1'));
		http.expectOne('/api/orders/order-1').flush({}, { status: 404, statusText: 'Not Found' });
		await expect(order).resolves.toBeNull();
		const options = firstValueFrom(lookup.shippingOptions());
		http.expectOne((one) => one.url === '/api/shipping-options').flush({}, { status: 404, statusText: 'Off' });
		await expect(options).resolves.toEqual([]);
	});

	it('names the lines of an order by the line and by the variant', async () => {
		const { lookup, http } = setup(PermissionsEnum.ORDERS_VIEW);
		const answer = firstValueFrom(lookup.order('order-1'));
		http.expectOne('/api/orders/order-1').flush({
			id: 'order-1',
			number: 'SO-1',
			lines: [{ id: 'line-1', variantId: 'variant-1', title: 'Wool socks', sku: 'SOCK' }]
		});
		const items = (await answer)?.items;
		expect(items?.get('line-1')).toEqual({ title: 'Wool socks', sku: 'SOCK' });
		expect(items?.get('variant-1')).toEqual({ title: 'Wool socks', sku: 'SOCK' });
	});

	it('names variants by their reference, and keeps the ones it finds', async () => {
		const { lookup, http } = setup();
		const answer = firstValueFrom(lookup.variants(['variant-1', 'variant-2', 'variant-1']));
		http.expectOne('/api/product-variants/variant-1').flush({ id: 'variant-1', internalReference: 'SOCK-L' });
		http.expectOne('/api/product-variants/variant-2').flush({}, { status: 404, statusText: 'Not Found' });
		await expect(answer).resolves.toEqual(new Map([['variant-1', 'SOCK-L']]));
	});
});

describe('customerOf', () => {
	const order = (overrides: object) => ({ number: 'SO-1', ...overrides }) as unknown as IOrder;

	it('takes the name on the billing address first', () => {
		const addresses = [
			{ type: AddressType.SHIPPING, contactName: 'The neighbor' },
			{ type: AddressType.BILLING, firstName: 'Ada', lastName: 'Lovelace', company: 'Engines' }
		];
		expect(customerOf(order({ addresses, email: 'ada@example.com' }))).toBe('Ada Lovelace');
	});

	it('falls back to what the order says, and to nothing', () => {
		expect(customerOf(order({ addresses: [{ type: AddressType.SHIPPING, company: 'Engines' }] }))).toBe('Engines');
		expect(customerOf(order({ phone: '555-0100' }))).toBe('555-0100');
		expect(customerOf(order({}))).toBeNull();
	});
});
