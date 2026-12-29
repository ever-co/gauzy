import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { IPlanBody, ISubscriptionPlan } from '../../models/subscription.model';
import {
	apiError,
	lookupMock,
	pageOf,
	plan,
	renderPage,
	storeWith,
	textOf,
	VIEW_PERMISSIONS
} from '../../testing/subscription-fixtures';
import { SubscriptionPlanEditorComponent } from './subscription-plan-editor.component';
import { SubscriptionPlansPageComponent } from './subscription-plans-page.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const yearly = plan({
	id: 'plan-2',
	name: 'Pro',
	code: 'PRO',
	description: 'For offices',
	variantId: null,
	productId: 'product-1',
	billingPeriod: 'QUARTERLY',
	billingInterval: 2,
	maxBillingCycles: 8,
	trialDays: 14,
	setupFee: '25.000000',
	discountPercentage: '0.125000',
	isActive: false
});

describe('SubscriptionPlansPageComponent', () => {
	const apiMock = () => ({ plans: jest.fn((_: object) => of(pageOf(plan(), yearly))) });
	const open = (permissions: PermissionsEnum[] = [], api: object = apiMock()) =>
		renderPage(SubscriptionPlansPageComponent, { api, permissions });

	it('lists what each plan bills, and whether it is offered', () => {
		expect(open().rows('plans')).toEqual([
			'Coffee club COFFEE Every month – – – – Yes',
			'Pro PRO Every 6 months 8 14 €25.00 12.5% No'
		]);
	});

	it('leads nobody to the editor who may not use it', () => {
		const { el, find } = open();
		expect(find('new-plan')).toBeNull();
		expect(el.querySelector('[data-test="plan-plan-2"] a')).toBeNull();
	});

	it('leads to the editor of each plan', () => {
		const { el, find } = open([PermissionsEnum.SUBSCRIPTIONS_CREATE, PermissionsEnum.SUBSCRIPTIONS_EDIT]);
		expect(find('new-plan')?.getAttribute('href')).toBe('/pages/sales/subscriptions/plans/new');
		expect(el.querySelector('[data-test="plan-plan-2"] a')?.getAttribute('href')).toBe(
			'/pages/sales/subscriptions/plans/plan-2'
		);
	});

	it('narrows to the plans that are not offered', () => {
		const api = apiMock();
		const { choose } = open([], api);
		expect(api.plans).toHaveBeenLastCalledWith({ skip: 0, take: 20 });
		choose('offered-filter', 'Not offered');
		expect(api.plans).toHaveBeenLastCalledWith({ skip: 0, take: 20, isActive: false });
	});

	it('tells an empty catalogue from a filter that matches nothing', () => {
		const { choose, text } = open([], { plans: () => of(pageOf()) });
		expect(text('empty')).toContain('No plans yet.');
		choose('offered-filter', 'Offered');
		expect(text('empty')).toBe('Nothing matches this filter');
	});
});

