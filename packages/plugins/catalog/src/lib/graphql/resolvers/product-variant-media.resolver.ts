import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { connectionFromOffsetPage, FEATURE_GRAPHQL, IConnectionPageSelection, resolveConnectionWindow, FeatureFlagGuard, GraphqlConnection, PermissionGuard, Permissions, TenantPermissionGuard } from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../../catalog.permissions';
import { ProductVariantMedia } from '../../product-variant-media/product-variant-media.entity';
import { ProductVariantMediaService } from '../../product-variant-media/product-variant-media.service';

/**
 * Orders gallery items by the position each states, else by its place in the list; ties keep the list order.
 *
 * @param items The items as the input lists them.
 * @returns The items in gallery order.
 */
export function galleryOrder<T extends { position?: number | null }>(items: readonly T[]): T[] {
	return items
		.map((item, index) => ({ item, index, at: typeof item?.position === 'number' ? item.position : index }))
		.sort((left, right) => left.at - right.at || left.index - right.index)
		.map(({ item }) => item);
}

/**
 * Per-variant galleries over GraphQL.
 *
 * The gallery is a set, so attaching, reordering and detaching all take the whole set and return it:
 * the rules that at most one image is primary and that the primary is a member of the gallery are then
 * checked once, in one place, rather than by every caller.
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
@Resolver('ProductVariantMedia')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
export class ProductVariantMediaResolver {
	constructor(private readonly productVariantMediaService: ProductVariantMediaService) {}

	/**
	 * Lists the gallery rows matching the filter.
	 *
	 * @param filter The variant and the image the gallery is narrowed to.
	 * @param limit The page size, when it is stated the offset way.
	 * @param offset The row to start at, when it is stated the offset way.
	 * @param page The page, when it is stated the cursor way.
	 * @param withDeleted Whether the retired gallery rows are included.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('productVariantMedia')
	async productVariantMedia(
		@Args('filter') filter: { variantId?: ID; imageAssetId?: ID } = {},
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<ProductVariantMedia>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.productVariantMediaService.findAll({
			where: { ...filter },
			// Closed by the row's identity, so two images at one position page in one arrangement.
			order: { position: 'ASC', id: 'ASC' },
			skip,
			take,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<ProductVariantMedia>(listing, skip);
	}

	/**
	 * Reads one gallery row by id.
	 *
	 * The route it mirrors is `GET /product-variant-media/:id`, inherited from `CrudController`, so the read is
	 * the base's `findOneByIdString(id)` and the permission is the controller's class-level `PRODUCTS_VIEW`.
	 * The field cannot be called `productVariantMedia`: that name is the list, and GraphQL allows one field per
	 * name on a type (a second declaration fails composition and boot, which no unit suite sees), so it takes
	 * the domain-qualified name the API specification allows for exactly this case.
	 *
	 * @param id The gallery row to read.
	 * @returns The row, or null when no such row is visible to the caller.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('productVariantMediaItem')
	async productVariantMediaItem(@Args('id') id: ID): Promise<ProductVariantMedia> {
		return this.productVariantMediaService.findOneByIdString(id);
	}

	/**
	 * Replaces the gallery of a variant, including which image is its thumbnail.
	 *
	 * The gallery order is each item's `position` when it states one, else its place in the list — the input
	 * declared `position` and the field ignored it, ordering by the list alone (review sweep R2-G4). Items that
	 * tie keep their list order.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('attachProductVariantMedia')
	async attachProductVariantMedia(
		@Args('variantId') variantId: ID,
		@Args('input') input: Array<{ imageAssetId: ID; position?: number; isPrimary?: boolean }>
	): Promise<ProductVariantMedia[]> {
		const ordered = galleryOrder(input ?? []);
		const primary = ordered.find((item) => item.isPrimary);

		return this.productVariantMediaService.replaceMedia(
			variantId,
			ordered.map((item) => item.imageAssetId),
			primary?.imageAssetId
		);
	}

	/**
	 * Reorders a variant's gallery without changing its membership.
	 *
	 * It used to write through the gallery's set write, which also adds and removes: a list that named an image
	 * the gallery does not hold attached it, and one that left an image out deleted it, so the field did more
	 * than its name and its description say (review sweep R2-G4). It now reaches the service's own reorder,
	 * which refuses a list that is not exactly the gallery's images and never inserts or deletes; attaching and
	 * detaching are `attachProductVariantMedia` and `detachProductVariantMedia`.
	 *
	 * @throws BadRequestException When the list adds to, drops from or repeats an image of the gallery.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('reorderProductVariantMedia')
	async reorderProductVariantMedia(
		@Args('variantId') variantId: ID,
		@Args('imageAssetIds') imageAssetIds: ID[]
	): Promise<ProductVariantMedia[]> {
		return this.productVariantMediaService.reorderMedia(variantId, imageAssetIds ?? []);
	}

	/**
	 * Detaches one image from a variant's gallery.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('detachProductVariantMedia')
	async detachProductVariantMedia(
		@Args('variantId') variantId: ID,
		@Args('imageAssetId') imageAssetId: ID
	): Promise<ProductVariantMedia[]> {
		await this.productVariantMediaService.detach(variantId, imageAssetId);

		return this.productVariantMediaService.findByVariant(variantId);
	}

	/**
	 * Retires one gallery row recoverably, keeping the image in the variant's gallery.
	 *
	 * The route it mirrors is `DELETE /product-variant-media/:id/soft`, inherited from `CrudController`
	 * and overridden by the controller only to state the permission the base left unstated.
	 * `detachProductVariantMedia` above rewrites the gallery and re-checks which image is primary; this is
	 * the row's own lifecycle, and it is what a caller holding one gallery identifier reaches — the
	 * position and the primary flag it carried are preserved rather than recomputed.
	 *
	 * The permission is the controller's own for the route — `PRODUCTS_DELETE` — because retiring a
	 * gallery row changes what a variant shows.
	 *
	 * @param id The gallery row to retire.
	 * @returns The gallery row, as the soft delete left it.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('softDeleteProductVariantMedia')
	async softDeleteProductVariantMedia(@Args('id') id: ID): Promise<ProductVariantMedia> {
		return this.productVariantMediaService.softRemove(id);
	}

	/**
	 * Restores a gallery row that was retired recoverably.
	 *
	 * The route it mirrors is `PUT /product-variant-media/:id/recover`, inherited from `CrudController`
	 * and overridden by the controller only to state the permission the base left unstated. The image is
	 * in the gallery again at the position it held, which is why the route states the deleting grant
	 * rather than the reading one.
	 *
	 * @param id The gallery row to restore.
	 * @returns The restored gallery row.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('recoverProductVariantMedia')
	async recoverProductVariantMedia(@Args('id') id: ID): Promise<ProductVariantMedia> {
		return this.productVariantMediaService.softRecover(id);
	}
}
