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
	ProductOptionGroup,
	TenantPermissionGuard,
	UseValidationPipe,
	connectionFromOffsetPage,
	resolveConnectionWindow
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../../catalog.permissions';
import {
	CreateItemVariantAttributeDTO,
	SetVariantAttributesDTO,
	UpdateItemVariantAttributeDTO
} from '../../item-variant-attribute/dto';
import { ItemVariantAttribute } from '../../item-variant-attribute/item-variant-attribute.entity';
import { ItemVariantAttributeService } from '../../item-variant-attribute/item-variant-attribute.service';
import { VariantAttributeValue } from '../../item-variant-attribute/variant-attribute-value.model';

/**
 * What variants are by the attributes of their organization, over GraphQL.
 *
 * Each field calls what its REST route calls, under the same permission and the same features. GraphQL checks the
 * types of an input and not the rules of its members, so a write runs the DTO rules of the route on it.
 */
@Resolver('ItemVariantAttribute')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
export class ItemVariantAttributeResolver {
	constructor(private readonly itemVariantAttributeService: ItemVariantAttributeService) {}

	/** Lists the numbers and texts of variants. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemVariantAttributes')
	async itemVariantAttributes(
		@Args('filter') filter: { id?: ID; variantId?: ID; attributeId?: ID } = {},
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<ItemVariantAttribute>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.itemVariantAttributeService.findAll({
			where: { ...filter },
			relations: { attribute: true },
			// Closed by the row's identity, so that two pages never arrange equal rows differently.
			order: { createdAt: 'ASC', id: 'ASC' },
			skip,
			take,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<ItemVariantAttribute>(listing, skip);
	}

	/** Reads one number or text of a variant. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemVariantAttribute')
	async itemVariantAttribute(@Args('id') id: ID): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.findOneByIdString(id, { relations: { attribute: true } });
	}

	/** Gives a variant its number or its text of an attribute. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'item_variant_attribute.create', required: false, resourceType: 'item_variant_attribute' })
	@Mutation('createItemVariantAttribute')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createItemVariantAttribute(
		@Args('input') input: CreateItemVariantAttributeDTO
	): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.create(input);
	}

	/** Changes the number or the text of a variant. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('updateItemVariantAttribute')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateItemVariantAttribute(
		@Args('id') id: ID,
		@Args('input') input: UpdateItemVariantAttributeDTO
	): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.update(id, input);
	}

	/**
	 * Deletes the number or the text of a variant.
	 *
	 * @returns True when it was removed, false when the identifier names none.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('deleteItemVariantAttribute')
	async deleteItemVariantAttribute(@Args('id') id: ID): Promise<boolean> {
		const result = await this.itemVariantAttributeService.delete(id);

		return Number(result?.affected ?? 0) > 0;
	}

	/** Retires the number or the text of a variant, which can be restored. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('softDeleteItemVariantAttribute')
	async softDeleteItemVariantAttribute(@Args('id') id: ID): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.softRemove(id);
	}

	/** Restores a retired number or text of a variant. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('recoverItemVariantAttribute')
	async recoverItemVariantAttribute(@Args('id') id: ID): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.softRecover(id);
	}

	/** Reads everything one variant is, by the attributes of every kind. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemVariantAttributesByVariant')
	async itemVariantAttributesByVariant(
		@Args('variantId') variantId: ID,
		@Args('language', { type: () => String, nullable: true }) language?: string
	): Promise<VariantAttributeValue[]> {
		return this.itemVariantAttributeService.findByVariant(variantId, language);
	}

	/** Sets what one variant is by the stated attributes, of every kind. The others keep their value. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('setItemVariantAttributes')
	@UseValidationPipe({ transform: true, whitelist: true })
	async setItemVariantAttributes(
		@Args('variantId') variantId: ID,
		@Args('input') input: SetVariantAttributesDTO
	): Promise<VariantAttributeValue[]> {
		return this.itemVariantAttributeService.setValues(variantId, input.values);
	}
}
