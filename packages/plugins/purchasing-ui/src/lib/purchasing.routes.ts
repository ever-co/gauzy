import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { Observable, race, timer } from 'rxjs';
import { filter, map, take } from 'rxjs/operators';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard, ProductService, ProductVariantService, Store } from '@gauzy/ui-core/core';
import {
	GOODS_RECEIPTS_LINK,
	PURCHASE_ORDERS_LINK,
	PURCHASING_FALLBACK_LINK,
	VENDOR_TERMS_LINK
} from './purchasing-ui.constants';
import { PurchasingShellComponent } from './components/purchasing-shell.component';
import { PurchasingCatalogService } from './services/purchasing-catalog.service';

/** What the header offers on these pages: they work with the organization, not with a project, a team or a period. */
export const PURCHASING_SELECTORS = {
	project: false,
	team: false,
	employee: false,
	date: false,
	organization: true
};

/** A page opens with the permission its API route asks for. */
function only(permission: PermissionsEnum) {
	return {
		canActivate: [PermissionsGuard],
		data: {
			permissions: { only: [permission], redirectTo: PURCHASING_FALLBACK_LINK },
			selectors: PURCHASING_SELECTORS
		}
	};
}

/** How long the user's permissions may take to arrive before the user counts as one without any. */
const PERMISSIONS_WAIT_MS = 5_000;

/**
 * `/pages/purchasing` itself opens the first section the user may read. The app starts without waiting for the
 * permissions of the user, so on a page opened by its address they may still be on their way.
 */
export function firstReadableSection(): Observable<string> {
	const store = inject(Store);
	return race(
		store.userRolePermissions$.pipe(filter((permissions) => !!permissions?.length)),
		timer(store.userId ? PERMISSIONS_WAIT_MS : 0)
	).pipe(
		take(1),
		map(() => sectionFor(store))
	);
}

function sectionFor(store: Store): string {
	if (store.hasPermission(PermissionsEnum.PURCHASE_ORDERS_VIEW)) {
		return PURCHASE_ORDERS_LINK;
	}
	if (store.hasPermission(PermissionsEnum.GOODS_RECEIPTS_VIEW)) {
		return GOODS_RECEIPTS_LINK;
	}
	return store.hasPermission(PermissionsEnum.VENDOR_TERMS_VIEW) ? VENDOR_TERMS_LINK : PURCHASING_FALLBACK_LINK;
}

export const PURCHASING_ROUTES: Routes = [
	{
		path: '',
		component: PurchasingShellComponent,
		// The product services of the inventory pages are provided by those pages, so these pages bring their own.
		providers: [ProductService, ProductVariantService, PurchasingCatalogService],
		children: [
			{ path: '', pathMatch: 'full', redirectTo: firstReadableSection },
			{
				path: 'purchase-orders',
				...only(PermissionsEnum.PURCHASE_ORDERS_VIEW),
				loadComponent: () =>
					import('./purchase-orders/purchase-order-list.component').then((m) => m.PurchaseOrderListComponent)
			},
			{
				path: 'purchase-orders/new',
				...only(PermissionsEnum.PURCHASE_ORDERS_CREATE),
				loadComponent: () =>
					import('./purchase-orders/purchase-order-form.component').then((m) => m.PurchaseOrderFormComponent)
			},
			{
				path: 'purchase-orders/:id/edit',
				...only(PermissionsEnum.PURCHASE_ORDERS_EDIT),
				loadComponent: () =>
					import('./purchase-orders/purchase-order-form.component').then((m) => m.PurchaseOrderFormComponent)
			},
			{
				path: 'purchase-orders/:id',
				...only(PermissionsEnum.PURCHASE_ORDERS_VIEW),
				loadComponent: () =>
					import('./purchase-orders/purchase-order-detail.component').then(
						(m) => m.PurchaseOrderDetailComponent
					)
			},
			{
				path: 'receipts',
				...only(PermissionsEnum.GOODS_RECEIPTS_VIEW),
				loadComponent: () =>
					import('./receipts/goods-receipt-list.component').then((m) => m.GoodsReceiptListComponent)
			},
			{
				path: 'receipts/:id',
				...only(PermissionsEnum.GOODS_RECEIPTS_VIEW),
				loadComponent: () =>
					import('./receipts/goods-receipt-detail.component').then((m) => m.GoodsReceiptDetailComponent)
			},
			{
				path: 'vendor-terms',
				...only(PermissionsEnum.VENDOR_TERMS_VIEW),
				loadComponent: () =>
					import('./vendor-terms/vendor-term-list.component').then((m) => m.VendorTermListComponent)
			},
			{
				path: 'vendor-terms/bulk',
				...only(PermissionsEnum.VENDOR_TERMS_EDIT),
				loadComponent: () =>
					import('./vendor-terms/vendor-term-bulk.component').then((m) => m.VendorTermBulkComponent)
			}
		]
	}
];
