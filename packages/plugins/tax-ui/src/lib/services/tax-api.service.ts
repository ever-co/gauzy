import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { EMPTY, expand, map, Observable, reduce } from 'rxjs';
import { ID, IPagination } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { TAX_PAGE_SIZE } from '../tax-ui.constants';
import {
	IResolvedTaxRate,
	IResolvedTaxRegime,
	ITaxCalculateRequest,
	ITaxCalculation,
	ITaxCategory,
	ITaxRate,
	ITaxRatePart,
	ITaxRecord,
	ITaxRegime,
	ITaxRegimeRate,
	ITaxResolveRequest
} from '../tax-ui.models';

/** The organization whose records are read and written. */
export interface ITaxScope {
	organizationId: ID;
	tenantId: ID;
}

/** The members a write states. `null` clears one; an update leaves the members it does not state as they are. */
export type TaxInput<T> = { [K in keyof T]?: T[K] | null };

/** The routes the three kinds of tax record share. */
export class TaxResource<T extends ITaxRecord> {
	constructor(
		private readonly http: HttpClient,
		private readonly url: string
	) {}

	/**
	 * Every record of the organization, the deleted ones too. The plain list route takes no filter, so this reads the
	 * paginated one, page by page.
	 */
	all(scope: ITaxScope, relations: string[] = []): Observable<T[]> {
		return this.page(scope, relations, 1).pipe(
			expand(({ items, total }, index) => {
				const read = (index + 1) * TAX_PAGE_SIZE;
				return items.length && read < total ? this.page(scope, relations, index + 2) : EMPTY;
			}),
			reduce((records, { items }) => [...records, ...items], [] as T[])
		);
	}

	create({ organizationId, tenantId }: ITaxScope, input: TaxInput<T>): Observable<T> {
		return this.http.post<T>(this.url, { ...input, organizationId, tenantId });
	}

	update(id: ID, { organizationId, tenantId }: ITaxScope, input: TaxInput<T>): Observable<T> {
		return this.http.put<T>(`${this.url}/${id}`, { ...input, organizationId, tenantId });
	}

	/** Deletes a record so that it can be restored: documents already taxed keep naming it. */
	remove(id: ID): Observable<unknown> {
		return this.http.delete(`${this.url}/${id}`);
	}

	recover(id: ID): Observable<unknown> {
		return this.http.put(`${this.url}/${id}/recover`, {});
	}

	private page(
		{ organizationId, tenantId }: ITaxScope,
		relations: string[],
		skip: number
	): Observable<IPagination<T>> {
		const params = toParams({
			where: { organizationId, tenantId },
			relations,
			order: { id: 'ASC' },
			withDeleted: true,
			take: TAX_PAGE_SIZE,
			skip
		});
		return this.http
			.get<IPagination<T>>(`${this.url}/pagination`, { params })
			.pipe(map(({ items = [], total = 0 }) => ({ items, total })));
	}
}

/** The tax routes of the API. All of them answer 404 while `FEATURE_TAX` is off. */
@Injectable({ providedIn: 'root' })
export class TaxApiService {
	private readonly http = inject(HttpClient);
	private readonly ratesUrl = `${API_PREFIX}/tax-rates`;
	private readonly regimesUrl = `${API_PREFIX}/tax-regimes`;

	readonly categories = new TaxResource<ITaxCategory>(this.http, `${API_PREFIX}/tax-categories`);
	readonly rates = new TaxResource<ITaxRate>(this.http, this.ratesUrl);
	readonly regimes = new TaxResource<ITaxRegime>(this.http, this.regimesUrl);

	/** The parts of a rate, in the order they are applied. A rate without any is one tax line of the whole rate. */
	parts(rateId: ID): Observable<ITaxRatePart[]> {
		return this.http.get<ITaxRatePart[]>(`${this.ratesUrl}/${rateId}/parts`);
	}

	/**
	 * Replaces the whole list; the shares have to add up, so parts are never written one by one. The API checks the
	 * organization on every part, not once on the request.
	 */
	setParts(rateId: ID, { organizationId, tenantId }: ITaxScope, parts: ITaxRatePart[]): Observable<ITaxRatePart[]> {
		return this.http.put<ITaxRatePart[]>(`${this.ratesUrl}/${rateId}/parts`, {
			parts: parts.map((part) => ({ ...part, organizationId, tenantId }))
		});
	}

	regimeRates(regimeId: ID): Observable<ITaxRegimeRate[]> {
		return this.http.get<ITaxRegimeRate[]>(`${this.regimesUrl}/${regimeId}/rates`);
	}

	/** Replaces the rates of a regime; the API refuses an empty list. */
	setRegimeRates(regimeId: ID, taxRateIds: ID[]): Observable<ITaxRegimeRate[]> {
		return this.http.put<ITaxRegimeRate[]>(`${this.regimesUrl}/${regimeId}/rates`, { taxRateIds });
	}

	/** The general rates of a category at a destination. The route selects no regime. */
	resolveRates(request: ITaxResolveRequest): Observable<IResolvedTaxRate[]> {
		return this.http.post<IResolvedTaxRate[]>(`${this.ratesUrl}/resolve`, request);
	}

	/** The regime a document falls under, or null when none does and the general rates apply. */
	resolveRegime(request: ITaxResolveRequest): Observable<IResolvedTaxRegime | null> {
		return this.http
			.post<IResolvedTaxRegime | null>(`${this.regimesUrl}/resolve`, request)
			.pipe(map((regime) => (regime?.taxRegimeId ? regime : null)));
	}

	/** The tax of an amount under the regime of the document. Nothing is stored. */
	calculate(request: ITaxCalculateRequest): Observable<ITaxCalculation> {
		return this.http.post<ITaxCalculation>(`${this.ratesUrl}/calculate`, request);
	}
}
