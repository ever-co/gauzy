import { HttpClient, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ID, IPagination } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import {
	DecimalText,
	ICaseListQuery,
	IOrderClaim,
	IOrderExchange,
	IOrderReturn,
	IReceiveReturnBody,
	IRefundReturnBody,
	IReturnReason,
	IReturnReceipt,
	IReturnShipment,
	IShipReturnBody
} from '../models/returns.model';
import { RETURN_REASONS_READ } from '../returns-ui.constants';
import { ReturnsAccessService } from './returns-access.service';

const RETURNS = `${API_PREFIX}/order-returns`;
const CLAIMS = `${API_PREFIX}/order-claims`;
const EXCHANGES = `${API_PREFIX}/order-exchanges`;
const REASONS = `${API_PREFIX}/order-return-reasons`;

/** The return a change is made to, with the version the person saw. */
type SeenReturn = Pick<IOrderReturn, 'id' | 'version'>;

/** A text left empty is not sent: the API would keep the empty one in place of what it holds. */
function stated<T extends object>(body: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(body).filter(([, value]) => value !== undefined && value !== null && value !== '')
	) as Partial<T>;
}

/**
 * The routes of the returns API (`@gauzy/plugin-returns`): `/order-returns`, `/order-claims`, `/order-exchanges` and
 * `/order-return-reasons`. All of them answer 404 while `FEATURE_RETURNS` is off for the tenant, and 403 without the
 * permission of the route.
 *
 * Every change of a return names the version it was decided on (`If-Match`), and is refused with 409 when somebody
 * changed the return meanwhile. Receiving and refunding also carry an `Idempotency-Key`, see `RetryKey`.
 */
@Injectable({ providedIn: 'root' })
export class ReturnsApiService {
	private readonly http = inject(HttpClient);
	private readonly access = inject(ReturnsAccessService);

	// ------------------------------------------------------------ returns

	returns(query: ICaseListQuery): Observable<IPagination<IOrderReturn>> {
		return this.list<IOrderReturn>(RETURNS, query);
	}

	return(id: ID): Observable<IOrderReturn> {
		return this.http.get<IOrderReturn>(`${RETURNS}/${id}`);
	}

	approveReturn(seen: SeenReturn, note?: string): Observable<IOrderReturn> {
		return this.changeReturn(seen, 'approve', stated({ note }));
	}

	rejectReturn(seen: SeenReturn, reason: string): Observable<IOrderReturn> {
		return this.changeReturn(seen, 'reject', { reason });
	}

	cancelReturn(seen: SeenReturn, reason?: string): Observable<IOrderReturn> {
		return this.changeReturn(seen, 'cancel', stated({ reason }));
	}

	closeReturn(seen: SeenReturn): Observable<IOrderReturn> {
		return this.changeReturn(seen, 'close', {});
	}

	receiveReturn(seen: SeenReturn, body: IReceiveReturnBody, key: string): Observable<IReturnReceipt> {
		return this.changeReturn(seen, 'receive', body, key);
	}

	refundReturn(seen: SeenReturn, body: IRefundReturnBody, key: string): Observable<unknown> {
		return this.changeReturn(seen, 'refund', stated(body), key);
	}

	/** Creates the shipment that brings the goods back. */
	shipReturn(seen: SeenReturn, body: IShipReturnBody): Observable<IReturnShipment> {
		return this.changeReturn(seen, 'shipping', stated(body));
	}

	// ------------------------------------------------------------ claims

	claims(query: ICaseListQuery): Observable<IPagination<IOrderClaim>> {
		return this.list<IOrderClaim>(CLAIMS, query);
	}

	claim(id: ID): Observable<IOrderClaim> {
		return this.http.get<IOrderClaim>(`${CLAIMS}/${id}`);
	}

	/** Approves a claim; one for money back pays the amount and closes. */
	approveClaim(id: ID, body: { refundAmount?: DecimalText; note?: string }): Observable<unknown> {
		return this.http.post(`${CLAIMS}/${id}/approve`, stated(body));
	}

