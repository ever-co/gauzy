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
import { CreateItemAttributeDTO, UpdateItemAttributeDTO } from '../../item-attribute/dto';
import { ItemAttribute } from '../../item-attribute/item-attribute.entity';
import { ItemAttributeService } from '../../item-attribute/item-attribute.service';
import { OptionGroupLinkService } from '../../item-attribute/option-group-link.service';
import { ItemAttributeKind } from '../../item-master.types';

/**
 * The attributes of an organization, and the option groups of items that follow them, over GraphQL.
 *
 * Each field calls what its REST route calls, under the same permission and the same features. GraphQL checks the
 * types of an input and not the rules of its members, so a write runs the DTO rules of the route on it.
 */
@Resolver('ItemAttribute')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
export class ItemAttributeResolver {
	constructor(
		private readonly itemAttributeService: ItemAttributeService,
		private readonly optionGroupLinkService: OptionGroupLinkService
	) {}

	/** Lists the attributes, in the default language or in the asked one. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemAttributes')
	async itemAttributes(
		@Args('filter') filter: { id?: ID; code?: string; kind?: ItemAttributeKind } = {},
		@Args('language', { type: () => String, nullable: true }) language?: string,
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<ItemAttribute>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const listing = await this.itemAttributeService.findAll({
			where: { ...filter },
			relations: { values: true },
			// Closed by the row's identity, so that two pages never arrange equal rows differently.
			order: { position: 'ASC', id: 'ASC' },
			skip,
			take,
			language,
			...(withDeleted ? { withDeleted: true } : {})
		});

		return connectionFromOffsetPage<ItemAttribute>(listing, skip);
	}

	/** Reads one attribute, in the default language or in the asked one. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemAttribute')
	async itemAttribute(
		@Args('id') id: ID,
		@Args('language', { type: () => String, nullable: true }) language?: string
	): Promise<ItemAttribute> {
		return this.itemAttributeService.findOneInLanguage(id, language, { relations: { values: true } });
	}

	/** Creates an attribute. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'item_attribute.create', required: false, resourceType: 'item_attribute' })
	@Mutation('createItemAttribute')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createItemAttribute(@Args('input') input: CreateItemAttributeDTO): Promise<ItemAttribute> {
		return this.itemAttributeService.create(input);
	}

	/** Changes the members the input states. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('updateItemAttribute')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updateItemAttribute(
		@Args('id') id: ID,
		@Args('input') input: UpdateItemAttributeDTO
	): Promise<ItemAttribute> {
		return this.itemAttributeService.update(id, input);
	}

	/**
	 * Deletes an attribute no variant has a value of.
	 *
	 * @returns True when it was removed, false when the identifier names none.
	 */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('deleteItemAttribute')
	async deleteItemAttribute(@Args('id') id: ID): Promise<boolean> {
		const result = await this.itemAttributeService.delete(id);

		return Number(result?.affected ?? 0) > 0;
	}

	/** Retires an attribute, which can be restored. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('softDeleteItemAttribute')
	async softDeleteItemAttribute(@Args('id') id: ID): Promise<ItemAttribute> {
		return this.itemAttributeService.softRemove(id);
	}

	/** Restores a retired attribute. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Mutation('recoverItemAttribute')
	async recoverItemAttribute(@Args('id') id: ID): Promise<ItemAttribute> {
		return this.itemAttributeService.softRecover(id);
	}

	/** Lists the option groups that follow an attribute. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
	@Query('itemAttributeOptionGroups')
	async itemAttributeOptionGroups(
		@Args('attributeId') attributeId: ID,
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('page') page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<ProductOptionGroup>> {
		const { skip, take } = resolveConnectionWindow({ ...(page ?? {}), limit, offset });
		const attribute = await this.itemAttributeService.findOneByIdString(attributeId);

		return connectionFromOffsetPage<ProductOptionGroup>(
			await this.optionGroupLinkService.groupsOf(attribute, { take, skip, withDeleted }),
			skip
		);
	}

	/** Makes the options of a group follow the values of the attribute. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('linkOptionGroup')
	async linkOptionGroup(
		@Args('attributeId') attributeId: ID,
		@Args('groupId') groupId: ID
	): Promise<ProductOptionGroup> {
		return this.optionGroupLinkService.link(
			await this.itemAttributeService.findOneByIdString(attributeId),
			groupId
		);
	}

	/** Lets a group keep its options as its own. */
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Mutation('unlinkOptionGroup')
	async unlinkOptionGroup(
		@Args('attributeId') attributeId: ID,
		@Args('groupId') groupId: ID
	): Promise<ProductOptionGroup> {
		return this.optionGroupLinkService.unlink(
			await this.itemAttributeService.findOneByIdString(attributeId),
			groupId
		);
	}
}
