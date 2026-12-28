import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { ID } from '@gauzy/contracts';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	GraphqlConnection,
	IConnectionPageSelection,
	Idempotent,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	connectionFromOffsetPage,
	resolveConnectionWindow
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../../catalog.permissions';
import { Brand } from '../../brand/brand.entity';
import { BrandService } from '../../brand/brand.service';
import { CreateBrandDTO, UpdateBrandDTO } from '../../brand/dto';

/**
 * The brands of an organization over GraphQL.
 *
 * Each field calls what its REST route calls, under the same permission and the same features. GraphQL checks the
 * types of an input and not the rules of its members, so a write runs the DTO rules of the route on it.
 */
@Resolver('Brand')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
export class BrandResolver {
	constructor(private readonly brandService: BrandService) {}

	/** Lists the brands, in the default language or in the asked one. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('brands')
	async brands(
		@Args('filter') filter: { id?: ID; code?: string } = {},
		@Args('language', { type: () => String, nullable: true }) language?: string,
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<Brand>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.brandService.findAll({
			where: { ...filter },
			relations: { logo: true },
			// Closed by the row's identity, so that two pages never arrange equal rows differently.
			order: { code: 'ASC', id: 'ASC' },
			skip,
			take,
			language,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<Brand>(listing, skip);
	}

	/** Reads one brand, in the default language or in the asked one. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('brand')
	async brand(
		@Args('id') id: ID,
		@Args('language', { type: () => String, nullable: true }) language?: string
	): Promise<Brand> {
		return this.brandService.findOneInLanguage(id, language, { relations: { logo: true } });
	}

	/** Creates a brand. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'brand.create', required: false, resourceType: 'brand' })
	@Mutation('createBrand')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createBrand(@Args('input') input: CreateBrandDTO): Promise<Brand> {
		return this.brandService.create(input);
	}

	/** Changes the members the input states. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('updateBrand')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateBrand(@Args('id') id: ID, @Args('input') input: UpdateBrandDTO): Promise<Brand> {
		return this.brandService.update(id, input);
	}

	/**
	 * Deletes a brand and leaves its items without one.
	 *
	 * @returns True when it was removed, false when the identifier names none.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('deleteBrand')
	async deleteBrand(@Args('id') id: ID): Promise<boolean> {
		const result = await this.brandService.delete(id);

		return Number(result?.affected ?? 0) > 0;
	}

	/** Retires a brand, which can be restored. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('softDeleteBrand')
	async softDeleteBrand(@Args('id') id: ID): Promise<Brand> {
		return this.brandService.softRemove(id);
	}

	/** Restores a retired brand. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('recoverBrand')
	async recoverBrand(@Args('id') id: ID): Promise<Brand> {
		return this.brandService.softRecover(id);
	}
}
