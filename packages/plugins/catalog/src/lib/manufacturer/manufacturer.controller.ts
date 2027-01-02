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
import { Manufacturer } from './manufacturer.entity';
import { ManufacturerService } from './manufacturer.service';
import { CreateManufacturerDTO, UpdateManufacturerDTO } from './dto';

/**
 * The manufacturers of an organization.
 *
 * Every write states its own permission: `CrudController` declares its routes without any, and `PermissionGuard`
 * lets a route without permissions through.
 */
@ApiTags('Manufacturer')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(CatalogFeatures.CATALOG)
@FeatureFlag(CatalogFeatures.ITEM_MASTER)
@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_VIEW))
@Controller('/manufacturers')
export class ManufacturerController extends CrudController<Manufacturer> {
	constructor(private readonly manufacturerService: ManufacturerService) {
		super(manufacturerService);
	}

	/** Lists the manufacturers. */
	@ApiOperation({ summary: 'List the manufacturers' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The manufacturers and their total' })
	@Get()
	@UseValidationPipe({ transform: true, skipMissingProperties: true })
	async findAll(@Query() filter: BaseQueryDTO<Manufacturer>): Promise<IPagination<Manufacturer>> {
		return this.manufacturerService.findAll(filter);
	}

	/** Creates a manufacturer. */
	@ApiOperation({ summary: 'Create a manufacturer' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The manufacturer was created', type: Manufacturer })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The short name is taken, or a member is refused' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Idempotent({ scope: 'manufacturer.create', resourceType: 'manufacturer' })
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() input: CreateManufacturerDTO): Promise<Manufacturer> {
		return this.manufacturerService.create(input);
	}

	/** Changes the members a request states. */
	@ApiOperation({ summary: 'Update a manufacturer' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The manufacturer was updated', type: Manufacturer })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The short name is taken, or a member is refused' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_EDIT))
	@Put(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: ID, @Body() input: UpdateManufacturerDTO): Promise<Manufacturer> {
		return this.manufacturerService.update(id, input);
	}

	/** Deletes a manufacturer no part number names. */
	@ApiOperation({ summary: 'Delete a manufacturer' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The manufacturer was deleted' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Part numbers of items name the manufacturer' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<DeleteResult> {
		return this.manufacturerService.delete(id);
	}

	/** Retires a manufacturer no part number names; it can be restored. */
	@ApiOperation({ summary: 'Soft delete a manufacturer' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The manufacturer was soft deleted', type: Manufacturer })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Part numbers of items name the manufacturer' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRemove(@Param('id', UUIDValidationPipe) id: ID): Promise<Manufacturer> {
		return this.manufacturerService.softRemove(id);
	}

	/** Restores a retired manufacturer. */
	@ApiOperation({ summary: 'Restore a soft-deleted manufacturer' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The manufacturer was restored', type: Manufacturer })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Another manufacturer took the short name meanwhile' })
	@Permissions(catalogPermission(CATALOG_PERMISSION_VALUES.PRODUCTS_DELETE))
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	async softRecover(@Param('id', UUIDValidationPipe) id: ID): Promise<Manufacturer> {
		return this.manufacturerService.softRecover(id);
	}
}
