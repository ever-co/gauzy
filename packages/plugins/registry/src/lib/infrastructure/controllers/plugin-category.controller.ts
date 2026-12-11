import { IPagination, PermissionsEnum } from '@gauzy/contracts';
import {
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe,
	ReservedKeyValidationPipe
} from '@gauzy/core';
import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Patch,
	Post,
	Put,
	Query,
	UseGuards
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';

import { Public } from '@gauzy/common';
import {
	CreatePluginCategoryCommand,
	DeletePluginCategoryCommand,
	GetPluginCategoriesQuery,
	GetPluginCategoryQuery,
	GetPluginCategoryTreeQuery,
	UpdatePluginCategoryCommand
} from '../../application';
import {
	CreatePluginCategoryDTO,
	IPluginCategory,
	IPluginCategoryTree,
	PluginCategoryQueryDTO,
	UpdatePluginCategoryDTO
} from '../../shared';
import { allowedRelations, PUBLIC_PLUGIN_CATEGORY_RELATIONS } from './public-read-options';

/**
 * The categories plugins are filed under, per tenant.
 *
 * The guard pair is stated on the class and each route states its own grant (the node read stays `@Public`,
 * which `TenantPermissionGuard` lets through and which states no permission for `PermissionGuard` to check).
 * The writes used to state the guards with no permission, which `PermissionGuard` answers `true` to, and the
 * full update and the list stated nothing at all, so any member of the tenant could create, rewrite or delete a
 * category. Creating and editing one now states `PLUGIN_CONFIGURE`, the grant publishing a plugin
 * (`POST /plugins`) requires, since the category picker of the publish and settings forms creates them inline;
 * deleting one states `PLUGIN_DELETE`; and the list the marketplace filters on states `PLUGIN_VIEW`, which
 * every role holds.
 */
@ApiTags('Plugin Categories')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Controller('plugin-categories')
export class PluginCategoryController {
	constructor(private readonly commandBus: CommandBus, private readonly queryBus: QueryBus) {}

	/**
	 * Create a new plugin category
	 */
	@ApiOperation({ summary: 'Create plugin category' })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'Plugin category created successfully',
		type: 'IPluginCategory'
	})
	@HttpCode(HttpStatus.CREATED)
	@UseValidationPipe({ whitelist: true })
	@Permissions(PermissionsEnum.PLUGIN_CONFIGURE)
	@Post()
	async create(@Body() input: CreatePluginCategoryDTO): Promise<IPluginCategory> {
		// Ensure order has a default value if not provided
		const inputWithDefaults = {
			...input,
			order: input.order ?? 0,
			isActive: input.isActive ?? true
		};
		return this.commandBus.execute(new CreatePluginCategoryCommand(inputWithDefaults));
	}

	/**
	 * Get all plugin categories with optional tree format
	 */
	@ApiOperation({ summary: 'Get all plugin categories' })
	@ApiQuery({
		name: 'format',
		required: false,
		description: 'Response format (tree for hierarchical structure)',
		enum: ['tree', 'flat']
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Plugin categories retrieved successfully'
	})
	@Permissions(PermissionsEnum.PLUGIN_VIEW)
	@Get()
	async findAll(
		@Query('format') format?: 'tree' | 'flat',
		@Query(new ReservedKeyValidationPipe({ whitelist: true, transform: true }))
		options?: PluginCategoryQueryDTO
	): Promise<IPagination<IPluginCategory> | IPluginCategoryTree[]> {
		if (format === 'tree') {
			return this.queryBus.execute(new GetPluginCategoryTreeQuery(options));
		}
		// The category scope is the caller's tenant, but a joined relation is not: `relations[]=plugins.settings` or
		// `plugins.subscriptions.subscriber` loaded those rows for every tenant (see public-read-options.ts)
		return this.queryBus.execute(
			new GetPluginCategoriesQuery(
				options && {
					...options,
					relations: allowedRelations(options.relations, PUBLIC_PLUGIN_CATEGORY_RELATIONS)
				}
			)
		);
	}

	/**
	 * Get plugin category by ID
	 */
	@ApiOperation({ summary: 'Get plugin category by ID' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Plugin category retrieved successfully'
	})
	@Public()
	@Get(':id')
	async findOne(
		@Param('id', UUIDValidationPipe) id: string,
		@Query('relations') relations?: string[]
	): Promise<IPluginCategory> {
		// A public read: never the category's or its plugins' settings (see public-read-options.ts)
		return this.queryBus.execute(
			new GetPluginCategoryQuery(id, allowedRelations(relations, PUBLIC_PLUGIN_CATEGORY_RELATIONS))
		);
	}

	/**
	 * Update plugin category (full replacement)
	 */
	@ApiOperation({ summary: 'Update plugin category' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Plugin category updated successfully'
	})
	@Permissions(PermissionsEnum.PLUGIN_CONFIGURE)
	@Put(':id')
	@UseValidationPipe({ whitelist: true })
	async update(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() input: UpdatePluginCategoryDTO
	): Promise<IPluginCategory> {
		return this.commandBus.execute(new UpdatePluginCategoryCommand(id, input));
	}

	/**
	 * Partially update plugin category
	 */
	@ApiOperation({ summary: 'Partially update plugin category' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Plugin category partially updated successfully'
	})
	@Permissions(PermissionsEnum.PLUGIN_CONFIGURE)
	@Patch(':id')
	@UseValidationPipe({ whitelist: true })
	async partialUpdate(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() input: Partial<UpdatePluginCategoryDTO>
	): Promise<IPluginCategory> {
		return this.commandBus.execute(new UpdatePluginCategoryCommand(id, input as UpdatePluginCategoryDTO));
	}

	/**
	 * Delete plugin category
	 */
	@ApiOperation({ summary: 'Delete plugin category' })
	@ApiResponse({
		status: HttpStatus.NO_CONTENT,
		description: 'Plugin category deleted successfully'
	})
	@HttpCode(HttpStatus.NO_CONTENT)
	@Permissions(PermissionsEnum.PLUGIN_DELETE)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: string): Promise<void> {
		await this.commandBus.execute(new DeletePluginCategoryCommand(id));
	}
}
