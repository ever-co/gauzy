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
import { CreateManufacturerDTO, UpdateManufacturerDTO } from '../../manufacturer/dto';
import { Manufacturer } from '../../manufacturer/manufacturer.entity';
import { ManufacturerService } from '../../manufacturer/manufacturer.service';

/**
 * The manufacturers of an organization over GraphQL.
 *
 * Each field calls what its REST route calls, under the same permission and the same features. GraphQL checks the
 * types of an input and not the rules of its members, so a write runs the DTO rules of the route on it.
 */
@Resolver('Manufacturer')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
export class ManufacturerResolver {
	constructor(private readonly manufacturerService: ManufacturerService) {}

	/** Lists the manufacturers. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('manufacturers')
	async manufacturers(
		@Args('filter') filter: { id?: ID; shortName?: string; countryCode?: string } = {},
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<Manufacturer>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.manufacturerService.findAll({
			where: { ...filter },
			relations: { logo: true },
			// Closed by the row's identity, so that two pages never arrange equal rows differently.
			order: { shortName: 'ASC', id: 'ASC' },
			skip,
			take,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<Manufacturer>(listing, skip);
	}

	/** Reads one manufacturer. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('manufacturer')
	async manufacturer(@Args('id') id: ID): Promise<Manufacturer> {
		return this.manufacturerService.findOneInLanguage(id, undefined, { relations: { logo: true } });
	}

	/** Creates a manufacturer. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'manufacturer.create', required: false, resourceType: 'manufacturer' })
	@Mutation('createManufacturer')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createManufacturer(@Args('input') input: CreateManufacturerDTO): Promise<Manufacturer> {
		return this.manufacturerService.create(input);
	}

	/** Changes the members the input states. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('updateManufacturer')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateManufacturer(@Args('id') id: ID, @Args('input') input: UpdateManufacturerDTO): Promise<Manufacturer> {
		return this.manufacturerService.update(id, input);
	}

	/**
	 * Deletes a manufacturer no part number names.
	 *
	 * @returns True when it was removed, false when the identifier names none.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('deleteManufacturer')
	async deleteManufacturer(@Args('id') id: ID): Promise<boolean> {
		const result = await this.manufacturerService.delete(id);

		return Number(result?.affected ?? 0) > 0;
	}

	/** Retires a manufacturer, which can be restored. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('softDeleteManufacturer')
	async softDeleteManufacturer(@Args('id') id: ID): Promise<Manufacturer> {
		return this.manufacturerService.softRemove(id);
	}

	/** Restores a retired manufacturer. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('recoverManufacturer')
	async recoverManufacturer(@Args('id') id: ID): Promise<Manufacturer> {
		return this.manufacturerService.softRecover(id);
	}
}
