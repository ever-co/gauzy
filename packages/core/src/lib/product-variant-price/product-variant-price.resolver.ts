import { NotFoundException, UseGuards } from '@nestjs/common';
import { Args, ID, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { FeatureFlag } from '@gauzy/common';
import { DecimalString, IPagination, ID as Id, PermissionsEnum } from '@gauzy/contracts';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
	ConnectionFilter,
	ConnectionPageRequest,
	ConnectionSortKey,
	GraphqlConnection,
	buildConnection
} from '../api/graphql-connection';
import { FeatureFlagGuard, TenantPermissionGuard, PermissionGuard } from '../shared/guards';
import { FEATURE_GRAPHQL } from '../feature/graphql-feature.code';
import { ProductVariantPrice } from './product-variant-price.entity';
import { ProductVariantPriceService } from './product-variant-price.service';
import { Permissions } from '../shared/decorators';
import { deleteRemovedRows } from '../graphql/delete-answer';

/** The members `CreateProductVariantPriceInput` declares in the schema. */
export interface ICreateProductVariantPriceInput {
	unitCost?: DecimalString;
	unitCostCurrency?: string;
	retailPrice?: DecimalString;
	retailPriceCurrency?: string;
	productVariantId?: Id;
	organizationId?: Id;
}

/** The members `UpdateProductVariantPriceInput` declares in the schema. */
export interface IUpdateProductVariantPriceInput extends ICreateProductVariantPriceInput {
	id: Id;
}

/**
 * The fields a price list may be filtered and sorted by, and the order it is returned in when the
 * caller states none.
 *
 * This declaration is the resolver's half of the SDL: `ProductVariantPriceFilter` and
 * `ProductVariantPriceSortField` are its two renderings, and keeping the three in one file is what
 * makes a field that is filterable in the schema but unknown to the evaluator — or the reverse —
 * impossible to introduce quietly.
 *
 * `unitCost` and `retailPrice` are `DECIMAL` rather than `NUMBER`: they are money, and money compared
 * as a floating-point number is money that selects the wrong rows. That the delivered columns are
 * integers changes what a caller writes for an equality and nothing about the family the amount
 * belongs to — see the filter's own note in the SDL.
 */
const PRODUCT_VARIANT_PRICE_FILTERABLE = {
	id: 'ID',
	unitCost: 'DECIMAL',
	unitCostCurrency: 'STRING',
	retailPrice: 'DECIMAL',
	retailPriceCurrency: 'STRING',
	productVariantId: 'ID',
	createdAt: 'DATE',
	updatedAt: 'DATE'
} as const;

/** The fields the sort enum offers. */
const PRODUCT_VARIANT_PRICE_SORTABLE = ['createdAt', 'updatedAt', 'unitCost', 'retailPrice'] as const;

/**
 * The order the connection answers in when the caller states none.
 *
 * The delivered list method declares no order of its own and the store answers in its own, so this is
 * not a reproduction of the route's order — there is none to reproduce — but the order that makes a
 * cursor walk total: newest first, with the identifier as the last key so that two rows written in the
 * same millisecond still have one order between them.
 */
const PRODUCT_VARIANT_PRICE_DEFAULT_SORT: readonly ConnectionSortKey[] = [
	{ field: 'createdAt', direction: 'DESC' },
	{ field: 'id', direction: 'DESC' }
];

/**
 * What a variant costs and what it is sold for, over GraphQL.
 *
 * REST and GraphQL are two views of the same operations, so this resolver owns no business logic of
 * its own: every field below calls the same `ProductVariantPriceService` the
 * `/api/product-variant-price` routes call.
 *
 * **The guards are the controller's guards, and so is the permission of a read.** The controller states
 * `ORG_INVENTORY_VIEW` or `ORG_INVENTORY_PRODUCT_EDIT` over its read routes, as the product routes ask for
 * the view grant: two surfaces of one concept with two scopes is exactly what this delivery exists to
 * prevent.
 *
 * **Every write asks for the edit grant.** The controller states `ORG_INVENTORY_PRODUCT_EDIT` behind
 * `PermissionGuard` on each of its write routes — overriding the inherited ones only to attach it, because the CRUD base
 * declares no permission and `PermissionGuard` answers `true` to empty metadata, so any member of the
 * tenant could write the inventory (GHSA-v79w-54p2-wmh5) — so every mutation below states the same,
 * neither wider nor narrower than REST.
 *
 * **The gate is the catalogue's**: `FEATURE_GRAPHQL` is the code the commerce catalogue declares for
 * the GraphQL endpoint and its resolvers, applied once here so every field below is behind the one
 * capability. `FeatureFlagGuard` reads that code from `FEATURE_METADATA`, over the handler and then the
 * class, which is why the gate is stated on the class rather than restated on each field — and why it is
 * appended to the guard chain the routes below already carry rather than replacing any part of it.
 */
