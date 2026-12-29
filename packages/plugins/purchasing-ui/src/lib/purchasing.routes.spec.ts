jest.mock('@gauzy/ui-core/core', () => require('../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../testing/ui-core-shared.mock'));

import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Route } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard, Store } from '@gauzy/ui-core/core';
import { storeOf } from '../testing/fixtures';
import { firstReadableSection, PURCHASING_ROUTES } from './purchasing.routes';

describe('PURCHASING_ROUTES', () => {
	const pages = (PURCHASING_ROUTES[0].children as Route[]).filter((route) => route.path);

	it('asks on every page for the permission of its API route', () => {
		expect(pages.every((page) => page.canActivate?.includes(PermissionsGuard))).toBe(true);
		expect(Object.fromEntries(pages.map((page) => [page.path, page.data?.['permissions']]))).toEqual(
			Object.fromEntries(
				[
					['purchase-orders', PermissionsEnum.PURCHASE_ORDERS_VIEW],
					['purchase-orders/new', PermissionsEnum.PURCHASE_ORDERS_CREATE],
					['purchase-orders/:id/edit', PermissionsEnum.PURCHASE_ORDERS_EDIT],
					['purchase-orders/:id', PermissionsEnum.PURCHASE_ORDERS_VIEW],
					['receipts', PermissionsEnum.GOODS_RECEIPTS_VIEW],
					['receipts/:id', PermissionsEnum.GOODS_RECEIPTS_VIEW],
					['vendor-terms', PermissionsEnum.VENDOR_TERMS_VIEW],
					['vendor-terms/bulk', PermissionsEnum.VENDOR_TERMS_EDIT]
				].map(([path, permission]) => [path, { only: [permission], redirectTo: '/pages/dashboard' }])
			)
		);
	});

	it('finds the new order before it takes "new" for the id of one', () => {
		const paths = pages.map((page) => page.path);
		expect(paths.indexOf('purchase-orders/new')).toBeLessThan(paths.indexOf('purchase-orders/:id'));
	});

	it('loads a component for every page', async () => {
		const components = await Promise.all(pages.map((page) => page.loadComponent?.()));
		expect(components.map((component) => (component as { name: string }).name)).toEqual([
			'PurchaseOrderListComponent',
			'PurchaseOrderFormComponent',
			'PurchaseOrderFormComponent',
			'PurchaseOrderDetailComponent',
			'GoodsReceiptListComponent',
			'GoodsReceiptDetailComponent',
			'VendorTermListComponent',
			'VendorTermBulkComponent'
		]);
	});

	it.each([
		[
			[PermissionsEnum.PURCHASE_ORDERS_VIEW, PermissionsEnum.VENDOR_TERMS_VIEW],
			'/pages/purchasing/purchase-orders'
		],
		[[PermissionsEnum.GOODS_RECEIPTS_VIEW], '/pages/purchasing/receipts'],
		[[PermissionsEnum.VENDOR_TERMS_VIEW], '/pages/purchasing/vendor-terms'],
		[[PermissionsEnum.ALL_ORG_VIEW], '/pages/dashboard']
	])('opens for %p the first section the user may read', (permissions, link) => {
		expect(opened(storeOf(permissions))).toEqual([link]);
	});

	it('waits for permissions that are still on their way', fakeAsync(() => {
		const store = storeOf([]);
		const links = opened(store);
		tick(500);
		expect(links).toEqual([]);
		store.state.permissions = [PermissionsEnum.GOODS_RECEIPTS_VIEW];
		store.userRolePermissions$.next(store.state.permissions);
		expect(links).toEqual(['/pages/purchasing/receipts']);
	}));

	it('goes to the dashboard when no permission arrives, and at once when nobody is signed in', fakeAsync(() => {
		const links = opened(storeOf([]));
		tick(5_000);
		expect(links).toEqual(['/pages/dashboard']);
		TestBed.resetTestingModule();
		const signedOut = opened({ ...storeOf([]), userId: null });
		tick();
		expect(signedOut).toEqual(['/pages/dashboard']);
	}));

	function opened(store: Partial<ReturnType<typeof storeOf>>): string[] {
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const links: string[] = [];
		TestBed.runInInjectionContext(() => firstReadableSection()).subscribe((link) => links.push(link));
		return links;
	}
});
