import { NotFoundException, UseGuards } from '@nestjs/common';
import { Args, ID, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { FeatureFlag } from '@gauzy/common';
import { IPagination, ID as Id, PermissionsEnum } from '@gauzy/contracts';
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
import { ProductOption } from './product-option.entity';
import { ProductOptionService } from './product-option.service';
import { Permissions } from '../shared/decorators';
import { deleteRemovedRows } from '../graphql/delete-answer';

/** The members `CreateProductOptionInput` declares in the schema. */
export interface ICreateProductOptionInput {
	name: string;
	code?: string;
	groupId?: Id;
	organizationId?: Id;
}

/** The members `UpdateProductOptionInput` declares in the schema. */
export interface IUpdateProductOptionInput {
	id: Id;
	name?: string;
	code?: string;
	groupId?: Id;
	organizationId?: Id;
}

/**
 * The fields an option list may be filtered and sorted by, and the order it is returned in when the
 * caller states none.
 *
 * This declaration is the resolver's half of the SDL: `ProductOptionFilter` and
 * `ProductOptionSortField` are its two renderings, and keeping the three in one file is what makes a
 * field that is filterable in the schema but unknown to the evaluator — or the reverse — impossible to
 * introduce quietly.
 *
 * `translations` is in neither. It is a collection of rows rather than a column, and the query
 * protocol compares columns; a filter declared on it would be one the evaluator could not evaluate.
 */
const PRODUCT_OPTION_FILTERABLE = {
	id: 'ID',
	name: 'STRING',
	code: 'STRING',
	groupId: 'ID',
	createdAt: 'DATE',
	updatedAt: 'DATE'
} as const;

/** The fields the sort enum offers. */
const PRODUCT_OPTION_SORTABLE = ['createdAt', 'updatedAt', 'name', 'code'] as const;

/**
 * The order the connection answers in when the caller states none.
 *
 * The delivered list method declares no order of its own and the store answers in its own, so this is
 * not a reproduction of the route's order — there is none to reproduce — but the order that makes a
 * cursor walk total: newest first, with the identifier as the last key so that two rows written in the
 * same millisecond still have one order between them.
 */
const PRODUCT_OPTION_DEFAULT_SORT: readonly ConnectionSortKey[] = [
	{ field: 'createdAt', direction: 'DESC' },
	{ field: 'id', direction: 'DESC' }
];

/**
 * The values a product is offered in, over GraphQL.
 *
 * REST and GraphQL are two views of the same operations, so this resolver owns no business logic of
 * its own: every field below calls the same `ProductOptionService` the `/api/product-options` routes
 * call.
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
 * **The group is not served here.** No delivered route reads a group as a resource, so there is no
 * root field for one; the group is reachable as the type `groupId` names, which is stated in the SDL
 * rather than invented as a capability here.
 *
 * **The gate is the catalogue's**: `FEATURE_GRAPHQL` is the code the commerce catalogue declares for
 * the GraphQL endpoint and its resolvers, applied once here so every field below is behind the one
 * capability. `FeatureFlagGuard` reads that code from `FEATURE_METADATA`, over the handler and then the
 * class, which is why the gate is stated on the class rather than restated on each field — and why it is
 * appended to the guard chain the routes below already carry rather than replacing any part of it.
 */
@Resolver('ProductOption')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@Permissions(PermissionsEnum.ORG_INVENTORY_VIEW, PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
@FeatureFlag(FEATURE_GRAPHQL)
export class ProductOptionResolver {
	constructor(private readonly productOptionService: ProductOptionService) {}

	/**
	 * The options of the caller's tenant.
	 */
	@Query('productOptions')
	async productOptions(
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
	): Promise<GraphqlConnection<ProductOption>> {
		const { items }: IPagination<ProductOption> = await this.productOptionService.findAll({ ...(withDeleted ? { withDeleted: true } : {}) });

		return buildConnection<ProductOption>({
			rows: items ?? [],
			filterable: PRODUCT_OPTION_FILTERABLE,
			sortable: PRODUCT_OPTION_SORTABLE,
			defaultSort: PRODUCT_OPTION_DEFAULT_SORT,
			request: { filter, sort, page, first, after, last, before, limit, offset }
		});
	}

	/**
	 * One option of the caller's tenant.
	 *
	 * An option that is not there answers `null` rather than a refusal: GraphQL has one answer for "no
	 * such row" on a field that may have none, and the REST route's `404` is that same fact stated in
	 * the other protocol's vocabulary.
	 */
	@Query('productOption')
	async productOption(@Args('id', { type: () => ID }) id: Id): Promise<ProductOption | null> {
		try {
			return await this.productOptionService.findOneByIdString(id);
		} catch (error) {
			if (error instanceof NotFoundException) {
				return null;
			}

			throw error;
		}
	}

	/**
	 * How many options the caller's tenant has.
	 *
	 * The same call the count route makes, with the same absence of narrowing. That route binds its
	 * query string to the store's own `where` and hands it to `countBy`; the connection protocol has
	 * no argument of that shape, so the field passes none and counts the caller's own rows — the
	 * tenant is applied to the criterion by the service, from the credential rather than from the
	 * caller, which is what the route's bare call counts too.
	 */
	@Query('productOptionCount')
	async productOptionCount(): Promise<number> {
		return await this.productOptionService.countBy();
	}

	/**
	 * Files an option.
	 *
	 * The payload is the input as stated, and the tenant is the credential's: the service stamps it, so
	 * a caller states which group the option answers for and never which scope it is written into.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('createProductOption')
	async createProductOption(@Args('input') input: ICreateProductOptionInput): Promise<ProductOption> {
		return await this.productOptionService.create(input as unknown as ProductOption);
	}

	/**
	 * Changes the descriptive facts of an option.
	 *
	 * The delivered service reads the row before it writes it, so a caller naming an option that is not
	 * there is answered with the miss the REST route answers with rather than with a write that creates
	 * one. The identifier is the criterion and is not repeated in the payload, which is the shape the
	 * route itself has: `:id` names the row and the body carries only what changes.
	 *
	 * The answer is the row the write produced, read back through the same service. The delivered route
	 * answers the store's own update result — a statement about the write, `{ affected }` — which is not
	 * a row and not what a GraphQL field named `updateProductOption` may return.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('updateProductOption')
	async updateProductOption(@Args('input') input: IUpdateProductOptionInput): Promise<ProductOption> {
		const { id, ...values } = input;

		await this.productOptionService.update(id, values as unknown as QueryDeepPartialEntity<ProductOption>);

		return await this.productOptionService.findOneByIdString(id);
	}

	/**
	 * Removes an option outright.
	 *
	 * The delivered service refuses a row that is not there with the same `404` the REST route answers
	 * with, so a caller that names one is told it is missing rather than that the removal succeeded.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('deleteProductOption')
	async deleteProductOption(@Args('id', { type: () => ID }) id: Id): Promise<boolean> {
		return deleteRemovedRows(await this.productOptionService.delete(id));
	}

	/**
	 * Retires a row without removing it, through the service method `DELETE /api/product-options/:id/soft` calls,
	 * under the permission that route states: `ORG_INVENTORY_PRODUCT_EDIT` (the inventory edit grant the product
	 * routes state).
	 *
	 * The controller overrides the inherited route only to attach it — the CRUD base states none, and
	 * `PermissionGuard` answers `true` to empty metadata — so the field states the same, neither wider nor
	 * narrower than REST.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('softDeleteProductOption')
	async softDeleteProductOption(@Args('id', { type: () => ID }) id: Id): Promise<ProductOption> {
		return await this.productOptionService.softRemove(id);
	}

	/**
	 * Restores a retired row through the service method `PUT /api/product-options/:id/recover` calls, under the
	 * permission that route states: `ORG_INVENTORY_PRODUCT_EDIT` (the inventory edit grant the product routes
	 * state).
	 *
	 * The controller overrides the inherited route only to attach it — the CRUD base states none, and
	 * `PermissionGuard` answers `true` to empty metadata — so the field states the same, neither wider nor
	 * narrower than REST.
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT)
	@Mutation('recoverProductOption')
	async recoverProductOption(@Args('id', { type: () => ID }) id: Id): Promise<ProductOption> {
		return await this.productOptionService.softRecover(id);
	}
}