@Resolver('ProductVariantPrice')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@Permissions(PermissionsEnum.ORG_INVENTORY_VIEW, PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
@FeatureFlag(FEATURE_GRAPHQL)
export class ProductVariantPriceResolver {
	constructor(private readonly productVariantPriceService: ProductVariantPriceService) {}

	/**
	 * The prices of the caller's tenant.
	 */
	@Query('productVariantPrices')
	async productVariantPrices(
		@Args('filter') filter?: ConnectionFilter,
		@Args('sort') sort?: ConnectionSortKey[],
		@Args('page') page?: ConnectionPageRequest,
		@Args('first', { type: () => Int, nullable: true }) first?: number,
		@Args('after', { type: () => String, nullable: true }) after?: string,
		@Args('last', { type: () => Int, nullable: true }) last?: number,
		@Args('before', { type: () => String, nullable: true }) before?: string,
		@Args('limit', { type: () => Int, nullable: true }) limit?: number,
		@Args('offset', { type: () => Int, nullable: true }) offset?: number,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<ProductVariantPrice>> {
		const { items }: IPagination<ProductVariantPrice> = await this.productVariantPriceService.findAll({ ...(withDeleted ? { withDeleted: true } : {}) });

		return buildConnection<ProductVariantPrice>({
			rows: items ?? [],
			filterable: PRODUCT_VARIANT_PRICE_FILTERABLE,
			sortable: PRODUCT_VARIANT_PRICE_SORTABLE,
			defaultSort: PRODUCT_VARIANT_PRICE_DEFAULT_SORT,
			request: { filter, sort, page, first, after, last, before, limit, offset }
		});
	}

	/**
	 * One price of the caller's tenant.
	 *
	 * A price that is not there answers `null` rather than a refusal: GraphQL has one answer for "no
	 * such row" on a field that may have none, and the REST route's `404` is that same fact stated in
	 * the other protocol's vocabulary.
	 */
	@Query('productVariantPrice')
	async productVariantPrice(@Args('id', { type: () => ID }) id: Id): Promise<ProductVariantPrice | null> {
		try {
			return await this.productVariantPriceService.findOneByIdString(id);
		} catch (error) {
			if (error instanceof NotFoundException) {
				return null;
			}

			throw error;
		}
	}

	/**
	 * How many prices the caller's tenant has.
	 *
	 * The same call the count route makes, with the same absence of narrowing. That route binds its
	 * query string to the store's own `where` and hands it to `countBy`; the connection protocol has
	 * no argument of that shape, so the field passes none and counts the caller's own rows — the
	 * tenant is applied to the criterion by the service, from the credential rather than from the
	 * caller, which is what the route's bare call counts too.
	 */
	@Query('productVariantPriceCount')
	async productVariantPriceCount(): Promise<number> {
		return await this.productVariantPriceService.countBy();
	}

	/**
	 * Prices a variant.
	 *
	 * The payload is the input as stated and the tenant is the credential's: the service stamps it, so
	 * a caller states the amount and the currency it is expressed in and never the scope it is written
	 * into.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('createProductVariantPrice')
	async createProductVariantPrice(
		@Args('input') input: ICreateProductVariantPriceInput
	): Promise<ProductVariantPrice> {
		return await this.productVariantPriceService.create(input as unknown as ProductVariantPrice);
	}

	/**
	 * Changes a price.
	 *
	 * The delivered service reads the row before it writes it, so a caller naming a price that is not
	 * there is answered with the miss the REST route answers with rather than with a write that creates
	 * one. The identifier is the criterion and is not repeated in the payload, which is the shape the
	 * route itself has: `:id` names the row and the body carries only what changes.
	 *
	 * The answer is the row the write produced, read back through the same service. The delivered route
	 * answers the store's own update result — a statement about the write, `{ affected }` — which is not
	 * a row and not what a GraphQL field named `updateProductVariantPrice` may return.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('updateProductVariantPrice')
	async updateProductVariantPrice(
		@Args('input') input: IUpdateProductVariantPriceInput
	): Promise<ProductVariantPrice> {
		const { id, ...values } = input;

		await this.productVariantPriceService.update(
			id,
			values as unknown as QueryDeepPartialEntity<ProductVariantPrice>
		);

		return await this.productVariantPriceService.findOneByIdString(id);
	}

	/**
	 * Removes a price outright.
	 *
	 * The delivered service refuses a row that is not there with the same `404` the REST route answers
	 * with, so a caller that names one is told it is missing rather than that the removal succeeded.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('deleteProductVariantPrice')
	async deleteProductVariantPrice(@Args('id', { type: () => ID }) id: Id): Promise<boolean> {
		return deleteRemovedRows(await this.productVariantPriceService.delete(id));
	}

	/**
	 * Retires a row without removing it, through the service method `DELETE /api/product-variant-price/:id/soft`
	 * calls, under the permission that route states: `ORG_INVENTORY_PRODUCT_EDIT` (the inventory edit grant the
	 * product routes state).
	 *
	 * The controller overrides the inherited route only to attach it — the CRUD base states none, and
	 * `PermissionGuard` answers `true` to empty metadata — so the field states the same, neither wider nor
	 * narrower than REST.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('softDeleteProductVariantPrice')
	async softDeleteProductVariantPrice(@Args('id', { type: () => ID }) id: Id): Promise<ProductVariantPrice> {
		return await this.productVariantPriceService.softRemove(id);
	}

	/**
	 * Restores a retired row through the service method `PUT /api/product-variant-price/:id/recover` calls, under
	 * the permission that route states: `ORG_INVENTORY_PRODUCT_EDIT` (the inventory edit grant the product routes
	 * state).
	 *
	 * The controller overrides the inherited route only to attach it — the CRUD base states none, and
	 * `PermissionGuard` answers `true` to empty metadata — so the field states the same, neither wider nor
	 * narrower than REST.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('recoverProductVariantPrice')
	async recoverProductVariantPrice(@Args('id', { type: () => ID }) id: Id): Promise<ProductVariantPrice> {
		return await this.productVariantPriceService.softRecover(id);
	}
}
