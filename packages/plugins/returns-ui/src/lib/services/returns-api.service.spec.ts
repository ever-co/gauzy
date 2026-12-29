import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Observable } from 'rxjs';
import { Store } from '@gauzy/ui-core/core';
import { storeWith } from '../testing/returns-fixtures';
import { ReturnsApiService } from './returns-api.service';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const SEEN = { id: 'return-1', version: 4 };

describe('ReturnsApiService', () => {
	let api: ReturnsApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting(), { provide: Store, useValue: storeWith([]) }]
		});
		api = TestBed.inject(ReturnsApiService);
		http = TestBed.inject(HttpTestingController);
	});
	afterEach(() => http.verify());

	/** Sends a request and answers it; the request as it went out. */
	function sent(call: Observable<unknown>): TestRequest['request'] {
		call.subscribe();
		const request = http.expectOne(() => true);
		request.flush({});
		return request.request;
	}

	/** The query as it goes over the wire, decoded. */
	const queryOf = (request: TestRequest['request']) => decodeURIComponent(request.params.toString());

	it('asks for a page of the organization, newest first, with the lines', () => {
		const request = sent(api.returns({ skip: 20, take: 20, status: 'APPROVED' }));
		expect(request.url).toBe('/api/order-returns');
		expect(queryOf(request).split('&').sort()).toEqual([
			'order[createdAt]=DESC',
			'relations[0]=lines',
			'skip=20',
			'take=20',
			'where[organizationId]=organization-1',
			'where[status]=APPROVED',
			'where[tenantId]=tenant-1'
		]);
	});

	it('leaves the state and the offset out when there is none', () => {
		const query = queryOf(sent(api.claims({ skip: 0, take: 20, status: '' })));
		expect(query).not.toContain('status');
		expect(query).not.toContain('skip');
	});

	it.each<[string, () => Observable<unknown>, object]>([
		['approve', () => api.approveReturn(SEEN, ''), {}],
		['approve', () => api.approveReturn(SEEN, 'As agreed'), { note: 'As agreed' }],
		['reject', () => api.rejectReturn(SEEN, 'Too late'), { reason: 'Too late' }],
		['cancel', () => api.cancelReturn(SEEN), {}],
		['close', () => api.closeReturn(SEEN), {}],
		['shipping', () => api.shipReturn(SEEN, { trackingNumber: '' }), {}]
	])('names the version it was decided on: %s', (action, call, body) => {
		const request = sent(call());
		expect([request.method, request.url]).toEqual(['POST', `/api/order-returns/return-1/${action}`]);
		expect(request.headers.get('If-Match')).toBe('"4"');
		expect(request.headers.has('Idempotency-Key')).toBe(false);
		expect(request.body).toEqual(body);
	});

	it('receives and refunds once, however often the request is sent', () => {
		const receipt = { lines: [{ lineId: 'line-1', receivedQuantity: 1, damagedQuantity: 0, restock: true }] };
		const receive = sent(api.receiveReturn(SEEN, receipt, 'key-receive'));
		expect(receive.url).toBe('/api/order-returns/return-1/receive');
		expect(receive.body).toEqual(receipt);
		expect(receive.headers.get('Idempotency-Key')).toBe('key-receive');
		expect(receive.headers.get('If-Match')).toBe('"4"');

		const refund = sent(api.refundReturn(SEEN, { amount: '12.50', note: '' }, 'key-refund'));
		expect(refund.url).toBe('/api/order-returns/return-1/refund');
		expect(refund.body).toEqual({ amount: '12.50' });
		expect(refund.headers.get('Idempotency-Key')).toBe('key-refund');
	});

	it.each<[string, string, () => Observable<unknown>, object]>([
		[
			'order-claims/c-1',
			'approve',
			() => api.approveClaim('c-1', { refundAmount: '5', note: '' }),
			{ refundAmount: '5' }
		],
		['order-claims/c-1', 'reject', () => api.rejectClaim('c-1', 'No proof'), { reason: 'No proof' }],
		['order-claims/c-1', 'cancel', () => api.cancelClaim('c-1'), {}],
		['order-claims/c-1', 'close', () => api.closeClaim('c-1', 'Sent'), { note: 'Sent' }],
		['order-exchanges/e-1', 'approve', () => api.approveExchange('e-1'), {}],
		['order-exchanges/e-1', 'reject', () => api.rejectExchange('e-1', 'Sold out'), { reason: 'Sold out' }],
		['order-exchanges/e-1', 'cancel', () => api.cancelExchange('e-1', 'Kept'), { reason: 'Kept' }],
		['order-exchanges/e-1', 'close', () => api.closeExchange('e-1'), {}]
	])('decides %s: %s', (record, action, call, body) => {
		const request = sent(call());
		expect([request.method, request.url, request.body]).toEqual(['POST', `/api/${record}/${action}`, body]);
	});

	it('reads every reason, the ones no longer offered too', () => {
		const request = sent(api.reasons());
		expect(request.url).toBe('/api/order-return-reasons');
		expect(queryOf(request)).toContain('take=500');
		expect(queryOf(request)).not.toContain('isActive');
	});

	it('writes a reason to the selected organization, and its code only once', () => {
		const added = sent(api.createReason({ code: 'TORN', label: 'Torn', description: '', parentId: '' }));
		expect([added.method, added.url]).toEqual(['POST', '/api/order-return-reasons']);
		expect(added.body).toEqual({ code: 'TORN', label: 'Torn', organizationId: 'organization-1' });

		const changed = sent(api.updateReason('reason-1', { label: 'Ripped', description: '' }));
		expect([changed.method, changed.url]).toEqual(['PUT', '/api/order-return-reasons/reason-1']);
		// An emptied description is sent, so that it is emptied.
		expect(changed.body).toEqual({ label: 'Ripped', description: '', organizationId: 'organization-1' });
	});

	it('switches a reason on and off', () => {
		const on = sent(api.activateReason('reason-1'));
		expect([on.method, on.url]).toEqual(['POST', '/api/order-return-reasons/reason-1/activate']);
		expect(on.body).toEqual({ isActive: true, organizationId: 'organization-1' });
		const off = sent(api.deactivateReason('reason-1'));
		expect([off.method, off.url]).toEqual(['DELETE', '/api/order-return-reasons/reason-1']);
	});
});
