import { Public } from '@gauzy/common';
import { HttpStatus, ID, IPagination } from '@gauzy/contracts';
import { UseValidationPipe, UUIDValidationPipe } from '@gauzy/core';
import { Controller, Get, Param, Query } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { GetPluginQuery, ListPluginsQuery, SearchPluginsQuery } from '../../application';
import { Plugin } from '../../domain';
import { IPlugin, PluginQueryOptions, PluginSearchFilterDTO } from '../../shared';
import { allowedRelations, ownColumnFilter, PUBLIC_PLUGIN_RELATIONS, allowedOrder } from './public-read-options';
import { withoutSubscriptions } from './public-plugin-subscriptions';
import { withPublicPublisher, withPublicPublishers } from './public-plugin-publisher';

/**
 * The parameters only the search query applies. The list query ignores them, so a request carrying any of them, even
 * alone (`?isVerified=true`), has to go through the search or it would answer unfiltered.
 */
const SEARCH_PARAMETERS: readonly (keyof PluginSearchFilterDTO)[] = [
	'search',
	'name',
	'description',
	'type',
	'status',
	'isActive',
	'categoryId',
	'author',
	'license',
	'uploadedById',
	'uploadedAfter',
	'uploadedBefore',
	'downloadedAfter',
	'downloadedBefore',
	'minDownloads',
	'maxDownloads',
	'version',
	'tags',
	'hasInstallations',
	'isVerified',
	'isFeatured',
	'minPrice',
	'maxPrice',
	'sortBy'
];

/** Whether a parameter carries a value: `false` and `0` are values, an empty string is not. */
const isSent = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

@ApiTags('Plugin Registry')
@Controller('/plugins')
@Public()
export class PluginController {
	constructor(private readonly queryBus: QueryBus) {}

	/**
	 * Retrieves a paginated list of plugins with optional filtering and search.
	 */
	@ApiOperation({
		summary: 'List all plugins with optional search and filtering',
		description:
			'Retrieve a paginated list of plugins with optional filtering and search capabilities. Use query parameters for search, category, status, type filtering.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'List of plugins retrieved successfully.',
		type: Plugin,
		isArray: true
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'No plugins found matching the provided criteria.'
	})
	@ApiResponse({
		status: HttpStatus.UNAUTHORIZED,
		description: 'Unauthorized access.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid search or filter criteria provided.'
	})
	@UseValidationPipe({
		whitelist: true,
		transform: true,
		forbidNonWhitelisted: true
	})
	@Get()
	public async findAll(@Query() params: PluginSearchFilterDTO): Promise<IPagination<IPlugin>> {
		// A public read: only the relations the marketplace shows, filters on the plugin's own columns only, a sort
		// order on what the read may load, and live plugins only: `withDeleted=true` listed the plugins their
		// publishers had deleted, with their deleted versions and sources, to any visitor
		Object.assign(params, {
			relations: allowedRelations(params.relations, PUBLIC_PLUGIN_RELATIONS),
			where: ownColumnFilter(params.where),
			order: allowedOrder(params.order, PUBLIC_PLUGIN_RELATIONS),
			withDeleted: undefined
		});
		// …and no subscriptions of any tenant (see public-plugin-subscriptions.ts)
		withoutSubscriptions(params);
		// If search parameters are provided, use search query, otherwise use list query (simple base parameters)
		const query = SEARCH_PARAMETERS.some((name) => isSent(params[name]))
			? new SearchPluginsQuery(params)
			: new ListPluginsQuery(params);
		const page: IPagination<IPlugin> = await this.queryBus.execute(query);
		// …and of each publisher, the public fields only (see public-plugin-publisher.ts)
		return withPublicPublishers(page);
	}

	/**
	 * Retrieves a plugin by ID.
	 */
	@ApiOperation({
		summary: 'Get plugin by ID',
		description: 'Retrieves detailed information about a specific plugin by its UUID.'
	})
	@ApiParam({
		name: 'id',
		type: String,
		format: 'uuid',
		description: 'UUID of the plugin to retrieve',
		required: true
	})
	@ApiQuery({
		name: 'relations',
		required: false,
		isArray: true,
		description: 'Entity relations to include in the response'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Plugin retrieved successfully.',
		type: Plugin
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Plugin record not found.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input provided. Check the response body for error details.'
	})
	@ApiResponse({
		status: HttpStatus.UNAUTHORIZED,
		description: 'Unauthorized access.'
	})
	@UseValidationPipe({
		whitelist: true,
		transform: true,
		forbidNonWhitelisted: true
	})
	@Get(':id')
	public async findById(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() options: PluginQueryOptions
	): Promise<IPlugin> {
		// A public read: only the relations the marketplace shows, the plugin named by the path (a `where` from the query
		// string was spread over the id), a sort order on what the read may load (an order joins its relation), a live
		// plugin only (no `withDeleted`), and no subscriptions of any tenant (see public-plugin-subscriptions.ts)
		const publicOptions: PluginQueryOptions = {
			...options,
			relations: allowedRelations(options?.relations, PUBLIC_PLUGIN_RELATIONS),
			where: undefined,
			order: allowedOrder(options?.order, PUBLIC_PLUGIN_RELATIONS) as PluginQueryOptions['order'],
			withDeleted: undefined
		};
		const query = new GetPluginQuery(id, withoutSubscriptions(publicOptions));
		const plugin: IPlugin = await this.queryBus.execute(query);
		// …and of its publisher, the public fields only (see public-plugin-publisher.ts)
		return withPublicPublisher(plugin);
	}
}