describe('SubscriptionPlanEditorComponent', () => {
	const apiMock = () => ({
		plan: jest.fn((_: string) => of(yearly)),
		createPlan: jest.fn((_: Omit<ISubscriptionPlan, 'id'>) => of(plan())),
		updatePlan: jest.fn((_: string, __: Partial<IPlanBody>) => of(yearly))
	});
	async function open(
		setup: { id?: string; api?: ReturnType<typeof apiMock>; lookup?: object; store?: object } = {}
	) {
		const api = setup.api ?? apiMock();
		const page = renderPage(SubscriptionPlanEditorComponent, {
			api,
			id: setup.id,
			lookup: setup.lookup,
			store: setup.store
		});
		const navigate = jest.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
		// The fields of a form take their values a moment after they are drawn.
		await page.fixture.whenStable();
		page.settle();
		const save = () => {
			page.find('plan-form')?.dispatchEvent(new Event('submit'));
			page.settle();
		};
		const value = (test: string) => {
			const field = page.find(test);
			return ((field?.matches('input, textarea') ? field : field?.querySelector('input')) as HTMLInputElement)
				?.value;
		};
		return { ...page, api, navigate, save, value };
	}

	it('makes a plan of what is typed, in the currency of the organization', async () => {
		const { api, choose, navigate, save, text, type, value } = await open();
		expect(text('title')).toBe('New plan');
		expect(value('currency')).toBe('EUR Euro');
		type('name', 'Pro');
		type('code', 'PRO');
		choose('target', 'Coffee beans (BEANS-1KG)');
		choose('billing-period', 'Year');
		type('trial-days', '14');
		type('setup-fee', '25,50');
		type('discount', '12.5');
		save();
		expect(api.createPlan).toHaveBeenCalledWith({
			name: 'Pro',
			code: 'PRO',
			description: null,
			productId: null,
			variantId: 'variant-1',
			billingPeriod: 'YEARLY',
			billingInterval: 1,
			maxBillingCycles: null,
			trialDays: 14,
			setupFee: '25.5',
			discountPercentage: '0.125',
			currency: 'EUR',
			isActive: true
		});
		expect(navigate).toHaveBeenCalledWith('/pages/sales/subscriptions/plans');
	});

	it('shows the plan it changes, and sends only what was changed', async () => {
		const { api, save, text, type, value } = await open({ id: 'plan-2' });
		expect(text('title')).toBe('Edit plan');
		expect([value('name'), value('interval'), value('max-cycles'), value('setup-fee'), value('discount')]).toEqual([
			'Pro',
			'2',
			'8',
			'25',
			'12.5'
		]);
		expect(value('target')).toBe('Coffee beans');
		type('trial-days', '');
		type('setup-fee', '30');
		save();
		// Plans have no version: a field sent back as it was read would undo a change somebody made to it meanwhile.
		expect(api.updatePlan.mock.calls).toEqual([['plan-2', { trialDays: null, setupFee: '30' }]]);
	});

	it('moves a plan from a product to a variant, naming both', async () => {
		const { api, choose, save } = await open({ id: 'plan-2' });
		choose('target', 'Coffee beans (BEANS-1KG)');
		save();
		expect(api.updatePlan.mock.calls[0][1]).toEqual({ productId: null, variantId: 'variant-1' });
	});

	it('takes the target off a plan, naming both: somebody may have put another kind there meanwhile', async () => {
		const { api, save, type } = await open({ id: 'plan-2' });
		type('target', '');
		save();
		expect(api.updatePlan.mock.calls[0][1]).toEqual({ productId: null, variantId: null });
	});

	it('names what a select is for, and what is chosen', async () => {
		const { find } = await open({ id: 'plan-2' });
		const button = find('billing-period')?.querySelector('button');
		const names = button?.getAttribute('aria-labelledby')?.split(' ') ?? [];
		document.body.append(find('plan-form') as HTMLElement);
		const spoken = names.map((id) => {
			const one = document.getElementById(id);
			return one?.getAttribute('aria-label') ?? textOf(one);
		});
		expect(spoken).toEqual(['Billing period', 'Quarter']);
	});

	it.each([
		[
			'another organization was chosen',
			(store: ReturnType<typeof storeWith>) => {
				store.selectedOrganization$.next({ id: 'organization-2', tenantId: 'tenant-1', currency: 'USD' });
			}
		],
		['the page was left', (_: unknown, leave: () => void) => leave()]
	])('leaves everything alone when a save is answered after %s', async (_, happen) => {
		const store = storeWith([...VIEW_PERMISSIONS, PermissionsEnum.SUBSCRIPTIONS_EDIT]);
		const [api, answer] = [apiMock(), new Subject<never>()];
		api.updatePlan.mockReturnValue(answer);
		const { fixture, find, navigate, save, settle } = await open({ id: 'plan-2', api, store });
		save();
		expect(find('save')?.getAttribute('aria-disabled')).toBe('true');
		happen(store, () => fixture.destroy());
		if (!fixture.componentRef.hostView.destroyed) {
			settle();
			expect(find('save')?.getAttribute('aria-disabled')).toBe('false');
		}
		answer.next(undefined as never);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('sends nothing while a field is wrong, says what is wrong, and leads to the first one', async () => {
		const { api, el, find, save, text, type } = await open();
		document.body.appendChild(el);
		type('name', 'Pro');
		type('interval', '0');
		type('setup-fee', '1.234');
		type('discount', '120');
		expect(find('code')?.getAttribute('aria-invalid')).toBe('false');
		save();
		expect(api.createPlan).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(find('code'));
		expect(find('code')?.getAttribute('aria-invalid')).toBe('true');
		expect(text('interval-wrong')).toBe('Enter a whole number from 1');
		expect(text('setup-fee-note')).toBe('Enter an amount with at most 2 decimals');
		expect(text('discount-note')).toBe('Enter a percentage from 0 to 100');
	});

	it('follows the currency with the decimals of an amount', async () => {
		const { choose, save, text, type } = await open();
		choose('currency', 'JPY Yen');
		type('setup-fee', '10.5');
		save();
		expect(text('setup-fee-note')).toBe('Enter an amount with at most 0 decimals');
	});

	it('stays where it is when the plan is refused, and says why', async () => {
		const api = apiMock();
		api.updatePlan.mockReturnValue(throwError(() => apiError(409, 'SUBSCRIPTION_PLAN_HAS_SUBSCRIBERS')));
		const { el, navigate, save } = await open({ id: 'plan-2', api });
		save();
		expect(el.textContent).toContain('Customers are still on this plan.');
		expect(navigate).not.toHaveBeenCalled();
	});

	it('keeps the product of a plan for a person who may not see the inventory', async () => {
		const lookup = { ...lookupMock(), mayReadProducts: () => false, targets: () => of([]), target: () => of(null) };
		const { api, find, save, text, type } = await open({ id: 'plan-2', lookup });
		expect(find('target')?.querySelector('input')?.disabled).toBe(true);
		expect(text('plan-form')).toContain('You need permission to see the inventory to choose a product.');
		type('name', 'Office');
		save();
		expect(api.updatePlan.mock.calls[0][1]).toEqual({ name: 'Office' });
	});

	it('says why there is no such plan', async () => {
		const api = apiMock();
		api.plan.mockReturnValue(throwError(() => apiError(404)));
		const { el, find } = await open({ id: 'gone', api });
		expect(el.textContent).toContain('This does not exist here, or it was removed.');
		expect(find('plan-form')).toBeNull();
	});
});
