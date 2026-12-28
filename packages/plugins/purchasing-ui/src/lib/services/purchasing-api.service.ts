import { HttpClient, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ID, IPagination } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import {
	GoodsReceipt,
	GoodsReceiptStatus,
	PurchaseOrder,
	PurchaseOrderCreateInput,
	PurchaseOrderEditInput,
	PurchaseOrderFlow,
	PurchaseOrderStatus,
	ReceivePurchaseOrderInput,
	VendorProductTerm,
	VendorProductTermInput,
	VendorTermStatus
} from '../purchasing-ui.types';

/** One page of a list: how many rows, and how many come before them. */
export interface PageRequest {
	take: number;
	skip: number;
}

/** What every list is narrowed to. */
interface OrganizationFilter {
	organizationId?: ID;
}

export interface PurchaseOrderFilter extends OrganizationFilter {
	number?: string;
	status?: PurchaseOrderStatus | null;
	vendorId?: ID | null;
}

export interface GoodsReceiptFilter extends OrganizationFilter {
	number?: string;
	status?: GoodsReceiptStatus | null;
	warehouseId?: ID | null;
}

export interface VendorTermFilter extends OrganizationFilter {
	vendorId?: ID | null;
	variantId?: ID | null;
	status?: VendorTermStatus | null;
}

/** The steps of an order that take a note or a reason only. */
export type PurchaseOrderStep = 'approve' | 'send' | 'acknowledge' | 'cancel' | 'close';

/** The purchasing routes of the API. */
@Injectable({ providedIn: 'root' })
export class PurchasingApiService {
	private readonly http = inject(HttpClient);
	private readonly ordersUrl = `${API_PREFIX}/purchase-orders`;
	private readonly receiptsUrl = `${API_PREFIX}/goods-receipts`;
	private readonly termsUrl = `${API_PREFIX}/vendor-product-terms`;

	orders(filter: PurchaseOrderFilter, page: PageRequest): Observable<IPagination<PurchaseOrder>> {
		return this.http.get<IPagination<PurchaseOrder>>(this.ordersUrl, {
			params: listParams(filter, page, ['vendor', 'warehouse'], { createdAt: 'DESC' })
		});
	}

	order(id: ID): Observable<PurchaseOrder> {
		return this.http.get<PurchaseOrder>(`${this.ordersUrl}/${id}`).pipe(map(inWrittenOrder));
	}

	orderFlow(id: ID): Observable<PurchaseOrderFlow> {
		return this.http.get<PurchaseOrderFlow>(`${this.ordersUrl}/${id}/flow`);
	}

	createOrder(input: PurchaseOrderCreateInput, idempotencyKey: string): Observable<PurchaseOrder> {
		return this.http.post<PurchaseOrder>(this.ordersUrl, input, {
			headers: new HttpHeaders({ 'Idempotency-Key': idempotencyKey })
		});
	}

	updateOrder(id: ID, version: number, input: PurchaseOrderEditInput): Observable<PurchaseOrder> {
		return this.http.put<PurchaseOrder>(`${this.ordersUrl}/${id}`, input, { headers: ifMatch(version) });
	}

	deleteOrder(id: ID): Observable<unknown> {
		return this.http.delete(`${this.ordersUrl}/${id}`);
	}

	/** Moves an order on. The text is the reason of a cancellation or a closing, and the note of any other step. */
	stepOrder(id: ID, version: number, step: PurchaseOrderStep, text?: string): Observable<PurchaseOrder> {
		const body = !text ? {} : step === 'cancel' || step === 'close' ? { reason: text } : { note: text };
		return this.http.post<PurchaseOrder>(`${this.ordersUrl}/${id}/${step}`, body, { headers: ifMatch(version) });
	}

	receiveOrder(
		id: ID,
		version: number,
		input: ReceivePurchaseOrderInput,
		idempotencyKey: string
	): Observable<GoodsReceipt> {
		return this.http.post<GoodsReceipt>(`${this.ordersUrl}/${id}/receipts`, input, {
			headers: ifMatch(version).set('Idempotency-Key', idempotencyKey)
		});
	}

	receipts(filter: GoodsReceiptFilter, page: PageRequest): Observable<IPagination<GoodsReceipt>> {
		return this.http.get<IPagination<GoodsReceipt>>(this.receiptsUrl, {
			params: listParams(filter, page, ['warehouse', 'purchaseOrder'], { receivedAt: 'DESC' })
		});
	}

	receipt(id: ID): Observable<GoodsReceipt> {
		return this.http.get<GoodsReceipt>(`${this.receiptsUrl}/${id}`).pipe(map(inWrittenOrder));
	}

	cancelReceipt(id: ID, reason?: string): Observable<GoodsReceipt> {
		return this.http.post<GoodsReceipt>(`${this.receiptsUrl}/${id}/cancel`, reason ? { reason } : {});
	}

	terms(filter: VendorTermFilter, page: PageRequest): Observable<IPagination<VendorProductTerm>> {
		return this.http.get<IPagination<VendorProductTerm>>(this.termsUrl, {
			params: listParams(filter, page, ['vendor'], { createdAt: 'DESC' })
		});
	}

	createTerm(input: VendorProductTermInput): Observable<VendorProductTerm> {
		return this.http.post<VendorProductTerm>(this.termsUrl, input);
	}

	updateTerm(id: ID, input: VendorProductTermInput): Observable<VendorProductTerm> {
		return this.http.put<VendorProductTerm>(`${this.termsUrl}/${id}`, input);
	}

	deleteTerm(id: ID): Observable<unknown> {
		return this.http.delete(`${this.termsUrl}/${id}`);
	}

	saveTerms(terms: VendorProductTermInput[]): Observable<VendorProductTerm[]> {
		return this.http.post<VendorProductTerm[]>(`${this.termsUrl}/bulk`, { terms });
	}
}

/** The API answers the lines of a record in no order of its own, so a line would change its place once it is updated. */
function inWrittenOrder<T extends { lines?: { createdAt?: Date | string }[] }>(record: T): T {
	const writtenAt = (line: { createdAt?: Date | string }) => new Date(line.createdAt ?? 0).getTime();
	return record.lines ? { ...record, lines: [...record.lines].sort((a, b) => writtenAt(a) - writtenAt(b)) } : record;
}

/** The version of the record the user is looking at: the API refuses a write to a record that changed since. */
function ifMatch(version: number): HttpHeaders {
	return new HttpHeaders({ 'If-Match': String(version) });
}

function listParams(filter: object, page: PageRequest, relations: string[], order: Record<string, 'ASC' | 'DESC'>) {
	const where = Object.fromEntries(
		Object.entries(filter).filter(([, value]) => value !== undefined && value !== null && value !== '')
	);
	return toParams({
		...(Object.keys(where).length ? { where } : {}),
		relations,
		order,
		take: page.take,
		skip: page.skip
	});
}
