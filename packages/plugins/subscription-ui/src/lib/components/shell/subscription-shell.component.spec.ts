import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { renderPage, storeWith, textOf, VIEW_PERMISSIONS } from '../../testing/subscription-fixtures';
import { SubscriptionShellComponent } from './subscription-shell.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('SubscriptionShellComponent', () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	function open(store: ReturnType<typeof storeWith>) {
		const page = renderPage(SubscriptionShellComponent, { api: {}, store });
		const navigate = jest.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
		const later = () => {
			jest.advanceTimersByTime(1);
			page.settle();
		};
		later();
		return {
			...page,
			later,
			navigate,
			sections: () => Array.from(page.el.querySelectorAll('[data-test="sections"] a'), textOf)
		};
	}

	const billing = [...VIEW_PERMISSIONS, PermissionsEnum.SUBSCRIPTIONS_BILL];

	it('names the pages', () => {
		expect(open(storeWith(billing)).sections()).toEqual(['Subscriptions', 'Plans', 'Billing runs']);
	});

	it.each([
		['the person may not bill', storeWith(VIEW_PERMISSIONS)],
		['recurring billing is off', storeWith(billing, ['FEATURE_SUBSCRIPTION'])]
	])('leaves the billing runs out where %s', (_, store) => {
		expect(open(store).sections()).toEqual(['Subscriptions', 'Plans']);
	});

	it('shows nothing and leads home where the feature is off', () => {
		const { el, navigate } = open(storeWith(billing, []));
		expect(textOf(el)).toBe('');
		expect(navigate).toHaveBeenCalledWith('/pages/dashboard');
	});

	it('waits for the organization before it decides', () => {
		const store = storeWith(billing, []);
		store.selectedOrganization$.next(null);
		const { sections, navigate, later } = open(store);
		expect(navigate).not.toHaveBeenCalled();
		store.selectedOrganization$.next(store.selectedOrganization);
		store.switchFeatures('FEATURE_SUBSCRIPTION');
		later();
		expect(sections()).toEqual(['Subscriptions', 'Plans']);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('shows nothing once no organization is selected, for what it showed belonged to the one before', () => {
		const store = storeWith(billing);
		const { el, later, navigate } = open(store);
		store.selectedOrganization$.next(null);
		later();
		expect(textOf(el)).toBe('');
		expect(navigate).not.toHaveBeenCalled();
	});

	it('leaves when another organization does not use subscriptions', () => {
		const store = storeWith(billing);
		const { later, navigate } = open(store);
		store.switchFeatures();
		later();
		expect(navigate).toHaveBeenCalledWith('/pages/dashboard');
	});
});
