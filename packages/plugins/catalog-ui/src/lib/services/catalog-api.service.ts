import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { EMPTY, expand, map, Observable, reduce } from 'rxjs';
import { ID, IPagination, IProduct } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { CHANNEL_PAGE_SIZE } from '../catalog-ui.constants';
import {
	CollectionType,
	ICatalogChannel,
	ICatalogCollection,
	ICatalogItem,
	ICatalogScope,
	ICatalogVariant,
	IChannelPublication,
	ICollectionChange,
	ICollectionProduct,
	ICollectionVariant,
	IProductRelation,
	ItemNotSold,
	IVariantMedia,
	IVariantTag,
	ProductRelationType
} from '../models/catalog.model';

type ProductRow = Omit<IProduct, 'status'> & { status?: string };

/** Why an item is sold nowhere, whatever its channels say. */
function notSoldReason(product: ProductRow): ItemNotSold | null {
	if (product.enabled === false) return 'DISABLED';
	return product.status === 'DRAFT' || product.status === 'ARCHIVED' ? product.status : null;
}

function itemOf(product: ProductRow): ICatalogItem {
	const { featuredImage } = product;
	return {
		id: product.id as ID,
		// An item that has no name in the person's language is known by its code.
		name: product.name || product.code,
		code: product.code,
		imageUrl: featuredImage?.thumbUrl || featuredImage?.fullUrl || product.imageUrl || null,
		notSold: notSoldReason(product)
	};
}

/**
 * The catalog routes of the API. All but the channels, the items and the variants belong to the catalog plugin and
 * answer 404 while `FEATURE_CATALOG` is off for the tenant.
 *
 * The `replace…` routes write a whole set: what the request leaves out is removed.
 */
@Injectable({ providedIn: 'root' })
export class CatalogApiService {
	private readonly http = inject(HttpClient);

	/** The organization's items, all of them, in one language. */
	items(scope: ICatalogScope, language: string): Observable<ICatalogItem[]> {
		const data = JSON.stringify({ relations: ['featuredImage'], findInput: scope });
		return this.http
			.get<IPagination<ProductRow>>(`${API_PREFIX}/products/local/${encodeURIComponent(language)}`, {
				params: { data }
			})
			.pipe(map(({ items }) => items.map(itemOf)));
	}

	/** One item of the organization. The API answers any item of the tenant, so another organization's is not there. */
	item(scope: ICatalogScope, productId: ID, language: string): Observable<ICatalogItem> {
		const data = JSON.stringify({ relations: ['featuredImage'] });
		return this.http
			.get<ProductRow>(`${API_PREFIX}/products/local/${encodeURIComponent(language)}/${productId}`, {
				params: { data }
			})
			.pipe(
				map((product) => {
					const { organizationId } = product;
					if (organizationId && organizationId !== scope.organizationId) {
						throw new HttpErrorResponse({ status: 404 });
					}
					return itemOf(product);
				})
			);
	}

	variants(productId: ID): Observable<ICatalogVariant[]> {
		return this.http
			.get<IPagination<ICatalogVariant>>(`${API_PREFIX}/product-variants/product/${productId}`)
			.pipe(map(({ items }) => items));
	}

	/** Every channel of the organization, the default one first. */
	channels(scope: ICatalogScope): Observable<ICatalogChannel[]> {
		const page = (skip: number) =>
			this.http
				.get<IPagination<ICatalogChannel>>(`${API_PREFIX}/channels`, {
					params: { organizationId: scope.organizationId, take: CHANNEL_PAGE_SIZE, skip }
				})
				.pipe(map(({ items, total }) => ({ items, next: skip + items.length, total })));
		return page(0).pipe(
			expand(({ items, next, total }) => (items.length && next < total ? page(next) : EMPTY)),
			reduce((channels, { items }) => [...channels, ...items], [] as ICatalogChannel[])
		);
	}

	/** The collections of the shop. A buyer's saved list is a row of the same table and is left out. */
	collections(scope: ICatalogScope): Observable<ICatalogCollection[]> {
		return this.http
			.get<IPagination<ICatalogCollection>>(`${API_PREFIX}/collections`, { params: toParams({ where: scope }) })
			.pipe(map(({ items }) => items.filter((collection) => !collection.customerId)));
	}

	createCollection(scope: ICatalogScope, change: ICollectionChange): Observable<ICatalogCollection> {
		return this.http.post<ICatalogCollection>(`${API_PREFIX}/collections`, {
			...scope,
			...change,
			type: CollectionType.MANUAL
		});
	}

	updateCollection(id: ID, change: ICollectionChange): Observable<ICatalogCollection> {
		return this.http.put<ICatalogCollection>(`${API_PREFIX}/collections/${id}`, change);
	}

	deleteCollection(id: ID): Observable<unknown> {
		return this.http.delete(`${API_PREFIX}/collections/${id}`);
	}

