// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {}, PermissionsGuard: class PermissionsGuard {} }));

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { Route, Router, UrlTree } from '@angular/router';
import { PermissionsGuard, Store } from '@gauzy/ui-core/core';
import { returnsFeatureGuard } from './guards/returns-feature.guard';
import { returnsLandingGuard } from './guards/returns-landing.guard';
import { RETURNS_NAV_ITEM, RETURNS_ROUTE, ReturnsUiPlugin } from './returns-ui.plugin';
import { RETURNS_ROUTES } from './returns-ui.routes';
import { appTexts } from './testing/returns-fixtures';

const VIEWS = ['RETURNS_VIEW', 'CLAIMS_VIEW', 'EXCHANGES_VIEW'];

describe('ReturnsUiPlugin', () => {
	it('adds Sales → Returns behind the feature and any of the view permissions', () => {
		expect(ReturnsUiPlugin.id).toBe('returns');
		expect(ReturnsUiPlugin.routes).toEqual([RETURNS_ROUTE]);
		expect(RETURNS_ROUTE).toMatchObject({
			location: 'sales-sections',
			path: 'returns',
			canActivate: [returnsFeatureGuard, PermissionsGuard],
			data: { permissions: { only: VIEWS, redirectTo: '/pages/dashboard' } }
		});
		expect(ReturnsUiPlugin.navMenu).toEqual([{ type: 'section', sectionId: 'sales', items: [RETURNS_NAV_ITEM] }]);
		expect(RETURNS_NAV_ITEM).toMatchObject({
			link: '/pages/sales/returns',
			data: { translationKey: 'RETURNS.TITLE', featureKey: 'FEATURE_RETURNS', permissionKeys: VIEWS }
		});
	});

	it('loads its pages on the first visit, each with the permission of its API routes', async () => {
		const route = RETURNS_ROUTE as { loadChildren: () => Promise<Route[]> };
		await expect(route.loadChildren()).resolves.toBe(RETURNS_ROUTES);
		const pages = RETURNS_ROUTES[0].children ?? [];
		const asked = Object.fromEntries(pages.map((page) => [page.path, page.data?.['permissions']?.only]));
		expect(asked).toEqual({
			'': undefined,
			claims: ['CLAIMS_VIEW'],
			'claims/:id': ['CLAIMS_VIEW'],
			exchanges: ['EXCHANGES_VIEW'],
			'exchanges/:id': ['EXCHANGES_VIEW'],
			reasons: ['RETURNS_VIEW'],
			':id': ['RETURNS_VIEW']
		});
		// The path of one return takes any word, so it has to come after the pages that have a name.
		expect(pages.at(-1)?.path).toBe(':id');
		// The header reads its selectors from the page that is open, so every page has to name them.
		expect(pages.every((page) => page.data?.['selectors']?.organization === true)).toBe(true);
	});

	it.each(RETURNS_ROUTES[0].children ?? [])('has a component for "$path"', async (page) => {
		await expect(page.loadComponent?.()).resolves.toEqual(expect.any(Function));
	});

	it('has the same texts, each one filled in, in every language of the app', () => {
		const keysOf = (texts: object, prefix = ''): string[] =>
			Object.entries(texts).flatMap(([key, text]) =>
				typeof text === 'object' ? keysOf(text, `${prefix}${key}.`) : text.trim() ? [`${prefix}${key}`] : []
			);
		const files = readdirSync(join(__dirname, '../../../../ui-core/i18n/assets/i18n'));
		const languages = files.filter((file) => file.endsWith('.json')).map((file) => file.replace('.json', ''));
		const english = keysOf(appTexts('en')['RETURNS'] as object);
		expect(languages.length).toBeGreaterThan(10);
		for (const language of languages) {
			expect([language, keysOf(appTexts(language)['RETURNS'] as object)]).toEqual([language, english]);
		}
	});
});

describe('The guards of the returns desk', () => {
	function run(guard: typeof returnsFeatureGuard, store: object): boolean | string {
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const result = TestBed.runInInjectionContext(() => guard({} as never, {} as never));
		return result === true ? true : TestBed.inject(Router).serializeUrl(result as UrlTree);
	}

	it('open the desk where the feature is on, and lead home where it is off', () => {
		const hasFeatureEnabled = jest.fn(() => true);
		expect(run(returnsFeatureGuard, { hasFeatureEnabled })).toBe(true);
		expect(hasFeatureEnabled).toHaveBeenCalledWith('FEATURE_RETURNS');
		TestBed.resetTestingModule();
		expect(run(returnsFeatureGuard, { hasFeatureEnabled: () => false })).toBe('/pages/dashboard');
	});

	it.each([
		[['RETURNS_VIEW', 'CLAIMS_VIEW'], true],
		[['CLAIMS_VIEW', 'EXCHANGES_VIEW'], '/pages/sales/returns/claims'],
		[['EXCHANGES_VIEW'], '/pages/sales/returns/exchanges'],
		[[], '/pages/dashboard']
	])('open the first page the person may see: %j → %s', (permissions, expected) => {
		const hasPermission = (one: string) => (permissions as string[]).includes(one);
		expect(run(returnsLandingGuard, { hasPermission })).toBe(expected);
	});
});
