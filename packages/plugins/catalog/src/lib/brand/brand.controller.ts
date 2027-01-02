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
import { ItemLanguageDTO, ItemLanguageQueryDTO } from '../shared/dto/item-language-query.dto';
import { Brand } from './brand.entity';
import { BrandService } from './brand.service';
import { CreateBrandDTO, UpdateBrandDTO } from './dto';

/**
 * The brands of an organization.
 *
 * Every write states its own permission: `CrudController` declares its routes without any, and `PermissionGuard`
 * lets a route without permissions through.
 */
@ApiTags('Brand')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
@Controller('/brands')
export class BrandController extends CrudController<Brand> {
	constructor(private readonly brandService: BrandService) {
		super(brandService);
	}

	/** Lists the brands, in the default language or in the asked one. */
	@ApiOperation({ summary: 'List the brands' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The brands and their total' })
	@Get()
	@UseValidationPipe({ transform: true, skipMissingProperties: true })
	async findAll(@Query() filter: ItemLanguageQueryDTO<Brand>): Promise<IPagination<Brand>> {
		return this.brandService.findAll(filter);
	}

	/** Reads one brand, in the default language or in the asked one. */
	@ApiOperation({ summary: 'Read a brand' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The brand', type: Brand })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The organization has no such brand' })
	@Get(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async findById(@Param('id', UUIDValidationPipe) id: ID, @Query() query: ItemLanguageDTO): Promise<Brand> {
		return this.brandService.findOneInLanguage(id, query.language);
	}

	/** Creates a brand. */
	@ApiOperation({ summary: 'Create a brand' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The brand was created', type: Brand })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The code is taken, or a member is refused' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'brand.create', resourceType: 'brand' })
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() input: CreateBrandDTO): Promise<Brand> {
		return this.brandService.create(input);
	}

	/** Changes the members a request states. */
	@ApiOperation({ summary: 'Update a brand' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The brand was updated', type: Brand })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The code is taken, or a member is refused' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: ID, @Body() input: UpdateBrandDTO): Promise<Brand> {
		return this.brandService.update(id, input);
	}

	/** Deletes a brand and leaves its items without one. */
	@ApiOperation({ summary: 'Delete a brand' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The brand was deleted' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<DeleteResult> {
		return this.brandService.delete(id);
	}

	/** Retires a brand, which can be restored. */
	@ApiOperation({ summary: 'Soft delete a brand' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The brand was soft deleted', type: Brand })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRemove(@Param('id', UUIDValidationPipe) id: ID): Promise<Brand> {
		return this.brandService.softRemove(id);
	}

	/** Restores a retired brand. */
	@ApiOperation({ summary: 'Restore a soft-deleted brand' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The brand was restored', type: Brand })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Another brand took the code meanwhile' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRecover(@Param('id', UUIDValidationPipe) id: ID): Promise<Brand> {
		return this.brandService.softRecover(id);
	}
}
