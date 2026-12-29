// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	NavMenuBuilderService: class NavMenuBuilderService {},
	PermissionsGuard: class PermissionsGuard {
		canActivate = () => true;
	},
	ImageAssetService: class ImageAssetService {}
}));
jest.mock('@gauzy/ui-core/shared', () => ({
	ConfirmComponent: class ConfirmComponent {},
	TagsColorInputModule: []
}));

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Component, Injectable } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Route, Router, UrlTree } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Store } from '@gauzy/ui-core/core';
import en from '../i18n/en.json';
import { CATALOG_ROUTE, CatalogUiPlugin } from './catalog-ui.plugin';
import { CATALOG_ROUTES } from './catalog-ui.routes';
import { catalogFeatureGuard } from './guards/catalog-feature.guard';

describe('CatalogUiPlugin', () => {
	it('registers the page section /pages/catalog, loaded on the first visit', async () => {
		expect(CatalogUiPlugin.id).toBe('catalog');
		expect(CatalogUiPlugin.routes).toEqual([CATALOG_ROUTE]);
		expect(CATALOG_ROUTE).toMatchObject({ location: 'page-sections', path: 'catalog' });
		const { loadChildren } = CATALOG_ROUTE as { loadChildren: () => Promise<Route[]> };
		await expect(loadChildren()).resolves.toBe(CATALOG_ROUTES);
	});

	it('asks for the permission of the API routes on each page, inside the feature guard', () => {
		const shell = CATALOG_ROUTES[1];
		expect(shell.canActivate).toEqual([catalogFeatureGuard]);
		const pages = (shell.children ?? []).filter((page) => page.loadComponent);
		const asked = Object.fromEntries(pages.map((page) => [page.path, page.data?.['permissions']?.only]));
		expect(asked).toEqual({
			items: ['PRODUCTS_VIEW'],
			'items/:productId': ['PRODUCTS_VIEW'],
			collections: ['COLLECTIONS_VIEW'],
			units: ['UNITS_VIEW']
		});
	});

	it.each((CATALOG_ROUTES[1].children ?? []).filter((page) => page.loadComponent))(
		'has a component for "$path"',
		async (page) => {
			await expect(page.loadComponent?.()).resolves.toEqual(expect.any(Function));
		}
	);
});

describe('The addresses of the catalog', () => {
	@Component({ template: '' })
	class PageComponent {}

	/** The app's routes around the plugin's, with another plugin's page under the same prefix after them. */
	async function openAt(url: string, features: string[]): Promise<string> {
		@Injectable()
		class FeatureStore {
			hasFeatureEnabled = (feature: string) => features.includes(feature);
		}
		TestBed.configureTestingModule({
			providers: [
				{ provide: Store, useClass: FeatureStore },
				provideRouter([
					{
						path: 'pages',
						children: [
							{ path: 'organization/inventory', component: PageComponent },
							{
								path: 'catalog',
								children: CATALOG_ROUTES.map((route) =>
									route.loadComponent
										? {
												...route,
												loadComponent: undefined,
												children: route.children?.map((page) =>
													page.loadComponent
														? { path: page.path, component: PageComponent }
														: page
												)
											}
										: route
								)
							},
							{ path: 'catalog/price-lists', component: PageComponent }
						]
					}
				])
			]
		});
		await RouterTestingHarness.create(url);
		return TestBed.inject(Router).url;
	}

	const BOTH = ['FEATURE_CATALOG', 'FEATURE_ITEM_MASTER'];

	it('opens the items first', async () => {
		await expect(openAt('/pages/catalog', BOTH)).resolves.toBe('/pages/catalog/items');
	});

	it.each([[[]], [['FEATURE_CATALOG']], [['FEATURE_ITEM_MASTER']]])(
		'leads to the inventory with only %j on',
		async (features) => {
			await expect(openAt('/pages/catalog/collections', features)).resolves.toBe('/pages/organization/inventory');
		}
	);

	it.each([[[]], [BOTH]])('leads /pages/catalog/products to the inventory with %j on', async (features) => {
		await expect(openAt('/pages/catalog/products', features)).resolves.toBe('/pages/organization/inventory');
	});

	it('leaves the other addresses under /pages/catalog to the plugins that register them', async () => {
		await expect(openAt('/pages/catalog/price-lists', [])).resolves.toBe('/pages/catalog/price-lists');
	});
});

describe('catalogFeatureGuard', () => {
	it.each([
		[['FEATURE_CATALOG', 'FEATURE_ITEM_MASTER'], true],
		[['FEATURE_CATALOG'], '/pages/organization/inventory'],
		[[], '/pages/organization/inventory']
	])('answers %j with %p', (features: string[], expected) => {
		const store = { hasFeatureEnabled: (feature: string) => features.includes(feature) };
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const result = TestBed.runInInjectionContext(() => catalogFeatureGuard({} as never, {} as never));
		expect(result === true ? true : TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe(expected);
	});
});

describe('The texts of the catalog', () => {
	const keysOf = (texts: object, prefix = 'CATALOG'): string[] =>
		Object.entries(texts).flatMap(([key, text]) =>
			typeof text === 'object' ? keysOf(text, `${prefix}.${key}`) : [`${prefix}.${key}`]
		);

	function sources(folder: string): string[] {
		return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) return sources(path);
			return /(?<!\.spec)\.(ts|html)$/.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
		});
	}

	it('has a text for every key the pages use, and no text they do not', () => {
		const used = new Set(sources(__dirname).flatMap((source) => source.match(/CATALOG(\.[A-Z_]+)+(?!\.)/g) ?? []));
		expect([...used].sort()).toEqual(keysOf(en).sort());
	});
});
