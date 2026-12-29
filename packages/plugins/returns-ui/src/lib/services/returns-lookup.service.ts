import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { catchError, forkJoin, map, Observable, of } from 'rxjs';
import {
	AddressType,
	ID,
	IOrder,
	IOrderAddress,
	IOrderLine,
	IPagination,
	IProductVariant,
	IWarehouse,
	PermissionsEnum
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { INamedOption, IOrderBrief, IOrderItem } from '../models/returns.model';
import { ReturnsAccessService } from './returns-access.service';

type OrderWithDetails = IOrder & { lines?: IOrderLine[]; addresses?: IOrderAddress[] };

/** Who the order is for: the name on its address, else a company, an email or a phone. */
export function customerOf(order: OrderWithDetails): string | null {
	const addresses = order.addresses ?? [];
	const address = addresses.find((one) => one.type === AddressType.BILLING) ?? addresses[0];
	const fullName = [address?.firstName, address?.lastName].filter(Boolean).join(' ');
	return address?.contactName || fullName || address?.company || order.email || address?.email || order.phone || null;
}

function briefOf(order: OrderWithDetails): IOrderBrief {
	const items = new Map<ID, IOrderItem>();
	for (const line of order.lines ?? []) {
		const item = { title: line.title, sku: line.sku };
		if (line.id) items.set(line.id, item);
		if (line.variantId && !items.has(line.variantId)) items.set(line.variantId, item);
	}
	return { id: order.id as ID, number: order.number, customer: customerOf(order), items };
}

/**
 * What the desk reads from the rest of the platform: the order behind a request, and the choices of a dialog. All of
 * it is an addition to the page: where the person may not see it, or the capability is off, the page does without.
 */
@Injectable({ providedIn: 'root' })
export class ReturnsLookupService {
	private readonly http = inject(HttpClient);
	private readonly access = inject(ReturnsAccessService);

	/** The orders of a page of requests, in one request. */
	orders(ids: readonly (ID | null | undefined)[]): Observable<ReadonlyMap<ID, IOrderBrief>> {
		const wanted = [...new Set(ids)].filter((id): id is ID => !!id);
		if (!wanted.length || !this.access.holds(PermissionsEnum.ORDERS_VIEW)) return of(new Map());
		const scope = this.access.scope();
		return this.http
			.get<IPagination<OrderWithDetails>>(`${API_PREFIX}/orders`, {
				params: toParams({
					where: wanted.map((id) => ({ id, ...scope })),
					relations: ['addresses'],
					take: wanted.length
				})
			})
			.pipe(
				map(({ items }) => new Map(items.map((order) => [order.id as ID, briefOf(order)]))),
				catchError(() => of(new Map()))
			);
	}

	/** One order with the titles of its lines. */
	order(id: ID | null | undefined): Observable<IOrderBrief | null> {
		if (!id || !this.access.holds(PermissionsEnum.ORDERS_VIEW)) return of(null);
		return this.http.get<OrderWithDetails>(`${API_PREFIX}/orders/${id}`).pipe(
			map(briefOf),
			catchError(() => of(null))
		);
	}

	/** The references of product variants: goods sent out that are not on the order have no other name here. */
	variants(ids: readonly ID[]): Observable<ReadonlyMap<ID, string>> {
		const wanted = [...new Set(ids)];
		if (!wanted.length) return of(new Map());
		return forkJoin(
			wanted.map((id) =>
				this.http.get<IProductVariant>(`${API_PREFIX}/product-variants/${id}`).pipe(catchError(() => of(null)))
			)
		).pipe(
			map(
				(variants) =>
					new Map(
						variants.flatMap((variant, index): [ID, string][] =>
							variant?.internalReference ? [[wanted[index], variant.internalReference]] : []
						)
					)
			)
		);
	}

	/** The places goods can be received at. */
	warehouses(): Observable<INamedOption[]> {
		return this.options<IWarehouse>('warehouses', PermissionsEnum.ORG_INVENTORY_VIEW);
	}

	shippingOptions(): Observable<INamedOption[]> {
		return this.options<INamedOption>('shipping-options', PermissionsEnum.SHIPPING_OPTIONS_VIEW);
	}

	private options<T extends { id?: ID; name: string }>(
		route: string,
		permission: PermissionsEnum
	): Observable<INamedOption[]> {
		if (!this.access.holds(permission)) return of([]);
		return this.http
			.get<IPagination<T>>(`${API_PREFIX}/${route}`, { params: toParams({ where: this.access.scope() }) })
			.pipe(
				map(({ items }) =>
					items
						.map(({ id, name }) => ({ id: id as ID, name }))
						.sort((one, other) => one.name.localeCompare(other.name))
				),
				catchError(() => of([]))
			);
	}
}
