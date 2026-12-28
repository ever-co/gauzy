// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {},
	PermissionsGuard: class PermissionsGuard {}
}));

import { Injector, runInInjectionContext } from '@angular/core';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PLUGIN_NAV_BUILDER, PLUGIN_ROUTE_REGISTRY, PluginNavItemInput, PluginRouteInput } from '@gauzy/plugin-ui';
import { PermissionsGuard, Store } from '@gauzy/ui-core/core';
import { taxFeatureGuard } from './tax-feature.guard';
import { TAX_SETTINGS_ROUTES, TaxUiPlugin } from './tax-ui.plugin';

/** The plugin as the app starts it: four pages in the settings shell and four entries in the Settings menu. */
describe('TaxUiPlugin', () => {
	/** Starts the plugin the way the app does and returns what it registered. */
	function start() {
		const entries: PluginNavItemInput[] = [];
		const sections: string[] = [];
		const routes: PluginRouteInput[] = [];
		TaxUiPlugin.bootstrap?.(
			Injector.create({
				providers: [
					{
						provide: PLUGIN_NAV_BUILDER,
						useValue: {
							addNavMenuSection: () => undefined,
							addNavMenuItems: (items: PluginNavItemInput[], sectionId: string) => {
								entries.push(...items);
								sections.push(sectionId);
							}
						}
					},
					{
						provide: PLUGIN_ROUTE_REGISTRY,
						useValue: {
							registerPageRoute: (route: PluginRouteInput) => routes.push(route),
							registerPageRoutes: (added: PluginRouteInput[]) => routes.push(...added)
						}
					}
				]
			})
		);
		return { entries, sections, routes };
	}

	/** The rule of the app's menu (`BaseNavMenuComponent`): any of the permissions, and the feature. */
	function shown(permissions: PermissionsEnum[], features: string[]): string[] {
		return start()
			.entries.filter(
				({ data }) =>
					data.permissionKeys?.some((key) => permissions.includes(key as PermissionsEnum)) &&
					features.includes(data.featureKey as string)
			)
			.map(({ link }) => link as string);
	}

	const viewer = [
		PermissionsEnum.TAX_CATEGORIES_VIEW,
		PermissionsEnum.TAX_RATES_VIEW,
		PermissionsEnum.TAX_REGIMES_VIEW
	];

	it('puts its entries in the core Settings section, each linking to a route it registers', () => {
		const { entries, sections, routes } = start();
		expect(sections).toEqual(['settings']);
		expect(entries.map(({ data }) => data.translationKey)).toEqual([
			'TAX_ENGINE.MENU.CATEGORIES',
			'TAX_ENGINE.MENU.RATES',
			'TAX_ENGINE.MENU.REGIMES',
			'TAX_ENGINE.MENU.TEST_BENCH'
		]);
		expect(entries.map(({ link }) => link)).toEqual(routes.map(({ path }) => `/pages/settings/${path}`));
		expect(new Set(routes.map(({ location }) => location))).toEqual(new Set(['settings-sections']));
	});

	it('shows no entry with FEATURE_TAX off, whatever the permissions', () => {
		expect(shown(viewer, [])).toEqual([]);
		expect(shown(viewer, ['FEATURE_INVOICE'])).toEqual([]);
	});

	it('shows each entry only with the permission to view what it lists', () => {
		expect(shown([], ['FEATURE_TAX'])).toEqual([]);
		expect(shown([PermissionsEnum.TAX_CATEGORIES_VIEW], ['FEATURE_TAX'])).toEqual([
			'/pages/settings/taxes/categories'
		]);
		expect(shown([PermissionsEnum.TAX_REGIMES_VIEW], ['FEATURE_TAX'])).toEqual(['/pages/settings/taxes/regimes']);
		expect(shown([PermissionsEnum.TAX_RATES_VIEW], ['FEATURE_TAX'])).toEqual([
			'/pages/settings/taxes/rates',
			'/pages/settings/taxes/test-bench'
		]);
		expect(shown(viewer, ['FEATURE_TAX'])).toHaveLength(4);
	});

	it('guards every route with the same permission as its entry, and with the feature', () => {
		const { entries, routes } = start();
		routes.forEach((route, index) => {
			expect(route.canActivate).toEqual([PermissionsGuard, taxFeatureGuard]);
			expect(route.data?.permissions).toEqual({
				only: entries[index].data.permissionKeys,
				redirectTo: '/pages/settings'
			});
		});
	});

	it.each([
		['taxes/categories', 'TaxCategoriesPageComponent'],
		['taxes/rates', 'TaxRatesPageComponent'],
		['taxes/regimes', 'TaxRegimesPageComponent'],
		['taxes/test-bench', 'TaxTestBenchPageComponent']
	])('loads %s on the first visit', async (path, name) => {
		const route = TAX_SETTINGS_ROUTES.find((candidate) => candidate.path === path) as {
			loadComponent: () => Promise<{ name: string }>;
		};
		expect((await route.loadComponent()).name).toBe(name);
	});

	it('sends a pasted link back to Settings while the feature is off', () => {
		const settings = { url: '/pages/settings' };
		const enter = (enabled: boolean) =>
			runInInjectionContext(
				Injector.create({
					providers: [
						{
							provide: Store,
							useValue: { hasFeatureEnabled: (code: string) => enabled && code === 'FEATURE_TAX' }
						},
						{
							provide: Router,
							useValue: { parseUrl: (url: string) => (url === settings.url ? settings : null) }
						}
					]
				}),
				() => taxFeatureGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot)
			);
		expect(enter(false)).toBe(settings);
		expect(enter(true)).toBe(true);
	});
});
