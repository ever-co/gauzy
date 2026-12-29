import { TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { Observable } from 'rxjs';
import { PurchasingApiService } from './purchasing-api.service';

describe('PurchasingApiService', () => {
	let api: PurchasingApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		api = TestBed.inject(PurchasingApiService);
		http = TestBed.inject(HttpTestingController);
	});
	afterEach(() => http.verify());

	const sent = (method: string, path: string) =>
		http.expectOne((request) => request.method === method && request.url.endsWith(path)).request;

	it('asks for one page of the organization, and leaves an empty filter out', () => {
		api.orders(
			{ organizationId: 'org-1', number: '', status: 'SENT', vendorId: null },
			{ take: 25, skip: 50 }
		).subscribe();
		const query = decodeURIComponent(sent('GET', '/purchase-orders').params.toString());
		expect(query).toContain('where[organizationId]=org-1');
		expect(query).toContain('where[status]=SENT');
		expect(query).toContain('take=25');
		expect(query).toContain('skip=50');
		expect(query).toContain('order[createdAt]=DESC');
		expect(query).not.toContain('vendorId');
		expect(query).not.toContain('number');
	});

	it.each([
		['approve', { note: 'Fine' }],
		['send', { note: 'Fine' }],
		['acknowledge', { note: 'Fine' }],
		['cancel', { reason: 'Fine' }],
		['close', { reason: 'Fine' }]
	] as const)('takes the step %s against the version the user saw', (step, body) => {
		api.stepOrder('order-1', 7, step, 'Fine').subscribe();
		const request = sent('POST', `/purchase-orders/order-1/${step}`);
		expect(request.body).toEqual(body);
		expect(request.headers.get('If-Match')).toBe('7');
	});

	it('sends no text the user did not write', () => {
		api.stepOrder('order-1', 7, 'cancel').subscribe();
		expect(sent('POST', '/purchase-orders/order-1/cancel').body).toEqual({});
		api.cancelReceipt('receipt-1').subscribe();
		expect(sent('POST', '/goods-receipts/receipt-1/cancel').body).toEqual({});
	});

	it('records a receipt with the version and the key of the attempt', () => {
		const input = { organizationId: 'org-1', lines: [{ purchaseOrderLineId: 'a', quantity: '2.5' }] };
		api.receiveOrder('order-1', 7, input, 'key-1').subscribe();
		const request = sent('POST', '/purchase-orders/order-1/receipts');
		expect(request.body).toEqual(input);
		expect(request.headers.get('If-Match')).toBe('7');
		expect(request.headers.get('Idempotency-Key')).toBe('key-1');
	});

	it.each(['order', 'receipt'] as const)('hands over the lines of the %s in the order they were written', (read) => {
		const record$: Observable<{ lines?: { id?: string }[] }> =
			read === 'order' ? api.order('record-1') : api.receipt('record-1');
		let lines: unknown[] | undefined;
		record$.subscribe((record) => (lines = record.lines?.map((line) => line.id)));
		http.expectOne((request) => request.url.endsWith('/record-1')).flush({
			lines: [
				{ id: 'third', createdAt: '2026-12-20T10:00:00.030Z' },
				{ id: 'first', createdAt: '2026-12-20T10:00:00.010Z' },
				{ id: 'second', createdAt: '2026-12-20T10:00:00.020Z' }
			]
		});
		expect(lines).toEqual(['first', 'second', 'third']);
	});

	it('writes orders and vendor terms where the API serves them', () => {
		api.createOrder({ lines: [] } as never, 'key-2').subscribe();
		expect(sent('POST', '/purchase-orders').headers.get('Idempotency-Key')).toBe('key-2');
		api.updateOrder('order-1', 4, { note: 'x' }).subscribe();
		expect(sent('PUT', '/purchase-orders/order-1').headers.get('If-Match')).toBe('4');
		api.deleteOrder('order-1').subscribe();
		sent('DELETE', '/purchase-orders/order-1');
		api.saveTerms([{ variantId: 'variant-a' }]).subscribe();
		expect(sent('POST', '/vendor-product-terms/bulk').body).toEqual({ terms: [{ variantId: 'variant-a' }] });
		api.updateTerm('term-1', { packLabel: null }).subscribe();
		expect(sent('PUT', '/vendor-product-terms/term-1').body).toEqual({ packLabel: null });
	});
});
