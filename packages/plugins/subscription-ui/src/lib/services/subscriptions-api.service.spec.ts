import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Observable } from 'rxjs';
import { Store } from '@gauzy/ui-core/core';
import { ORGANIZATION_ID, plan, storeWith, TENANT_ID } from '../testing/subscription-fixtures';
import { SubscriptionsApiService } from './subscriptions-api.service';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('SubscriptionsApiService', () => {
	let api: SubscriptionsApiService;
	let http: HttpTestingController;
	let answered: Set<unknown>;
	const seen = { id: 'subscription-1', version: 7 };

	beforeEach(() => {
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting(), { provide: Store, useValue: storeWith([]) }]
		});
		api = TestBed.inject(SubscriptionsApiService);
		http = TestBed.inject(HttpTestingController);
		answered = new Set();
	});
	afterEach(() => http.verify());

	/** Sends a request, and returns it with its whole address. */
	function sent(request: Observable<unknown>) {
		request.subscribe();
		const { request: asked } = http.expectOne((one) => !answered.has(one));
		answered.add(asked);
		return { asked, address: decodeURIComponent(asked.urlWithParams) };
	}

	it('reads a page of the subscriptions of the organization, narrowed by what is chosen', () => {
		const { asked, address } = sent(
			api.subscriptions({ status: 'PAUSED', planId: null, customerId: 'customer-1', skip: 20, take: 20 })
		);
		expect(asked.method).toBe('GET');
		expect(address).toContain('/api/subscriptions?');
		expect(address).toContain(`where[organizationId]=${ORGANIZATION_ID}`);
		expect(address).toContain(`where[tenantId]=${TENANT_ID}`);
		expect(address).toContain('where[status]=PAUSED');
		expect(address).toContain('where[customerId]=customer-1');
		expect(address).not.toContain('planId');
		expect(address).toContain('skip=20');
		expect(address).toContain('order[createdAt]=DESC');
	});

	it.each([
		[true, 1],
		[false, 0]
	])('asks for the plans whose "offered" is %s with a value every database compares', (isActive, value) => {
		const { address } = sent(api.plans({ isActive, skip: 0, take: 20 }));
		expect(address).toContain(`where[isActive]=${value}`);
	});

	it('reads every plan, however many pages they fill', () => {
		let names: string[] = [];
		const many = Array.from({ length: 100 }, (_, index) => plan({ id: `p${index}`, name: `Plan ${index}` }));
		const at = (skip: number) =>
			http.expectOne((one) => Number(one.params.get('skip') ?? 0) === skip && one.params.get('take') === '100');
		api.allPlans({ isActive: true, currency: 'EUR' }).subscribe((plans) => (names = plans.map(({ name }) => name)));
		at(0).flush({ items: many, total: 101 });
		const last = at(100);
		const address = decodeURIComponent(last.request.urlWithParams);
		expect(address).toContain('where[isActive]=1');
		expect(address).toContain('where[currency]=EUR');
		// Plans may share a name, and the pages of a list that is not fully ordered may overlap.
		expect(address).toContain('order[name]=ASC&order[id]=ASC');
		last.flush({ items: [plan({ id: 'p-last', name: 'Plan 100' })], total: 101 });
		expect(names).toHaveLength(101);
		expect(names.at(-1)).toBe('Plan 100');
	});

	it('does not ask whether a plan is offered when nobody narrowed the list', () => {
		expect(sent(api.plans({ skip: 0, take: 20 })).address).not.toContain('isActive');
	});

	it.each([
		['activate', () => api.activate(seen), {}],
		[
			'pause',
			() => api.pause(seen, { until: '2027-02-01T00:00:00.000Z', reason: '' }),
			{ until: '2027-02-01T00:00:00.000Z' }
		],
		['resume', () => api.resume(seen), {}],
		[
			'cancel',
			() => api.cancel(seen, { immediate: false, reason: 'Moved away' }),
			{ immediate: false, reason: 'Moved away' }
		],
		['undo-cancellation', () => api.undoCancellation(seen), {}],
		['expire', () => api.expire(seen, ''), {}]
	])('sends "%s" for the version that was seen', (action, change, body) => {
		const { asked } = sent(change() as Observable<unknown>);
		expect(asked.method).toBe('POST');
		expect(asked.url).toMatch(new RegExp(`/api/subscriptions/subscription-1/${action}$`));
		expect(asked.headers.get('If-Match')).toBe('"7"');
		expect(asked.body).toEqual(body);
	});

	it('changes the plan once, however often the request is repeated', () => {
		const { asked } = sent(
			api.changePlan(seen, { planId: 'plan-2', effective: 'IMMEDIATE', note: '' }, 'key-0001')
		);
		expect(asked.url).toMatch(/\/subscriptions\/subscription-1\/plan$/);
		expect(asked.headers.get('Idempotency-Key')).toBe('key-0001');
		expect(asked.headers.get('If-Match')).toBe('"7"');
		expect(asked.body).toEqual({ planId: 'plan-2', effective: 'IMMEDIATE' });
	});

	it('settles a period on its own routes', () => {
		expect(sent(api.payCycle('cycle-1')).asked).toMatchObject({
			url: expect.stringMatching(/\/subscription-billings\/cycle-1\/pay$/),
			body: {}
		});
	});

	it('leaves out what a new plan does not say, and takes away what a changed plan no longer says', () => {
		const { id, ...body } = plan({ setupFee: null, description: null });
		const created = sent(api.createPlan(body)).asked;
		expect(created.method).toBe('POST');
		expect(created.body).not.toHaveProperty('setupFee');
		expect(created.body).toMatchObject({ code: 'COFFEE', organizationId: ORGANIZATION_ID });
		const changed = sent(api.updatePlan(id, body)).asked;
		expect(changed.method).toBe('PUT');
		expect(changed.body).toMatchObject({ setupFee: null, description: null, organizationId: ORGANIZATION_ID });
	});

	it('previews a run on its own route, and starts one in the background under a key', () => {
		const preview = sent(api.previewRun({ asOf: undefined, planId: 'plan-1', limit: 200 })).asked;
		expect(preview.url).toMatch(/\/subscriptions\/billing-run\/preview$/);
		expect(preview.body).toEqual({ planId: 'plan-1', limit: 200 });
		const start = sent(api.startRun({ subscriptionIds: ['subscription-1'] }, 'key-0002')).asked;
		expect(start.url).toMatch(/\/subscriptions\/billing-run$/);
		expect(start.body).toEqual({ subscriptionIds: ['subscription-1'], async: true });
		expect(start.headers.get('Idempotency-Key')).toBe('key-0002');
	});

	it('reads the billing runs of this organization among the operations', () => {
		const { address } = sent(api.runs({ skip: 0, take: 20 }));
		expect(address).toContain('/api/operations?');
		expect(address).toContain('type=SUBSCRIPTION_BILLING_RUN');
		expect(address).toContain(`aggregateId=${ORGANIZATION_ID}`);
	});

	it('takes an empty answer for a subscription that bills nothing more', () => {
		const answers: unknown[] = [];
		api.upcoming('subscription-1').subscribe((answer) => answers.push(answer));
		http.expectOne((request) => request.url.endsWith('/upcoming-billing')).flush({});
		expect(answers).toEqual([null]);
	});
});