	collectionProducts(collectionId: ID): Observable<ICollectionProduct[]> {
		return this.http.get<ICollectionProduct[]>(`${API_PREFIX}/collection-products/by-collection/${collectionId}`);
	}

	/** Writes the products of a collection, in the order given. */
	replaceCollectionProducts(collectionId: ID, productIds: ID[]): Observable<ICollectionProduct[]> {
		return this.http.put<ICollectionProduct[]>(`${API_PREFIX}/collection-products/by-collection/${collectionId}`, {
			productIds
		});
	}

	collectionVariants(collectionId: ID): Observable<ICollectionVariant[]> {
		return this.http.get<ICollectionVariant[]>(`${API_PREFIX}/collection-variants/by-collection/${collectionId}`);
	}

	/** Writes the variants of a collection, in the order given. */
	replaceCollectionVariants(collectionId: ID, variantIds: ID[]): Observable<ICollectionVariant[]> {
		return this.http.put<ICollectionVariant[]>(`${API_PREFIX}/collection-variants/by-collection/${collectionId}`, {
			variantIds
		});
	}

	collectionChannels(collectionId: ID): Observable<IChannelPublication[]> {
		return this.http.get<IChannelPublication[]>(`${API_PREFIX}/collection-channels/by-collection/${collectionId}`);
	}

	replaceCollectionChannels(collectionId: ID, items: IChannelPublication[]): Observable<IChannelPublication[]> {
		return this.http.put<IChannelPublication[]>(`${API_PREFIX}/collection-channels/by-collection/${collectionId}`, {
			items
		});
	}

	productChannels(productId: ID): Observable<IChannelPublication[]> {
		return this.http.get<IChannelPublication[]>(`${API_PREFIX}/product-channels/by-product/${productId}`);
	}

	publishProduct(productId: ID, channelIds: ID[]): Observable<IChannelPublication[]> {
		return this.http.post<IChannelPublication[]>(`${API_PREFIX}/product-channels/by-product/${productId}/publish`, {
			channelIds
		});
	}

	unpublishProduct(productId: ID, channelIds: ID[]): Observable<IChannelPublication[]> {
		return this.http.post<IChannelPublication[]>(
			`${API_PREFIX}/product-channels/by-product/${productId}/unpublish`,
			{ channelIds }
		);
	}

	variantChannels(variantId: ID): Observable<IChannelPublication[]> {
		return this.http.get<IChannelPublication[]>(`${API_PREFIX}/product-variant-channels/by-variant/${variantId}`);
	}

	/** A variant without any row is sold wherever its item is. */
	replaceVariantChannels(variantId: ID, items: IChannelPublication[]): Observable<IChannelPublication[]> {
		return this.http.put<IChannelPublication[]>(`${API_PREFIX}/product-variant-channels/by-variant/${variantId}`, {
			items
		});
	}

	/** The links from this item to others. The other way round there is none unless it was made too. */
	relations(productId: ID): Observable<IProductRelation[]> {
		return this.http.get<IProductRelation[]>(`${API_PREFIX}/product-relations/by-product/${productId}`);
	}

	createRelation(
		scope: ICatalogScope,
		relation: { productId: ID; relatedProductId: ID; type: ProductRelationType; position: number }
	): Observable<IProductRelation> {
		return this.http.post<IProductRelation>(`${API_PREFIX}/product-relations`, { ...scope, ...relation });
	}

	moveRelation(id: ID, position: number): Observable<unknown> {
		return this.http.put(`${API_PREFIX}/product-relations/${id}`, { position });
	}

	deleteRelation(id: ID): Observable<unknown> {
		return this.http.delete(`${API_PREFIX}/product-relations/${id}`);
	}

	variantMedia(variantId: ID): Observable<IVariantMedia[]> {
		return this.http.get<IVariantMedia[]>(`${API_PREFIX}/product-variant-media/by-variant/${variantId}`);
	}

	/**
	 * Writes the images of a variant in the order given. The API marks only the image named as the primary one, so
	 * one is always named: the first, unless another is.
	 */
	replaceVariantMedia(variantId: ID, imageAssetIds: ID[], primary?: ID): Observable<IVariantMedia[]> {
		const primaryImageAssetId = primary && imageAssetIds.includes(primary) ? primary : imageAssetIds[0];
		return this.http.put<IVariantMedia[]>(`${API_PREFIX}/product-variant-media/by-variant/${variantId}`, {
			imageAssetIds,
			...(primaryImageAssetId ? { primaryImageAssetId } : {})
		});
	}

	variantTags(variantId: ID): Observable<IVariantTag[]> {
		return this.http.get<IVariantTag[]>(`${API_PREFIX}/product-variant-tags/by-variant/${variantId}`);
	}

	replaceVariantTags(variantId: ID, tagIds: ID[]): Observable<IVariantTag[]> {
		return this.http.put<IVariantTag[]>(`${API_PREFIX}/product-variant-tags/by-variant/${variantId}`, { tagIds });
	}
}
