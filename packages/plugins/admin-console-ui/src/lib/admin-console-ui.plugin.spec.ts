// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { Route, Router, UrlTree } from '@angular/router';
import { FeatureEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { ADMIN_CONSOLE_NAV_ITEM, ADMIN_CONSOLE_ROUTE, AdminConsoleUiPlugin } from './admin-console-ui.plugin';
import { ADMIN_CONSOLE_ROUTES } from './admin-console-ui.routes';
import { adminConsoleFeatureGuard } from './guards/admin-console-feature.guard';
import { adminConsolePermissionGuard } from './guards/admin-console-permission.guard';
import { appTexts } from './testing/console-fixtures';

const VIEW = 'ADMIN_CONSOLE_VIEW';
const JOBS_VIEW = 'ADMIN_JOBS_VIEW';
const JOBS_MANAGE = 'ADMIN_JOBS_MANAGE';

describe('AdminConsoleUiPlugin', () => {
	it('adds Settings → Administration behind the feature and any of the console permissions', () => {
		expect(AdminConsoleUiPlugin.id).toBe('admin-console');
		expect(AdminConsoleUiPlugin.routes).toEqual([ADMIN_CONSOLE_ROUTE]);
		expect(ADMIN_CONSOLE_ROUTE).toMatchObject({
			location: 'settings-sections',
			path: 'administration',
			canActivate: [adminConsoleFeatureGuard, adminConsolePermissionGuard],
			data: { permissions: { only: [VIEW, JOBS_VIEW, JOBS_MANAGE], redirectTo: '/pages/settings' } }
		});
		expect(AdminConsoleUiPlugin.navMenu).toEqual([
			{ type: 'section', sectionId: 'settings', items: [ADMIN_CONSOLE_NAV_ITEM] }
		]);
		expect(ADMIN_CONSOLE_NAV_ITEM).toMatchObject({
			link: '/pages/settings/administration',
			data: {
				translationKey: 'ADMIN_CONSOLE.TITLE',
				featureKey: 'FEATURE_ADMIN_CONSOLE',
				permissionKeys: [VIEW, JOBS_VIEW, JOBS_MANAGE]
			}
		});
	});

	it('loads its pages on the first visit, each with the permission of its API routes', async () => {
		const route = ADMIN_CONSOLE_ROUTE as { loadChildren: () => Promise<Route[]> };
		await expect(route.loadChildren()).resolves.toBe(ADMIN_CONSOLE_ROUTES);
		const pages = ADMIN_CONSOLE_ROUTES[0].children ?? [];
		const asked = Object.fromEntries(pages.map((page) => [page.path, page.data?.['permissions']?.only]));
		expect(asked).toEqual({
			'': undefined,
			jobs: [JOBS_VIEW],
			'jobs/:jobId': [JOBS_VIEW],
			workers: [JOBS_VIEW],
			queues: [JOBS_VIEW],
			'dead-letters': [JOBS_MANAGE]
		});
		// The header reads its selectors from the page that is open, so every page has to name them.
		expect(pages.every((page) => page.data?.['selectors']?.organization === false)).toBe(true);
	});

	it.each(ADMIN_CONSOLE_ROUTES[0].children ?? [])('has a component for "$path"', async (page) => {
		await expect(page.loadComponent?.()).resolves.toEqual(expect.any(Function));
	});

	it('has the same texts, each one filled in, in every language of the app', () => {
		const keysOf = (texts: object, prefix = ''): string[] =>
			Object.entries(texts).flatMap(([key, text]) =>
				typeof text === 'object' ? keysOf(text, `${prefix}${key}.`) : text.trim() ? [`${prefix}${key}`] : []
			);
		const files = readdirSync(join(__dirname, '../../../../ui-core/i18n/assets/i18n'));
		const languages = files.filter((file) => file.endsWith('.json')).map((file) => file.replace('.json', ''));
		const english = keysOf(appTexts('en')['ADMIN_CONSOLE'] as object);
		expect(languages.length).toBeGreaterThan(10);
		for (const language of languages) {
			expect([language, keysOf(appTexts(language)['ADMIN_CONSOLE'] as object)]).toEqual([language, english]);
		}
	});
});

describe('adminConsoleFeatureGuard', () => {
	function open(isOn: boolean) {
		const store = { hasFeatureEnabled: jest.fn<boolean, [FeatureEnum]>(() => isOn) };
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const result = TestBed.runInInjectionContext(() => adminConsoleFeatureGuard({} as never, {} as never));
		return { result, store };
	}

	it('opens the console where the feature is on', () => {
		const { result, store } = open(true);
		expect(result).toBe(true);
		expect(store.hasFeatureEnabled).toHaveBeenCalledWith('FEATURE_ADMIN_CONSOLE');
	});

	it('leads back to the settings where it is off', () => {
		const { result } = open(false);
		expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/pages/settings');
	});
});
