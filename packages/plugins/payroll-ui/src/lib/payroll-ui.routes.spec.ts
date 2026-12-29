jest.mock('@gauzy/ui-core/core', () => require('../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../testing/ui-core-shared.mock'));

import { Route } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { PAYROLL_ROUTES } from './payroll-ui.routes';

describe('PAYROLL_ROUTES', () => {
	const pages = (PAYROLL_ROUTES[0].children as Route[]).filter((route) => route.path);

	it('asks on every page for the permission of its API route', () => {
		expect(pages.every((page) => page.canActivate?.includes(PermissionsGuard))).toBe(true);
		expect(pages.map((page) => [page.path, page.data?.['permissions']])).toEqual([
			['runs', { only: [PermissionsEnum.ORG_PAYROLL_VIEW], redirectTo: '/pages/dashboard' }],
			// Before the page of one run: `new` is not an id.
			['runs/new', { only: [PermissionsEnum.ORG_PAYROLL_EDIT], redirectTo: '/pages/dashboard' }],
			['runs/:id', { only: [PermissionsEnum.ORG_PAYROLL_VIEW], redirectTo: '/pages/dashboard' }]
		]);
	});

	it('opens the list first', () => {
		expect((PAYROLL_ROUTES[0].children as Route[])[0]).toEqual({ path: '', pathMatch: 'full', redirectTo: 'runs' });
	});

	it('loads a component for every page', async () => {
		const components = await Promise.all(pages.map((page) => page.loadComponent?.()));
		expect(components.map((component) => (component as { name: string }).name)).toEqual([
			'RunsListComponent',
			'TypedRunComponent',
			'TypedRunComponent'
		]);
	});
});
