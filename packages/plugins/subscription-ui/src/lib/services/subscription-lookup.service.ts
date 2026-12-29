import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { catchError, defer, EMPTY, expand, forkJoin, map, Observable, of, scan, switchMap } from 'rxjs';
import {
	ICurrency,
	ID,
	IOrganizationContact,
	IPagination,
	IProductTranslated,
	IProductVariant,
	PermissionsEnum
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { IChoice, ISubscriptionPlan } from '../models/subscription.model';
import { SubscriptionAccessService } from './subscription-access.service';

const CONTACTS = `${API_PREFIX}/organization-contact/pagination`;
const PRODUCTS = `${API_PREFIX}/products/local`;

/** Products asked for at once: the most the API serves in a page. */
export const PRODUCT_PAGE_SIZE = 100;
/** Customers offered for the letters typed so far. */
const CUSTOMERS_OFFERED = 20;

/** What a plan may sell, as one value of a picker. */
export const targetValue = {
	product: (id: ID): string => `product:${id}`,
	variant: (id: ID): string => `variant:${id}`
};

/** `Desk lamp (Black-Large)`: the product's name and the reference its options make up. */
function variantLabel(product: Pick<IProductTranslated, 'name' | 'code'> | null, reference?: string): string {
	const name = product?.name || product?.code || '';
	return name && reference ? `${name} (${reference})` : name || reference || '';
}

/**
 * The names behind the ids of these pages, and the choices of their forms, read from the rest of the platform. All of
 * it is an addition to the page: where the person may not see it, the page does without.
 */
@Injectable({ providedIn: 'root' })
export class SubscriptionLookupService {
	private readonly http = inject(HttpClient);
	private readonly access = inject(SubscriptionAccessService);
	private readonly translate = inject(TranslateService);

	/** The names of the customers of a page of subscriptions, in one request. */
	customers(ids: readonly (ID | null | undefined)[]): Observable<ReadonlyMap<ID, string>> {
		const wanted = distinct(ids);
		if (!wanted.length || !this.mayReadCustomers()) return of(new Map());
		return this.contacts({ where: wanted.map((id) => this.scoped({ id })), take: wanted.length }).pipe(
			map((choices) => new Map(choices.map(({ value, label }) => [value, label])))
		);
	}

	/** The customers whose name has these letters in it. */
	findCustomers(letters: string): Observable<IChoice[]> {
		if (!this.mayReadCustomers()) return of([]);
		const name = letters.trim();
		return this.contacts({
			where: this.scoped(name ? { name } : {}),
			order: { name: 'ASC' },
			take: CUSTOMERS_OFFERED
		});
	}

	mayReadCustomers(): boolean {
		return this.access.holds(PermissionsEnum.ORG_CONTACT_VIEW);
	}

	/** The plans of a page of subscriptions, in one request. One that was removed since has no name here. */
	plans(ids: readonly (ID | null | undefined)[]): Observable<ReadonlyMap<ID, ISubscriptionPlan>> {
		const wanted = distinct(ids);
		if (!wanted.length) return of(new Map());
		return this.http
			.get<IPagination<ISubscriptionPlan>>(`${API_PREFIX}/subscription-plans`, {
				params: toParams({ where: wanted.map((id) => this.scoped({ id })), take: wanted.length })
			})
			.pipe(
				map(({ items }) => new Map(items.map((plan) => [plan.id, plan]))),
				catchError(() => of(new Map()))
			);
	}

	/** The names of product variants; one that cannot be read is left out. */
	variants(ids: readonly ID[]): Observable<ReadonlyMap<ID, string>> {
		const wanted = distinct(ids);
		if (!wanted.length) return of(new Map());
		return forkJoin(wanted.map((id) => this.variant(id))).pipe(
			map(
				(names) =>
					new Map(names.flatMap((name, index): [ID, string][] => (name ? [[wanted[index], name]] : [])))
			)
		);
	}

	/** The product or the variant a plan sells, by name. */
	target(plan: Pick<ISubscriptionPlan, 'productId' | 'variantId'>): Observable<string | null> {
		if (plan.variantId) return this.variant(plan.variantId);
		return plan.productId ? this.product(plan.productId).pipe(map((found) => found?.name ?? null)) : of(null);
	}

	mayReadProducts(): boolean {
		return this.access.holds(PermissionsEnum.ORG_INVENTORY_VIEW);
	}

	/**
	 * What a plan may sell: every product and every variant of it, page after page. Each page is added to what the
	 * picker already offers, so it can be used while the rest is still loading.
	 */
	targets(): Observable<IChoice[]> {
		if (!this.mayReadProducts()) return of([]);
		const page = (number: number) =>
			this.http
				.get<IPagination<IProductTranslated>>(`${PRODUCTS}/${this.language}`, {
					params: {
						data: JSON.stringify({ relations: ['variants'], findInput: this.access.scope() }),
						page: number,
						take: PRODUCT_PAGE_SIZE
					}
				})
				.pipe(map(({ items }) => ({ number, items })));
		return defer(() => page(1)).pipe(
			expand(({ number, items }) => (items.length < PRODUCT_PAGE_SIZE ? EMPTY : page(number + 1))),
			map(({ items }) => items.flatMap(choicesOf)),
			scan((all, added) => byLabel([...all, ...added]), [] as IChoice[]),
			catchError(() => of([]))
		);
	}

	currencies(): Observable<IChoice[]> {
		return this.http.get<IPagination<ICurrency>>(`${API_PREFIX}/currency`).pipe(
			map(({ items }) =>
				byLabel(items.map(({ isoCode, currency }) => ({ value: isoCode, label: `${isoCode} ${currency}` })))
			),
			catchError(() => of([]))
		);
	}

	private contacts(query: object): Observable<IChoice[]> {
		return this.http.get<IPagination<IOrganizationContact>>(CONTACTS, { params: toParams(query) }).pipe(
			map(({ items }) => items.map(({ id, name }) => ({ value: id as ID, label: name }))),
			catchError(() => of([]))
		);
	}

	private variant(id: ID): Observable<string | null> {
		return this.http.get<IProductVariant>(`${API_PREFIX}/product-variants/${id}`).pipe(
			switchMap((variant) =>
				this.product(variant.productId).pipe(
					map((product) => variantLabel(product, variant.internalReference) || null)
				)
			),
			catchError(() => of(null))
		);
	}

	private product(id: ID | null | undefined): Observable<IProductTranslated | null> {
		if (!id || !this.mayReadProducts()) return of(null);
		return this.http
			.get<IProductTranslated>(`${PRODUCTS}/${this.language}/${id}`, { params: { data: '{}' } })
			.pipe(catchError(() => of(null)));
	}

	private scoped<T extends object>(where: T): T & { organizationId: ID; tenantId?: ID } {
		return { ...where, ...this.access.scope() };
	}

	private get language(): string {
		return this.translate.getCurrentLang() || 'en';
	}
}

function distinct(ids: readonly (ID | null | undefined)[]): ID[] {
	return [...new Set(ids)].filter((id): id is ID => !!id);
}

function choicesOf(product: IProductTranslated): IChoice[] {
	return [
		{ value: targetValue.product(product.id as ID), label: variantLabel(product) },
		...(product.variants ?? []).map((variant) => ({
			value: targetValue.variant(variant.id as ID),
			label: variantLabel(product, variant.internalReference)
		}))
	];
}

function byLabel(choices: IChoice[]): IChoice[] {
	return [...choices].sort((one, other) => one.label.localeCompare(other.label));
}
