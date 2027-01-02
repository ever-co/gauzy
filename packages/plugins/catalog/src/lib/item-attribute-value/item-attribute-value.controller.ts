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
	FeatureFlagGuard,
	Idempotent,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../catalog.permissions';
import { ItemLanguageDTO, ItemLanguageQueryDTO } from '../shared/dto/item-language-query.dto';
import { CreateItemAttributeValueDTO, UpdateItemAttributeValueDTO } from './dto';
import { ItemAttributeValue } from './item-attribute-value.entity';
import { ItemAttributeValueService } from './item-attribute-value.service';

/**
 * The values of a list attribute.
 *
 * The routes are declared here instead of inherited: those of `CrudController` know a record by its id alone, and
 * would answer a value under the path of any attribute.
 */
@ApiTags('ItemAttributeValue')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
@Controller('/item-attributes/:attributeId/values')
export class ItemAttributeValueController {
	constructor(private readonly itemAttributeValueService: ItemAttributeValueService) {}

	/** Lists the values of an attribute in their order, in the default language or in the asked one. */
	@ApiOperation({ summary: 'List the values of an attribute' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The values and their total' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The organization has no such attribute' })
	@Get()
	@UseValidationPipe({ transform: true, skipMissingProperties: true })
	async findAll(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Query() filter: ItemLanguageQueryDTO<ItemAttributeValue>
	): Promise<IPagination<ItemAttributeValue>> {
		return this.itemAttributeValueService.findAllOf(attributeId, filter);
	}

	/** Reads one value of an attribute, in the default language or in the asked one. */
	@ApiOperation({ summary: 'Read a value of an attribute' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The value', type: ItemAttributeValue })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The attribute has no such value' })
	@Get(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async findById(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: ItemLanguageDTO
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.findOneOf(attributeId, id, query.language);
	}

	/** Adds a value to an attribute, and an option to every option group that follows it. */
	@ApiOperation({ summary: 'Add a value to an attribute' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The value was added', type: ItemAttributeValue })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The attribute has no list, or has the value already' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'item_attribute_value.create', resourceType: 'item_attribute_value' })
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Body() input: CreateItemAttributeValueDTO
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.createOf(attributeId, input);
	}

	/** Changes the members a request states, and the options that follow the value. */
	@ApiOperation({ summary: 'Update a value of an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was updated', type: ItemAttributeValue })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The attribute has the value already' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: UpdateItemAttributeValueDTO
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.updateOf(attributeId, id, input);
	}

	/** Deletes a value no variant has. */
	@ApiOperation({ summary: 'Delete a value of an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was deleted' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Variants have the value' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Param('id', UUIDValidationPipe) id: ID
	): Promise<DeleteResult> {
		return this.itemAttributeValueService.deleteOf(attributeId, id);
	}

	/** Retires a value: new variants are no longer offered it, and those that have it keep it. */
	@ApiOperation({ summary: 'Soft delete a value of an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was soft deleted', type: ItemAttributeValue })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRemove(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Param('id', UUIDValidationPipe) id: ID
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.softRemoveOf(attributeId, id);
	}

	/** Restores a retired value. */
	@ApiOperation({ summary: 'Restore a soft-deleted value of an attribute' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was restored', type: ItemAttributeValue })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The attribute has the value again meanwhile' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRecover(
		@Param('attributeId', UUIDValidationPipe) attributeId: ID,
		@Param('id', UUIDValidationPipe) id: ID
	): Promise<ItemAttributeValue> {
		return this.itemAttributeValueService.softRecoverOf(attributeId, id);
	}
}
