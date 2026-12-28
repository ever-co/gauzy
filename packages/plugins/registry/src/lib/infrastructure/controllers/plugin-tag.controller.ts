import { Public } from '@gauzy/common';
import { ID, IPagination, PermissionsEnum } from '@gauzy/contracts';
import {
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UUIDValidationPipe,
	ReservedKeyValidationPipe
} from '@gauzy/core';
import { Body, Controller, Delete, Get, HttpStatus, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DeleteResult, UpdateResult } from 'typeorm';
import { PluginTag } from '../../domain/entities/plugin-tag.entity';
import { PluginTagService } from '../../domain/services/plugin-tag.service';
import { PluginService } from '../../domain/services/plugin.service';
import {
	BulkCreatePluginTagDTO,
	BulkDeletePluginTagDTO,
	CreatePluginTagDTO,
	FindPluginTagDTO,
	UpdatePluginTagDTO
} from '../../shared/dto/plugin-tag.dto';
import { IPluginTag, IPluginTagBulkCreateResponse } from '../../shared/models/plugin-tag.model';
import {
	allowedOrder,
	allowedRelations,
	publicPage,
	publicPluginTagFilter,
	PUBLIC_PLUGIN_TAG_RELATIONS
} from './public-read-options';

/**
 * PluginTag Relationship Controller
 *
 * Pure RESTful API controller for managing plugin-tag relationship entities.
 * Focuses solely on CRUD operations for the plugin-tag relationship resource.
 *
 * Features:
 * - Standard CRUD operations for plugin-tag relationships
 * - Batch operations for bulk relationship management
 * - Query-based filtering and aggregation
 * - Multi-tenant support
 * - Full REST compliance
 *
 * Related Controllers:
 * - PluginTagsController: /plugins/{id}/tags (managing tags for a specific plugin)
 * - TagPluginsController: /tags/{id}/plugins (managing plugins for a specific tag)
 * - PluginRecommendationsController: /plugins/{id}?similar=true (plugin recommendations)
 *
 * Permissions: the guard pair is stated on the class and the two reads stay `@Public`. The writes used to state
 * the guards with no permission, which `PermissionGuard` answers `true` to, and the update stated nothing at
 * all, so any member of the tenant could tag or untag any plugin. Tagging a plugin edits it, so every write now
 * states `PLUGIN_UPDATE`, the grant `PUT /plugins/:id` states.
 */
/**
 * A tag as the request describes it, on the plugin it names by id: the store would write a `plugin` object of the body
 * over that id.
 */
function withoutPluginRelation<T extends object>(described: T): T {
	const row: T & { plugin?: unknown } = { ...described };
	delete row.plugin;
	return row;
}

@ApiTags('Plugin Tags')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Controller('plugin-tags')
export class PluginTagController {
	constructor(
		private readonly pluginTagService: PluginTagService,
		private readonly pluginService: PluginService
	) {}

	/**
	 * Get all plugin-tag relationships with optional filtering
	 *
	 * @param options Pagination and filtering options
	 * @param filter Query filters
	 * @param aggregate Type of aggregation (count, etc.)
	 * @returns Paginated list of plugin-tag relationships or redirects to count endpoint
	 */
	@Get()
	@ApiOperation({
		summary: 'Get all plugin-tag relationships',
		description:
			'Retrieve a paginated list of plugin-tag relationships with optional filtering by plugin, tag, or tenant/organization. Use ?aggregate=count for count aggregation.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved plugin-tag relationships',
		type: PluginTag,
		isArray: true
	})
	@ApiQuery({ name: 'pluginId', required: false, description: 'Filter by plugin ID' })
	@ApiQuery({ name: 'tagId', required: false, description: 'Filter by tag ID' })
	@ApiQuery({ name: 'pluginIds', required: false, description: 'Filter by multiple plugin IDs (comma-separated)' })
	@ApiQuery({ name: 'tagIds', required: false, description: 'Filter by multiple tag IDs (comma-separated)' })
	@ApiQuery({
		name: 'aggregate',
		required: false,
		description: 'Type of aggregation: count (redirects to count endpoint)'
	})
	@Public()
	async findAll(
		@Query() options: any,
		@Query(new ReservedKeyValidationPipe({ transform: true })) filter: FindPluginTagDTO,
		@Query('aggregate') aggregate?: string
	): Promise<IPagination<PluginTag>> {
		// A public read: filters on the DTO's ids only, the plugin and the tag of each row and nothing under them, a
		// sort order on those, and a page; never `select` or `withDeleted` (see public-read-options.ts)
		const where = publicPluginTagFilter(filter);

		// For count aggregation, users should use GET /plugin-tags?aggregate=count which internally calls the count method
		if (aggregate === 'count') {
			// Return count data in IPagination format for consistency
			const count = await this.pluginTagService.count({ where });
			return {
				items: [],
				total: count
			} as IPagination<PluginTag>;
		}

		return this.pluginTagService.findAll({
			...publicPage(options),
			relations: allowedRelations(options?.relations, PUBLIC_PLUGIN_TAG_RELATIONS),
			order: allowedOrder(options?.order, PUBLIC_PLUGIN_TAG_RELATIONS),
			where
		});
	}

	/**
	 * Get a specific plugin-tag relationship by ID
	 *
	 * @param id Plugin-tag relationship ID
	 * @returns Plugin-tag relationship details
	 */
	@Get(':id')
	@Public()
	@ApiOperation({
		summary: 'Get plugin-tag relationship by ID',
		description: 'Retrieve a specific plugin-tag relationship by its unique identifier.'
	})
	@ApiParam({ name: 'id', description: 'Plugin-tag relationship ID', type: 'string', format: 'uuid' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved plugin-tag relationship',
		type: PluginTag
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Plugin-tag relationship not found'
	})
	async findById(@Param('id', UUIDValidationPipe) id: ID): Promise<PluginTag> {
		return this.pluginTagService.findOneByIdString(id, {
			relations: ['plugin', 'tag']
		});
	}

