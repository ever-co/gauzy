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
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { CatalogFeatures } from '../catalog.features';
import { CATALOG_PERMISSION_VALUES, catalogPermission } from '../catalog.permissions';
import { ItemLanguageDTO } from '../shared/dto/item-language-query.dto';
import { CreateItemVariantAttributeDTO, SetVariantAttributesDTO, UpdateItemVariantAttributeDTO } from './dto';
import { ItemVariantAttribute } from './item-variant-attribute.entity';
import { ItemVariantAttributeService } from './item-variant-attribute.service';
import { VariantAttributeValue } from './variant-attribute-value.model';

/**
 * What variants are by the attributes of their organization.
 *
 * The rows of this resource are the numbers and texts of variants. The values of list attributes are the variants'
 * options, so they are read and set by variant, together with the rows.
 *
 * Every write states its own permission: `CrudController` declares its routes without any, and `PermissionGuard`
 * lets a route without permissions through.
 */
@ApiTags('ItemVariantAttribute')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
@Controller('/item-variant-attributes')
export class ItemVariantAttributeController extends CrudController<ItemVariantAttribute> {
	constructor(private readonly itemVariantAttributeService: ItemVariantAttributeService) {
		super(itemVariantAttributeService);
	}

	/** Lists the numbers and texts of variants. */
	@ApiOperation({ summary: 'List the range and text attribute values of variants' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The values and their total' })
	@Get()
	@UseValidationPipe({ transform: true, skipMissingProperties: true })
	async findAll(@Query() filter: BaseQueryDTO<ItemVariantAttribute>): Promise<IPagination<ItemVariantAttribute>> {
		return this.itemVariantAttributeService.findAll(filter);
	}

	/** Reads everything one variant is, by the attributes of every kind. */
	@ApiOperation({ summary: 'Read the attribute values of a variant' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The values', type: VariantAttributeValue, isArray: true })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The organization has no such variant' })
	@Get('by-variant/:variantId')
	@UseValidationPipe({ transform: true, whitelist: true })
	async findByVariant(
		@Param('variantId', UUIDValidationPipe) variantId: ID,
		@Query() query: ItemLanguageDTO
	): Promise<VariantAttributeValue[]> {
		return this.itemVariantAttributeService.findByVariant(variantId, query.language);
	}

	/** Sets what one variant is by the stated attributes, of every kind. The others keep their value. */
	@ApiOperation({ summary: 'Set attribute values of a variant' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The values', type: VariantAttributeValue, isArray: true })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'An attribute does not allow its value' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No such variant or attribute' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put('by-variant/:variantId')
	@UseValidationPipe({ transform: true, whitelist: true })
	async setValues(
		@Param('variantId', UUIDValidationPipe) variantId: ID,
		@Body() { values }: SetVariantAttributesDTO
	): Promise<VariantAttributeValue[]> {
		return this.itemVariantAttributeService.setValues(variantId, values);
	}

	/** Gives a variant its number or its text of an attribute. */
	@ApiOperation({ summary: 'Add a range or text attribute value to a variant' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The value was added', type: ItemVariantAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The attribute does not allow the value' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'item_variant_attribute.create', resourceType: 'item_variant_attribute' })
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() input: CreateItemVariantAttributeDTO): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.create(input);
	}

	/** Changes the number or the text of a variant. */
	@ApiOperation({ summary: 'Update a range or text attribute value of a variant' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was updated', type: ItemVariantAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The attribute does not allow the value' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: UpdateItemVariantAttributeDTO
	): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.update(id, input);
	}

	/** Deletes the number or the text of a variant. */
	@ApiOperation({ summary: 'Delete a range or text attribute value of a variant' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was deleted' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<DeleteResult> {
		return this.itemVariantAttributeService.delete(id);
	}

	/** Retires the number or the text of a variant, which can be restored. */
	@ApiOperation({ summary: 'Soft delete a range or text attribute value of a variant' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was soft deleted', type: ItemVariantAttribute })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRemove(@Param('id', UUIDValidationPipe) id: ID): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.softRemove(id);
	}

	/** Restores a retired number or text of a variant. */
	@ApiOperation({ summary: 'Restore a soft-deleted range or text attribute value of a variant' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The value was restored', type: ItemVariantAttribute })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The variant has another value meanwhile' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRecover(@Param('id', UUIDValidationPipe) id: ID): Promise<ItemVariantAttribute> {
		return this.itemVariantAttributeService.softRecover(id);
	}
}