	rejectClaim(id: ID, reason: string): Observable<IOrderClaim> {
		return this.http.post<IOrderClaim>(`${CLAIMS}/${id}/reject`, { reason });
	}

	cancelClaim(id: ID, reason?: string): Observable<IOrderClaim> {
		return this.http.post<IOrderClaim>(`${CLAIMS}/${id}/cancel`, stated({ reason }));
	}

	closeClaim(id: ID, note?: string): Observable<IOrderClaim> {
		return this.http.post<IOrderClaim>(`${CLAIMS}/${id}/close`, stated({ note }));
	}

	// ------------------------------------------------------------ exchanges

	exchanges(query: ICaseListQuery): Observable<IPagination<IOrderExchange>> {
		return this.list<IOrderExchange>(EXCHANGES, query);
	}

	exchange(id: ID): Observable<IOrderExchange> {
		return this.http.get<IOrderExchange>(`${EXCHANGES}/${id}`);
	}

	/** Approves an exchange, which works out what the customer still pays or gets back. */
	approveExchange(id: ID, note?: string): Observable<IOrderExchange> {
		return this.http.post<IOrderExchange>(`${EXCHANGES}/${id}/approve`, stated({ note }));
	}

	rejectExchange(id: ID, reason: string): Observable<IOrderExchange> {
		return this.http.post<IOrderExchange>(`${EXCHANGES}/${id}/reject`, { reason });
	}

	cancelExchange(id: ID, reason?: string): Observable<IOrderExchange> {
		return this.http.post<IOrderExchange>(`${EXCHANGES}/${id}/cancel`, stated({ reason }));
	}

	closeExchange(id: ID, note?: string): Observable<IOrderExchange> {
		return this.http.post<IOrderExchange>(`${EXCHANGES}/${id}/close`, stated({ note }));
	}

	// ------------------------------------------------------------ return reasons

	/** The reasons of the organization, the ones no longer offered included. */
	reasons(): Observable<IPagination<IReturnReason>> {
		return this.http.get<IPagination<IReturnReason>>(REASONS, {
			params: toParams({ where: this.access.scope(), order: { label: 'ASC' }, take: RETURN_REASONS_READ })
		});
	}

	createReason(
		reason: Pick<IReturnReason, 'code' | 'label' | 'description' | 'parentId'>
	): Observable<IReturnReason> {
		return this.http.post<IReturnReason>(REASONS, { ...stated(reason), ...this.owner() });
	}

	/** Renames or describes a reason; its code stays what it was, because returns are reported by it. */
	updateReason(id: ID, change: Pick<IReturnReason, 'label' | 'description'>): Observable<IReturnReason> {
		return this.http.put<IReturnReason>(`${REASONS}/${id}`, { ...change, ...this.owner() });
	}

	activateReason(id: ID): Observable<IReturnReason> {
		return this.http.post<IReturnReason>(`${REASONS}/${id}/activate`, { isActive: true, ...this.owner() });
	}

	/** Stops offering a reason. The row stays, so the returns that name it still read right. */
	deactivateReason(id: ID): Observable<IReturnReason> {
		return this.http.delete<IReturnReason>(`${REASONS}/${id}`);
	}

	private list<T>(url: string, { status, skip, take }: ICaseListQuery): Observable<IPagination<T>> {
		return this.http.get<IPagination<T>>(url, {
			params: toParams({
				where: { ...this.access.scope(), ...(status ? { status } : {}) },
				relations: ['lines'],
				order: { createdAt: 'DESC' },
				take,
				...(skip ? { skip } : {})
			})
		});
	}

	private changeReturn<T>(seen: SeenReturn, action: string, body: object, key?: string): Observable<T> {
		const headers = new HttpHeaders({
			'If-Match': `"${seen.version}"`,
			...(key ? { 'Idempotency-Key': key } : {})
		});
		return this.http.post<T>(`${RETURNS}/${seen.id}/${action}`, body, { headers });
	}

	/** The organization a reason belongs to; the reason routes require it in the body. */
	private owner(): { organizationId: ID } {
		return { organizationId: this.access.scope().organizationId };
	}
}
