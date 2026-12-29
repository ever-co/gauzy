import { HttpRequest, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { ORGANIZATION_ID, plan, speak, storeWith } from '../testing/subscription-fixtures';
import { SubscriptionFormatService } from './subscription-format.service';
import { PRODUCT_PAGE_SIZE, SubscriptionLookupService } from './subscription-lookup.service';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const CONTACTS = PermissionsEnum.ORG_CONTACT_VIEW;
const INVENTORY = PermissionsEnum.ORG_INVENTORY_VIEW;

function setUp(...permissions: PermissionsEnum[]) {
	TestBed.configureTestingModule({
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: Store, useValue: storeWith(permissions) }
		]
	});
	speak('en');
	const http = TestBed.inject(HttpTestingController);
	return {
		http,
		lookup: TestBed.inject(SubscriptionLookupService),
		format: TestBed.inject(SubscriptionFormatService),
		at: (path: string) => http.expectOne((request: HttpRequest<unknown>) => request.url.endsWith(path))
	};
}

describe('SubscriptionLookupService', () => {
	afterEach(() => TestBed.inject(HttpTestingController).verify());

	it('names the customers of a page in one request, each once', () => {
		const { at, lookup } = setUp(CONTACTS);
		let names = new Map<string, string>() as ReadonlyMap<string, string>;
		lookup.customers(['customer-1', 'customer-2', 'customer-1', null]).subscribe((found) => (names = found));
		const request = at('/organization-contact/pagination');
		const address = decodeURIComponent(request.request.urlWithParams);
		expect(address).toContain('where[0][id]=customer-1');
		expect(address).toContain('where[1][id]=customer-2');
		expect(address).toContain(`where[1][organizationId]=${ORGANIZATION_ID}`);
		expect(address).not.toContain('where[2]');
		request.flush({ items: [{ id: 'customer-1', name: 'Ada Lovelace' }], total: 1 });
		expect(names).toEqual(new Map([['customer-1', 'Ada Lovelace']]));
	});

	it('asks for no customer without the permission to see them', () => {
		const { http, lookup } = setUp();
		const answers: unknown[] = [];
		lookup.customers(['customer-1']).subscribe((found) => answers.push(found));
		lookup.findCustomers('Ada').subscribe((found) => answers.push(found));
		http.expectNone(() => true);
		expect(answers).toEqual([new Map(), []]);
	});

	it('leaves a page readable when the names cannot be read', () => {
		const { at, lookup } = setUp(CONTACTS);
		const answers: unknown[] = [];
		lookup.plans(['plan-1']).subscribe((found) => answers.push(found));
		at('/subscription-plans').flush(null, { status: 500, statusText: 'No' });
		expect(answers).toEqual([new Map()]);
	});

	it('names a variant by its product and its own reference', () => {
		const { at, lookup } = setUp(INVENTORY);
		let names = new Map() as ReadonlyMap<string, string>;
		lookup.variants(['variant-1']).subscribe((found) => (names = found));
		at('/product-variants/variant-1').flush({
			id: 'variant-1',
			productId: 'product-1',
			internalReference: 'BEANS'
		});
		at('/products/local/en/product-1').flush({ id: 'product-1', name: 'Coffee beans' });
		expect(names).toEqual(new Map([['variant-1', 'Coffee beans (BEANS)']]));
	});

	it('offers every product and variant, however many pages they fill', () => {
		const { at, lookup } = setUp(INVENTORY);
		let labels: string[] = [];
		lookup.targets().subscribe((choices) => (labels = choices.map((choice) => choice.label)));
		const many = Array.from({ length: PRODUCT_PAGE_SIZE }, (_, index) => ({
			id: `p${index}`,
			name: `Tea ${index}`
		}));
		at('/products/local/en').flush({ items: many, total: PRODUCT_PAGE_SIZE + 1 });
		const next = at('/products/local/en');
		expect(next.request.params.get('page')).toBe('2');
		next.flush({
			items: [{ id: 'p-last', name: 'Apple', variants: [{ id: 'variant-1', internalReference: 'RED' }] }],
			total: PRODUCT_PAGE_SIZE + 1
		});
		expect(labels).toHaveLength(PRODUCT_PAGE_SIZE + 2);
		expect(labels.slice(0, 2)).toEqual(['Apple', 'Apple (RED)']);
	});
});

describe('SubscriptionFormatService', () => {
	it('writes amounts, percentages and how often a plan bills', () => {
		const { format } = setUp();
		expect(format.money('1234.500000', 'EUR')).toBe('€1,234.50');
		expect(format.money('1234.000000', 'JPY')).toBe('¥1,234');
		expect(format.money(null, 'EUR')).toBe('–');
		expect(format.percent('0.125000')).toBe('12.5%');
		expect(format.cadence(plan())).toBe('Every month');
		expect(format.cadence(plan({ billingPeriod: 'WEEKLY', billingInterval: 2 }))).toBe('Every 2 weeks');
		expect(format.cadence(plan({ billingPeriod: 'QUARTERLY', billingInterval: 2 }))).toBe('Every 6 months');
	});

	// cspell:disable -- the texts below are in Polish, Russian and Arabic.
	it.each([
		['pl', 'YEARLY', 2, 'Co 2 lata'],
		['pl', 'YEARLY', 5, 'Co 5 lat'],
		['ru', 'MONTHLY', 5, 'Раз в 5 месяцев'],
		['ar', 'DAILY', 2, 'الدورة: يومان'],
		['ar', 'YEARLY', 3, 'الدورة: 3 سنوات'],
		// The browser has no words of this language, and the app's texts for it are English.
		['ach', 'WEEKLY', 2, 'Every 2 weeks']
	] as const)('counts the way the language does (%s, %s × %s)', (language, billingPeriod, billingInterval, words) => {
		const { format } = setUp();
		speak(language);
		expect(format.cadence(plan({ billingPeriod, billingInterval }))).toBe(words);
	});
	// cspell:enable

	it('writes no date where there is none', () => {
		const { format } = setUp();
		expect(format.day(null)).toBe('–');
		expect(format.day('not a date')).toBe('–');
		expect(format.period(null, null)).toBe('–');
	});
});
