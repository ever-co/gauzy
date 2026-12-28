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
import { CreateItemAttributeValueDTO, UpdateItemAttributeValueDTO } from '../../item-attribute-value/dto';
import { ItemAttributeValue } from '../../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeValueService } from '../../item-attribute-value/item-attribute-value.service';

/**
 * The values of a list attribute over GraphQL.
 *
 * Every field names the attribute, as every route has it in its path: a value of another attribute is answered as one
 * that does not exist. A write runs the DTO rules of the route on its input.
 */
@Resolver('ItemAttributeValue')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
export class ItemAttributeValueResolver {
	constructor(private readonly itemAttributeValueService: ItemAttributeValueService) {}

	/** Lists the values of an attribute in their order, in the default language or in the asked one. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemAttributeValues')
	async itemAttributeValues(
		@Args('attributeId') attributeId: ID,
		@Args('language', { type: () => String, nullable: true }) language?: string,
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<ItemAttributeValue>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.itemAttributeValueService.findAllOf(attributeId, {
			// Closed by the row's identity, so that two pages never arrange equal rows differently.
			order: { position: 'ASC', value: 'ASC', id: 'ASC' },
			skip,
			take,
			language,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<ItemAttributeValue>(listing, skip);
	}

	/** Reads one value of an attribute, in the default language or in the asked one. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemAttributeValue')
	async itemAttributeValue(
		@Args('attributeId') attributeId: ID,
		@Args('id') id: ID,
		@Args('language', { type: () => String, nullable: true }) language?: string
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.findOneOf(attributeId, id, language);
	}

	/** Adds a value to an attribute, and an option to every option group that follows it. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({
		scope: 'item_attribute_value.create',
		required: false,
		resourceType: 'item_attribute_value'
	})
	@Mutation('createItemAttributeValue')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createItemAttributeValue(
		@Args('attributeId') attributeId: ID,
		@Args('input') input: CreateItemAttributeValueDTO
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.createOf(attributeId, input);
	}

	/** Changes the members the input states, and the options that follow the value. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('updateItemAttributeValue')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateItemAttributeValue(
		@Args('attributeId') attributeId: ID,
		@Args('id') id: ID,
		@Args('input') input: UpdateItemAttributeValueDTO
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.updateOf(attributeId, id, input);
	}

	/**
	 * Deletes a value no variant has.
	 *
	 * @returns True when it was removed.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('deleteItemAttributeValue')
	async deleteItemAttributeValue(@Args('attributeId') attributeId: ID, @Args('id') id: ID): Promise<boolean> {
		const result = await this.itemAttributeValueService.deleteOf(attributeId, id);

		return Number(result?.affected ?? 0) > 0;
	}

	/** Retires a value: new variants are no longer offered it, and those that have it keep it. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('softDeleteItemAttributeValue')
	async softDeleteItemAttributeValue(
		@Args('attributeId') attributeId: ID,
		@Args('id') id: ID
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.softRemoveOf(attributeId, id);
	}

	/** Restores a retired value. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('recoverItemAttributeValue')
	async recoverItemAttributeValue(
		@Args('attributeId') attributeId: ID,
		@Args('id') id: ID
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.softRecoverOf(attributeId, id);
	}
}
