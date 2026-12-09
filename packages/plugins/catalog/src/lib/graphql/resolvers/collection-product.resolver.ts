import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { connectionFromOffsetPage, FEATURE_GRAPHQL, IConnectionPageSelection, resolveConnectionWindow, FeatureFlagGuard, GraphqlConnection, PermissionGuard, Permissions, TenantPermissionGuard } from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../../catalog.permissions';
import { CollectionProduct } from '../../collection-product/collection-product.entity';
import { CollectionProductService } from '../../collection-product/collection-product.service';

/**
 * Product membership of a collection over GraphQL.
 *
 * Membership is a set rather than a row, so the mutations add and remove whole sets and return the
 * membership that results; that is the same operation the REST controller offers, and it resolves the
 * same permission.
 *
 * **The gate is the catalogue's.** `FeatureFlagGuard` is appended to the guard chain this resolver
 * already carried, and the code it reads is `FEATURE_GRAPHQL` — the commerce catalogue's entry for "the
 * GraphQL endpoint and its resolvers, under the same guards and permissions as REST". The code is
 * imported rather than restated because the value has to agree with the catalogue's `code` and nothing
 * checks one string against another: a literal that drifted names a code no catalogue row carries, which
 * the guard resolves as disabled, so every field here would answer `Cannot query field <name>` for every
 * caller with nothing red anywhere. One statement on the class puts every field behind it, and a tenant
 * that switched the capability off is answered the refusal a disabled capability's routes answer with a
 * 404.
 */
@Resolver('CollectionProduct')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
export class CollectionProductResolver {
	constructor(private readonly collectionProductService: CollectionProductService) {}

	/**
	 * Lists the manual product membership of the collections that match the filter.
	 *
	 * @param filter The collection and the product the membership is narrowed to.
	 * @param limit The page size, when it is stated the offset way.
	 * @param offset The row to start at, when it is stated the offset way.
	 * @param page The page, when it is stated the cursor way.
	 * @param withDeleted Whether the retired membership rows are included.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.COLLECTIONS_VIEW))
	@Query('collectionProducts')
	async collectionProducts(
		@Args('filter') filter: { collectionId?: ID; productId?: ID } = {},
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<CollectionProduct>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.collectionProductService.findAll({
			where: { ...filter },
			// Closed by the row's identity: two members added at one position in one instant are otherwise a
			// tie the store may break differently on each page, and the walk repeats one and skips the other.
			order: { position: 'ASC', addedAt: 'ASC', id: 'ASC' },
			skip,
			take,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<CollectionProduct>(listing, skip);
	}

	/**
	 * Replaces the manual product set of one collection, in the order the caller states.
	 *
	 * The route it mirrors is `PUT /collection-products/by-collection/:collectionId`, which writes the whole
	 * set — additions, removals and the new positions — inside one transaction. The add and the removal below
	 * reach the same service call but can only append or drop: neither can move a product, so a shelf could be
	 * reordered over REST and not over GraphQL (review sweep R2-G1). The variant membership has had this door
	 * since `replaceCollectionVariants`; this is its product twin.
	 *
	 * The permission is the route's own — `COLLECTIONS_EDIT` — and the call is the one the route makes: the
	 * same method, the same two arguments. The route declares no `@Idempotent` scope and no `@Versioned`
	 * expectation, so neither does the field.
	 *
	 * @param collectionId The collection whose membership is being written.
	 * @param productIds The complete set of product ids the collection should contain, in order.
	 * @returns The membership rows after the write.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.COLLECTIONS_EDIT))
	@Mutation('replaceCollectionProducts')
	async replaceCollectionProducts(
		@Args('collectionId') collectionId: ID,
		@Args('productIds') productIds: ID[]
	): Promise<CollectionProduct[]> {
		return this.collectionProductService.replaceProducts(collectionId, productIds ?? []);
	}

	/**
	 * Curates products into a collection, appending them to the manual set.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.COLLECTIONS_EDIT))
	@Mutation('addCollectionProducts')
	async addCollectionProducts(
		@Args('collectionId') collectionId: ID,
		@Args('productIds') productIds: ID[]
	): Promise<CollectionProduct[]> {
		const existing = await this.collectionProductService.findByCollection(collectionId);
		const additions = productIds.filter((id) => !existing.some((row) => row.productId === id));

		return this.collectionProductService.replaceProducts(collectionId, [
			...existing.map((row) => row.productId),
			...additions
		]);
	}

	/**
	 * Removes products from a collection's manual set.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.COLLECTIONS_EDIT))
	@Mutation('removeCollectionProducts')
	async removeCollectionProducts(
		@Args('collectionId') collectionId: ID,
		@Args('productIds') productIds: ID[]
	): Promise<CollectionProduct[]> {
		const existing = await this.collectionProductService.findByCollection(collectionId);

		return this.collectionProductService.replaceProducts(
			collectionId,
			existing.map((row) => row.productId).filter((id) => !productIds.includes(id))
		);
	}

	/**
	 * Retires one membership row recoverably, keeping the product in the collection's manual set.
	 *
	 * The route it mirrors is `DELETE /collection-products/:id/soft`, inherited from `CrudController`
	 * and overridden by the controller only to state the permission the base left unstated. Removing a
	 * product through the set mutation above is a curation decision that rewrites the whole set; this is
	 * the row's own lifecycle, and it is what a caller holding one membership identifier reaches — the
	 * merchandising position it was curated at is preserved rather than recomputed.
	 *
	 * The permission is the controller's own for the route — `COLLECTIONS_EDIT` — because retiring a
	 * membership changes what the collection contains.
	 *
	 * @param id The membership to retire.
	 * @returns The membership, as the soft delete left it.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.COLLECTIONS_EDIT))
	@Mutation('softDeleteCollectionProduct')
	async softDeleteCollectionProduct(@Args('id') id: ID): Promise<CollectionProduct> {
		return this.collectionProductService.softRemove(id);
	}

	/**
	 * Restores a membership row that was retired recoverably.
	 *
	 * The route it mirrors is `PUT /collection-products/:id/recover`, inherited from `CrudController`
	 * and overridden by the controller only to state the permission the base left unstated. The product
	 * is curated into the collection again at the position it held, which is why the route states the
	 * editing grant rather than the reading one.
	 *
	 * @param id The membership to restore.
	 * @returns The restored membership.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.COLLECTIONS_EDIT))
	@Mutation('recoverCollectionProduct')
	async recoverCollectionProduct(@Args('id') id: ID): Promise<CollectionProduct> {
		return this.collectionProductService.softRecover(id);
	}
}
