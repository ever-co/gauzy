import { NEVER, of, Subject, throwError } from 'rxjs';
import { IChoice, ISubscriptionQuery } from '../../models/subscription.model';
import {
	apiError,
	lookupMock,
	noAnswer,
	pageOf,
	plan,
	renderPage,
	storeWith,
	subscription,
	textOf,
	VIEW_PERMISSIONS
} from '../../testing/subscription-fixtures';
import { SubscriptionsPageComponent } from './subscriptions-page.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('SubscriptionsPageComponent', () => {
	afterEach(() => jest.useRealTimers());

	const rows = [
		subscription({ metadata: { cancelAtPeriodEnd: true } }),
		subscription({
			id: '5f3c9a10-1',
			customerId: 'customer-9',
			planId: 'plan-2',
			status: 'PAUSED',
			nextBillingAt: null
		})
	];
	const apiMock = () => ({
		subscriptions: jest.fn((_: ISubscriptionQuery) => of(pageOf(...rows))),
		allPlans: jest.fn(() => of([plan(), plan({ id: 'plan-2', name: 'Pro' })]))
	});
	const open = (api: object = apiMock(), setup: object = {}) =>
		renderPage(SubscriptionsPageComponent, { api, ...setup });

	it('lists who is on which plan, with the state and the next bill', () => {
		const { find, rows } = open();
		const [first, second] = rows('subscriptions');
		// The API counts a bill once it is paid, waived or refunded, and not when it is sent.
		expect(textOf(find('subscriptions')?.querySelector('thead'))).toContain('Bills settled');
		expect(first).toContain('Ada Lovelace');
		expect(first).toContain('Coffee club');
		expect(first).toContain('Active Ends on Jan 1, 2027');
		expect(second).toContain('Subscription 5f3c9a10');
		expect(second).toContain('Pro');
		expect(second).toContain('Paused');
	});

	it('names no next bill for a subscription that ends first', () => {
		const ending = subscription({ metadata: { cancelAtPeriodEnd: true }, currentPeriodStart: null });
		const { rows } = open({ ...apiMock(), subscriptions: () => of(pageOf(ending)) });
		expect(rows('subscriptions')[0]).toContain('Ends on Jan 1, 2027 2 – 3');
	});

	it('keeps the rows and their count together when the next page cannot be read', () => {
		const api = apiMock();
		api.subscriptions.mockReturnValue(of({ items: rows, total: 60 }));
		const { click, el } = open(api);
		const asked = () => api.subscriptions.mock.calls.at(-1)?.[0].skip;
		api.subscriptions.mockReturnValue(throwError(() => noAnswer()));
		click('next');
		expect(asked()).toBe(20);
		expect(el.textContent).toContain('This could not be loaded.');
		expect(el.textContent).toContain('1–20 of 60');
		// Asks for the second page again, not for the third.
		click('next');
		expect(asked()).toBe(20);
		api.subscriptions.mockReturnValue(of({ items: rows, total: 60 }));
		click('retry');
		expect(asked()).toBe(20);
		expect(el.textContent).toContain('21–40 of 60');
	});

	it('leads to the subscription', () => {
		const { find } = open();
		expect(find('subscription-subscription-1')?.querySelector('a')?.getAttribute('href')).toBe(
			'/pages/sales/subscriptions/subscription-1'
		);
	});

	it('narrows by state, plan and customer, and begins again at the first page', () => {
		jest.useFakeTimers();
		const api = apiMock();
		const { choose, settle } = open(api);
		// The customers are read once the typing rests, the first time for an empty field.
		jest.advanceTimersByTime(1000);
		settle();
		const last = () => api.subscriptions.mock.calls.at(-1)?.[0];
		choose('status-filter', 'Paused');
		expect(last()).toMatchObject({ status: 'PAUSED', skip: 0, take: 20 });
		choose('plan-filter', 'Pro');
		choose('customer-filter', 'Ada Lovelace');
		expect(last()).toMatchObject({ status: 'PAUSED', planId: 'plan-2', customerId: 'customer-1' });
	});

	it('offers no search for a customer to a person who may not see customers', () => {
		const lookup = { ...lookupMock(), mayReadCustomers: () => false };
		expect(open(apiMock(), { lookup }).find('customer-filter')).toBeNull();
	});

	it('says that there are none, or that none match', () => {
		const api = { ...apiMock(), subscriptions: jest.fn(() => of(pageOf())) };
		const { choose, text } = open(api);
		expect(text('empty')).toBe(
			'No subscriptions yet. A subscription appears here once a customer is put on a plan.'
		);
		choose('status-filter', 'Paused');
		expect(text('empty')).toBe('Nothing matches this filter');
	});

	it.each([
		[apiError(404, undefined, 'Cannot GET /api/subscriptions'), 'Subscriptions are switched off here.'],
		[apiError(403), 'You do not have permission to see this.'],
		[noAnswer(), 'This could not be loaded.']
	])('says why there is nothing to see (%#)', (error, text) => {
		const { el } = open({ ...apiMock(), subscriptions: () => throwError(() => error) });
		expect(el.textContent).toContain(text);
	});

	it('says that it is loading while it tries again', () => {
		const api = { ...apiMock(), subscriptions: jest.fn(() => throwError(() => noAnswer())) };
		const { click, find } = open(api);
		api.subscriptions.mockReturnValue(NEVER);
		click('retry');
		expect(find('notice')).toBeNull();
		expect(find('loading')).not.toBeNull();
	});

	it('offers no customer of the organization before, however late the answer', () => {
		jest.useFakeTimers();
		const slow = new Subject<IChoice[]>();
		const lookup = { ...lookupMock(), findCustomers: jest.fn((_: string) => slow.asObservable()) };
		const store = storeWith(VIEW_PERMISSIONS);
		const { choose, settle } = open(apiMock(), { lookup, store });
		jest.advanceTimersByTime(1000);
		expect(lookup.findCustomers).toHaveBeenCalledTimes(1);
		store.selectedOrganization$.next({ id: 'organization-2', tenantId: 'tenant-1', currency: 'USD' });
		settle();
		lookup.findCustomers.mockReturnValue(NEVER);
		slow.next([{ value: 'customer-1', label: 'Ada Lovelace' }]);
		settle();
		expect(() => choose('customer-filter', 'Ada Lovelace')).toThrow('No option');
	});

	it('reads another organization anew', () => {
		const api = apiMock();
		const store = storeWith(VIEW_PERMISSIONS);
		const { choose, settle } = open(api, { store });
		choose('status-filter', 'Paused');
		store.selectedOrganization$.next({ id: 'organization-2', tenantId: 'tenant-1', currency: 'USD' });
		settle();
		expect(api.allPlans).toHaveBeenCalledTimes(2);
		expect(api.subscriptions.mock.calls.at(-1)?.[0]).toMatchObject({ skip: 0 });
	});
});