	/**
	 * Create a new plugin-tag relationship
	 *
	 * @param createDto Plugin-tag creation data
	 * @returns Created plugin-tag relationship
	 */
	@Permissions(PermissionsEnum.PLUGIN_UPDATE)
	@Post()
	@ApiOperation({
		summary: 'Create plugin-tag relationship',
		description:
			"Create a new relationship between a plugin and a tag. Validates that the relationship doesn't already exist."
	})
	@ApiBody({ type: CreatePluginTagDTO })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'Successfully created plugin-tag relationship',
		type: PluginTag
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input data or relationship already exists'
	})
	async create(
		@Body(new ReservedKeyValidationPipe({ transform: true })) createDto: CreatePluginTagDTO
	): Promise<IPluginTag> {
		await this.pluginService.assertPublishedInCallerTenant(createDto.pluginId);
		return this.pluginTagService.create(withoutPluginRelation(createDto));
	}

	/**
	 * Update a plugin-tag relationship
	 *
	 * @param id Plugin-tag relationship ID
	 * @param updateDto Update data
	 * @returns Updated plugin-tag relationship
	 */
	@Permissions(PermissionsEnum.PLUGIN_UPDATE)
	@Put(':id')
	@ApiOperation({
		summary: 'Update plugin-tag relationship',
		description: 'Update properties of an existing plugin-tag relationship such as priority or featured status.'
	})
	@ApiParam({ name: 'id', description: 'Plugin-tag relationship ID', type: 'string', format: 'uuid' })
	@ApiBody({ type: UpdatePluginTagDTO })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully updated plugin-tag relationship',
		type: PluginTag
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Plugin-tag relationship not found'
	})
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body(new ReservedKeyValidationPipe({ transform: true })) updateDto: UpdatePluginTagDTO
	): Promise<IPluginTag | UpdateResult> {
		const stored = await this.pluginTagService.findOneByIdString(id);
		await this.pluginService.assertPublishedInCallerTenant(updateDto.pluginId ?? stored.pluginId);
		return this.pluginTagService.update(id, withoutPluginRelation(updateDto));
	}

	/**
	 * Batch delete plugin-tag relationships
	 *
	 * Declared before `DELETE :id`: Nest registers routes in declaration order, and the parameterised route
	 * used to answer `/batch` first, where `UUIDValidationPipe` refused it, so this route was unreachable.
	 */
	@Permissions(PermissionsEnum.PLUGIN_UPDATE)
	@Delete('batch')
	@ApiOperation({
		summary: 'Batch delete plugin-tag relationships',
		description:
			'Remove multiple plugin-tag relationships based on various criteria such as plugin ID, tag ID, or specific relationship IDs.'
	})
	@ApiBody({ type: BulkDeletePluginTagDTO })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully deleted plugin-tag relationships',
		schema: {
			type: 'object',
			properties: {
				deleted: { type: 'number', description: 'Number of relationships deleted' }
			}
		}
	})
	async batchDelete(
		@Body(new ReservedKeyValidationPipe({ transform: true })) bulkDeleteDto: BulkDeletePluginTagDTO
	): Promise<{ deleted: number }> {
		const deleted = await this.pluginTagService.bulkDelete(bulkDeleteDto);
		return { deleted };
	}

	/**
	 * Delete a plugin-tag relationship
	 *
	 * @param id Plugin-tag relationship ID
	 * @returns Deletion result
	 */
	@Permissions(PermissionsEnum.PLUGIN_UPDATE)
	@Delete(':id')
	@ApiOperation({
		summary: 'Delete plugin-tag relationship',
		description: 'Remove a specific plugin-tag relationship by its ID.'
	})
	@ApiParam({ name: 'id', description: 'Plugin-tag relationship ID', type: 'string', format: 'uuid' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully deleted plugin-tag relationship'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Plugin-tag relationship not found'
	})
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<DeleteResult> {
		return this.pluginTagService.delete(id);
	}

	/**
	 * Batch create plugin-tag relationships
	 */
	@Permissions(PermissionsEnum.PLUGIN_UPDATE)
	@Post('batch')
	@ApiOperation({
		summary: 'Batch create plugin-tag relationships',
		description: 'Associate multiple tags with a single plugin in one operation. Skips existing relationships.'
	})
	@ApiBody({ type: BulkCreatePluginTagDTO })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'Successfully created plugin-tag relationships',
		schema: {
			type: 'object',
			properties: {
				created: { type: 'number', description: 'Number of relationships created' },
				existing: { type: 'number', description: 'Number of relationships that already existed' },
				pluginTags: { type: 'array', items: { $ref: '#/components/schemas/PluginTag' } }
			}
		}
	})
	async batchCreate(
		@Body(new ReservedKeyValidationPipe({ transform: true })) bulkCreateDto: BulkCreatePluginTagDTO
	): Promise<IPluginTagBulkCreateResponse> {
		await this.pluginService.assertPublishedInCallerTenant(bulkCreateDto.pluginId);
		return this.pluginTagService.bulkCreate(bulkCreateDto);
	}

	// NOTE: The following endpoints should be moved to their respective controllers for proper REST architecture:
	// - PUT /plugins/{pluginId}/tags -> PluginController
	// - GET /plugins/{pluginId}/tags -> PluginController
	// - GET /tags/{tagId}/plugins -> TagController
	// - GET /plugins/{pluginId}/similar -> PluginController (as /plugins/{pluginId}?similar=true)
	// These endpoints are temporarily kept here but marked for refactoring
}
