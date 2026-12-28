import { BehaviorSubject } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	GoodsReceipt,
	PurchaseOrder,
	PurchaseOrderFlow,
	PurchaseOrderLine,
	VendorProductTerm
} from '../lib/purchasing-ui.types';

/** The part of the app's `Store` these pages read, for a user who holds the given permissions. */
export function storeOf(permissions: PermissionsEnum[], { enabled = true, organization = true, switches = true } = {}) {
	const selected = organization ? { id: 'org-1', tenantId: 'tenant-1', currency: 'EUR' } : null;
	const state = { enabled, permissions };
	const featureOrganizations$ = new BehaviorSubject<unknown[]>([]);
	const featureTenant$ = new BehaviorSubject<unknown[]>(switches ? [{}] : []);
	return {
		state,
		selectedOrganization: selected as { id: string; tenantId: string; currency: string } | null,
		selectedOrganization$: new BehaviorSubject<unknown>(selected),
		featureOrganizations$,
		featureTenant$,
		get featureOrganizations() {
			return featureOrganizations$.value;
		},
		get featureTenant() {
			return featureTenant$.value;
		},
		userRolePermissions$: new BehaviorSubject<unknown[]>(permissions),
		userId: 'user-1' as string | null,
		user: { id: 'user-1', tenantId: 'tenant-1' },
		preferredLanguage: 'en',
		hasPermission: (permission: PermissionsEnum) => state.permissions.includes(permission),
		hasAnyPermission: (...any: PermissionsEnum[]) =>
			any.some((permission) => state.permissions.includes(permission)),
		hasFeatureEnabled: () => state.enabled
	};
}

export function orderLine(id: string, overrides: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine {
	return {
		id,
		variantId: `variant-${id}`,
		quantity: '10.000000',
		conversionFactor: '1.000000',
		receivedQuantity: '0.000000',
		damagedQuantity: '0.000000',
		billedQuantity: '0.000000',
		unitCost: '4.200000',
		taxRate: null,
		discountTotal: '0.000000',
		total: '42.000000',
		metadata: { pricing: { source: 'MANUAL', discountStated: false } },
		...overrides
	};
}

export function purchaseOrder(overrides: Partial<PurchaseOrder> = {}): PurchaseOrder {
	return {
		id: 'order-1',
		number: 'PO-0001',
		vendorId: 'vendor-1',
		vendor: { id: 'vendor-1', name: 'Acme Paper' } as PurchaseOrder['vendor'],
		warehouseId: 'warehouse-1',
		warehouse: { id: 'warehouse-1', name: 'Main warehouse' } as PurchaseOrder['warehouse'],
		status: 'DRAFT',
		currency: 'EUR',
		subtotal: '84.000000',
		discountTotal: '0.000000',
		taxTotal: '0.000000',
		shippingTotal: '0.000000',
		grandTotal: '84.000000',
		version: 3,
		lines: [orderLine('a'), orderLine('b')],
		...overrides
	};
}

export function orderFlow(overrides: Partial<PurchaseOrderFlow> = {}): PurchaseOrderFlow {
	return {
		purchaseOrder: { purchaseOrderId: 'order-1', number: 'PO-0001', status: 'SENT', version: 3 },
		lines: [],
		receipts: [],
		bills: [],
		hiddenBillCount: 0,
		...overrides
	};
}

export function goodsReceipt(overrides: Partial<GoodsReceipt> = {}): GoodsReceipt {
	return {
		id: 'receipt-1',
		number: 'GR-0001',
		status: 'POSTED',
		purchaseOrderId: 'order-1',
		purchaseOrder: { id: 'order-1', number: 'PO-0001' },
		warehouse: { id: 'warehouse-1', name: 'Main warehouse' } as GoodsReceipt['warehouse'],
		receivedAt: '2026-12-20T00:00:00.000Z',
		version: 1,
		lines: [
			{
				id: 'receipt-line-1',
				variantId: 'variant-a',
				quantity: '4.000000',
				damagedQuantity: '1.000000',
				unitCost: '4.200000',
				batchNumber: 'B-7'
			}
		],
		...overrides
	};
}

export function vendorTerm(overrides: Partial<VendorProductTerm> = {}): VendorProductTerm {
	return {
		id: 'term-1',
		vendorId: 'vendor-1',
		vendor: { id: 'vendor-1', name: 'Acme Paper' } as VendorProductTerm['vendor'],
		variantId: 'variant-a',
		currency: 'EUR',
		unitCost: '0.900000',
		minQuantity: '100.000000',
		packSize: '12.000000',
		packLabel: 'case',
		leadTimeDays: 5,
		discountPercent: '0.050000',
		priority: 100,
		status: 'ACTIVE',
		...overrides
	};
}

/** A request no answer came back for, as Angular's `HttpClient` hands it over. */
export const NO_ANSWER = { status: 0, error: { type: 'error' } };

/** A request the API refused, as Angular's `HttpClient` hands it over. */
export function refusal(status: number, message?: string | string[]) {
	return { status, error: { statusCode: status, message } };
}
