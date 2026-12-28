// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {}, PermissionsGuard: class PermissionsGuard {} }));

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { CanActivateFn, Route, Router, UrlTree } from '@angular/router';
import { PermissionsGuard, Store } from '@gauzy/ui-core/core';
import { subscriptionBillingGuard } from './guards/subscription-billing.guard';
import { subscriptionFeatureGuard } from './guards/subscription-feature.guard';
import { SUBSCRIPTIONS_NAV_ITEM, SUBSCRIPTIONS_ROUTE, SubscriptionUiPlugin } from './subscription-ui.plugin';
import { SUBSCRIPTION_ROUTES } from './subscription.routes';
import { appTexts, FEATURES, storeWith } from './testing/subscription-fixtures';

describe('SubscriptionUiPlugin', () => {
	it('adds Sales → Subscriptions behind the feature and the permission to see subscriptions', () => {
		expect(SubscriptionUiPlugin.id).toBe('subscriptions');
		expect(SubscriptionUiPlugin.routes).toEqual([SUBSCRIPTIONS_ROUTE]);
		expect(SUBSCRIPTIONS_ROUTE).toMatchObject({
			location: 'sales-sections',
			path: 'subscriptions',
			canActivate: [subscriptionFeatureGuard, PermissionsGuard],
			data: { permissions: { only: ['SUBSCRIPTIONS_VIEW'], redirectTo: '/pages/dashboard' } }
		});
		expect(SubscriptionUiPlugin.navMenu).toEqual([
			{ type: 'section', sectionId: 'sales', items: [SUBSCRIPTIONS_NAV_ITEM] }
		]);
		expect(SUBSCRIPTIONS_NAV_ITEM).toMatchObject({
			link: '/pages/sales/subscriptions',
			data: {
				translationKey: 'SUBSCRIPTIONS.TITLE',
				featureKey: 'FEATURE_SUBSCRIPTION',
				permissionKeys: ['SUBSCRIPTIONS_VIEW']
			}
		});
	});

	it('loads its pages on the first visit, each with the permission of its API routes', async () => {
		const route = SUBSCRIPTIONS_ROUTE as { loadChildren: () => Promise<Route[]> };
		await expect(route.loadChildren()).resolves.toBe(SUBSCRIPTION_ROUTES);
		const pages = SUBSCRIPTION_ROUTES[0].children ?? [];
		const asked = Object.fromEntries(pages.map((page) => [page.path, page.data?.['permissions']?.only]));
		expect(asked).toEqual({
			'': undefined,
			plans: undefined,
			'plans/new': ['SUBSCRIPTIONS_CREATE'],
			'plans/:id': ['SUBSCRIPTIONS_EDIT'],
			runs: ['SUBSCRIPTIONS_BILL'],
			':id': undefined
		});
		// The path of one subscription takes any word, so it has to come after the pages that have a name.
		expect(pages.at(-1)?.path).toBe(':id');
		expect(pages.findIndex((page) => page.path === 'plans/new')).toBeLessThan(
			pages.findIndex((page) => page.path === 'plans/:id')
		);
		// The header reads its selectors from the page that is open, so every page has to name them.
		expect(pages.every((page) => page.data?.['selectors']?.organization === true)).toBe(true);
	});

	it('opens the billing runs only where recurring billing is on', () => {
		const runs = SUBSCRIPTION_ROUTES[0].children?.find((page) => page.path === 'runs');
		expect(runs?.canActivate).toEqual([PermissionsGuard, subscriptionBillingGuard]);
	});

	it.each(SUBSCRIPTION_ROUTES[0].children ?? [])('has a component for "$path"', async (page) => {
		await expect(page.loadComponent?.()).resolves.toEqual(expect.any(Function));
	});

	it('has the same texts, each one filled in and with the same values, in every language of the app', () => {
		const textsOf = (texts: object, prefix = ''): string[] =>
			Object.entries(texts).flatMap(([key, text]) => {
				if (typeof text === 'object') return textsOf(text, `${prefix}${key}.`);
				const values = [...text.matchAll(/{{ (\w+) }}/g)].map(([, name]) => name).sort();
				return text.trim() ? [`${prefix}${key} ${values}`] : [];
			});
		const files = readdirSync(join(__dirname, '../../../../ui-core/i18n/assets/i18n'));
		const languages = files.filter((file) => file.endsWith('.json')).map((file) => file.replace('.json', ''));
		const english = textsOf(appTexts('en')['SUBSCRIPTIONS'] as object);
		expect(languages).toHaveLength(14);
		for (const language of languages) {
			expect([language, textsOf(appTexts(language)['SUBSCRIPTIONS'] as object)]).toEqual([language, english]);
		}
	});

	it.each(['de', 'es', 'fr', 'it', 'nl', 'pl', 'pt'])(
		'does not call a subscription that is due one that has expired (%s)',
		(language) => {
			const { RUNS, STATUS } = appTexts(language)['SUBSCRIPTIONS'] as Record<string, Record<string, string>>;
			expect(`${RUNS['HINT']} ${RUNS['NOTHING_DUE']}`.toLowerCase()).not.toContain(
				STATUS['EXPIRED'].toLowerCase()
			);
		}
	);
});

describe('The guards of the subscription pages', () => {
	function run(guard: CanActivateFn, store: object): boolean | string {
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const result = TestBed.runInInjectionContext(() => guard({} as never, {} as never));
		return result === true ? true : TestBed.inject(Router).serializeUrl(result as UrlTree);
	}

	it.each([
		['the pages', subscriptionFeatureGuard, FEATURES, true],
		['the pages', subscriptionFeatureGuard, ['FEATURE_SUBSCRIPTION_BILLING'], '/pages/dashboard'],
		['the billing runs', subscriptionBillingGuard, FEATURES, true],
		['the billing runs', subscriptionBillingGuard, ['FEATURE_SUBSCRIPTION'], '/pages/sales/subscriptions']
	])('open %s only with their own feature (%#)', (_, guard, features, expected) => {
		expect(run(guard, storeWith([], features))).toBe(expected);
	});

	it('leave the answer to the page while the organization is not known yet', () => {
		expect(run(subscriptionFeatureGuard, { ...storeWith([], []), selectedOrganization: null })).toBe(true);
	});
});
