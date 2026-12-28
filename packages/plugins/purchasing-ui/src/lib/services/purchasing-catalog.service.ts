import { inject, Injectable } from '@angular/core';
import { defer, EMPTY, forkJoin, from, Observable, of } from 'rxjs';
import { catchError, expand, map, scan, shareReplay, switchMap, take } from 'rxjs/operators';
import { ICurrency, ID, IOrganizationVendor, IProductTranslated, IProductVariant, IWarehouse } from '@gauzy/contracts';
import {
	CurrencyService,
	OrganizationVendorsService,
	ProductService,
	ProductVariantService,
	Store,
	WarehouseService
} from '@gauzy/ui-core/core';
import { PurchasingChoice } from '../purchasing-ui.types';
import { PurchasingScope } from './purchasing-context.service';

/** Products asked for at once: the most the API serves in a page. */
export const PRODUCT_PAGE_SIZE = 100;

/**
 * What the forms choose from (vendors, warehouses, currencies, product variants) and the names of the variants the
 * records point at by id. Read through the services the vendor, warehouse and inventory pages already use.
 */
@Injectable()
export class PurchasingCatalogService {
	private readonly store = inject(Store);
	private readonly vendorsApi = inject(OrganizationVendorsService);
	private readonly warehousesApi = inject(WarehouseService);
	private readonly productsApi = inject(ProductService);
	private readonly variantsApi = inject(ProductVariantService);
	private readonly currenciesApi = inject(CurrencyService);

	private readonly variantNamesById = new Map<ID, Observable<string | null>>();
	private readonly productsById = new Map<ID, Observable<IProductTranslated | null>>();

	vendors({ organizationId, tenantId }: PurchasingScope): Observable<PurchasingChoice[]> {
		return defer(() => this.vendorsApi.getAll({ organizationId, tenantId }, [], { name: 'ASC' })).pipe(
			map(({ items }) =>
				items.map((vendor: IOrganizationVendor & { currency?: string }) => ({
					value: vendor.id,
					label: vendor.name,
					...(vendor.currency ? { currency: vendor.currency } : {})
				}))
			)
		);
	}

	warehouses({ organizationId, tenantId }: PurchasingScope): Observable<PurchasingChoice[]> {
		return defer(() => this.warehousesApi.getAll({ organizationId, tenantId })).pipe(
			map(({ items }) =>
				byLabel(items.map((warehouse: IWarehouse) => ({ value: warehouse.id, label: warehouse.name })))
			)
		);
	}

	currencies(): Observable<PurchasingChoice[]> {
		this.currenciesApi.find$.next(true);
		return this.currenciesApi.currencies$.pipe(
			map((currencies: ICurrency[]) =>
				currencies.map(({ isoCode, currency }) => ({ value: isoCode, label: `${isoCode} ${currency}` }))
			)
		);
	}

	/**
	 * Every variant of the organization's products, page after page: each page is added to what the picker already
	 * offers, so it can be used while the rest is still loading.
	 */
	variants({ organizationId, tenantId }: PurchasingScope): Observable<PurchasingChoice[]> {
		const page = (number: number) =>
			from(
				this.productsApi.getAllTranslated(
					{ relations: ['variants'], findInput: { organizationId, tenantId } },
					{ page: number, take: PRODUCT_PAGE_SIZE },
					this.language
				)
			).pipe(map(({ items }) => ({ number, items })));

		return defer(() => page(1)).pipe(
			expand(({ number, items }) => (items.length < PRODUCT_PAGE_SIZE ? EMPTY : page(number + 1))),
			map(({ items }) =>
				items.flatMap((product: IProductTranslated) =>
					(product.variants ?? []).map((variant) => ({
						value: variant.id,
						label: variantLabel(product, variant)
					}))
				)
			),
			scan((all, added) => byLabel([...all, ...added]), [] as PurchasingChoice[])
		);
	}

	/** The names of the given variants. One that cannot be read (no inventory permission, removed) is left out. */
	variantNames(ids: (ID | null | undefined)[]): Observable<Map<ID, string>> {
		const distinct = [...new Set(ids.filter((id): id is ID => !!id))];
		if (!distinct.length) {
			return of(new Map());
		}
		return forkJoin(distinct.map((id) => this.variantName(id).pipe(map((name) => [id, name] as const)))).pipe(
			map((names) => new Map(names.filter((entry): entry is readonly [ID, string] => !!entry[1])))
		);
	}

	private variantName(id: ID): Observable<string | null> {
		return remembered(this.variantNamesById, id, () =>
			from(this.variantsApi.getProductVariant(id)).pipe(
				switchMap((variant) =>
					this.product(variant.productId).pipe(map((product) => variantLabel(product, variant) || null))
				)
			)
		);
	}

	private product(id: ID): Observable<IProductTranslated | null> {
		return remembered(this.productsById, id, () => from(this.productsApi.getOneTranslated(id, [], this.language)));
	}

	private get language(): string {
		return this.store.preferredLanguage || 'en';
	}
}

/** `Desk lamp (Black-Large)`: the product's name and the reference its options make up. */
export function variantLabel(
	product: Pick<IProductTranslated, 'name' | 'code'> | null | undefined,
	variant: Pick<IProductVariant, 'internalReference'>
): string {
	const name = product?.name || product?.code || '';
	const reference = variant.internalReference ?? '';
	return name && reference ? `${name} (${reference})` : name || reference;
}

function byLabel(choices: PurchasingChoice[]): PurchasingChoice[] {
	return [...choices].sort((a, b) => a.label.localeCompare(b.label));
}

/** Asks once per id. A failure answers null and is forgotten, so the next page asks again. */
function remembered<T>(
	cache: Map<ID, Observable<T | null>>,
	id: ID,
	ask: () => Observable<T | null>
): Observable<T | null> {
	const known = cache.get(id);
	if (known) {
		return known;
	}
	const answer = defer(ask).pipe(
		take(1),
		catchError(() => {
			cache.delete(id);
			return of(null);
		}),
		shareReplay({ bufferSize: 1, refCount: false })
	);
	cache.set(id, answer);
	return answer;
}
