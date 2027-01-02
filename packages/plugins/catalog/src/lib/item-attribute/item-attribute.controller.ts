import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	UseGuards
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DeleteResult } from 'typeorm';
import { ID, IPagination } from '@gauzy/contracts';
import {
	BaseQueryDTO,
	CrudController,
	FeatureFlagGuard,
	Idempotent,
	PermissionGuard,
	Permissions,
	ProductOptionGroup,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../catalog.permissions';
import { ItemLanguageDTO, ItemLanguageQueryDTO } from '../shared/dto/item-language-query.dto';
import { ItemAttribute } from './item-attribute.entity';
import { ItemAttributeService } from './item-attribute.service';
import { CreateItemAttributeDTO, UpdateItemAttributeDTO } from './dto';
import { OptionGroupLinkService } from './option-group-link.service';

/**
 * The attributes of an organization, and the option groups of items that follow them.
 *
 * Every write states its own permission: `CrudController` declares its routes without any, and `PermissionGuard`
 * lets a route without permissions through.
 */
@ApiTags('ItemAttribute')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
@Controller('/item-attributes')
export class ItemAttributeController extends CrudController<ItemAttribute> {
	constructor(
		private readonly itemAttributeService: ItemAttributeService,
		private readonly optionGroupLinkService: OptionGroupLinkService
	) {
		super(itemAttributeService);
	}

	/** Lists the attributes, in the default language or in the asked one. */
	@ApiOperation({ summary: 'List the attributes' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The attributes and their total' })
	@Get()
	@UseValidationPipe({ transform: true, skipMissingProperties: true })
	async findAll(@Query() filter: ItemLanguageQueryDTO<ItemAttribute>): Promise<IPagination<ItemAttribute>> {
		return this.itemAttributeService.findAll(filter);
	}

	/** Reads one attribute, in the default language or in the asked one. */
	@ApiOperation({ summary: 'Read an attribute' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The attribute', type: ItemAttribute })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The organization has no such attribute' })
	@Get(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async findById(@Param('id', UUIDValidationPipe) id: ID, @Query() query: ItemLanguageDTO): Promise<ItemAttribute> {
		return this.itemAttributeService.findOneInLanguage(id, query.language);
	}

	/** Creates an attribute. */
	@ApiOperation({ summary: 'Create an attribute' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The attribute was created', type: ItemAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The code is taken, or a member is refused' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'item_attribute.create', resourceType: 'item_attribute' })
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() input: CreateItemAttributeDTO): Promise<ItemAttribute> {
		return this.itemAttributeService.create(input);
	}

	/** Changes the members a request states. */
	@ApiOperation({ summary: 'Update an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The attribute was updated', type: ItemAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The code is taken, or a member is refused' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: UpdateItemAttributeDTO
	): Promise<ItemAttribute> {
		return this.itemAttributeService.update(id, input);
	}

	/** Deletes an attribute no variant has a value of. */
	@ApiOperation({ summary: 'Delete an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The attribute was deleted' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Variants have a value of the attribute' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<DeleteResult> {
		return this.itemAttributeService.delete(id);
	}

	/** Retires an attribute no variant has a value of; it can be restored. */
	@ApiOperation({ summary: 'Soft delete an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The attribute was soft deleted', type: ItemAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Variants have a value of the attribute' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRemove(@Param('id', UUIDValidationPipe) id: ID): Promise<ItemAttribute> {
		return this.itemAttributeService.softRemove(id);
	}

	/** Restores a retired attribute. */
	@ApiOperation({ summary: 'Restore a soft-deleted attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The attribute was restored', type: ItemAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Another attribute took the code meanwhile' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRecover(@Param('id', UUIDValidationPipe) id: ID): Promise<ItemAttribute> {
		return this.itemAttributeService.softRecover(id);
	}

	/** Lists the option groups that follow an attribute. */
	@ApiOperation({ summary: 'List the option groups that follow an attribute' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The option groups and their total' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The organization has no such attribute' })
	@Get(':id/option-groups')
	@UseValidationPipe({ transform: true, skipMissingProperties: true })
	async findOptionGroups(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() { take, skip, withDeleted }: BaseQueryDTO<ProductOptionGroup>
	): Promise<IPagination<ProductOptionGroup>> {
		return this.optionGroupLinkService.groupsOf(await this.itemAttributeService.findOneByIdString(id), {
			take,
			skip,
			withDeleted
		});
	}

	/** Makes the options of a group follow the values of the attribute. */
	@ApiOperation({ summary: 'Link an option group of an item to an attribute' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The option group, with its options', type: ProductOptionGroup })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'The group cannot follow the attribute, with the reason'
	})
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No such attribute or option group' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put(':id/option-groups/:groupId')
	async linkOptionGroup(
		@Param('id', UUIDValidationPipe) id: ID,
		@Param('groupId', UUIDValidationPipe) groupId: ID
	): Promise<ProductOptionGroup> {
		return this.optionGroupLinkService.link(await this.itemAttributeService.findOneByIdString(id), groupId);
	}

	/** Lets a group keep its options as its own. Nothing is deleted, so editing items is enough. */
	@ApiOperation({ summary: 'Unlink an option group of an item from an attribute' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The option group, with its options', type: ProductOptionGroup })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No such group follows the attribute' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Delete(':id/option-groups/:groupId')
	async unlinkOptionGroup(
		@Param('id', UUIDValidationPipe) id: ID,
		@Param('groupId', UUIDValidationPipe) groupId: ID
	): Promise<ProductOptionGroup> {
		return this.optionGroupLinkService.unlink(await this.itemAttributeService.findOneByIdString(id), groupId);
	}
}
