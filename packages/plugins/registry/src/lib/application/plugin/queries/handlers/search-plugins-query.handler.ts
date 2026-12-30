import { IPagination, IPlugin, PluginInstallationStatus } from '@gauzy/contracts';
import { LIKE_OPERATOR, MultiORMEnum, RequestContext } from '@gauzy/core';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { PluginInstallation, PluginService, PluginSubscriptionPlan, PluginTag, PluginVersion } from '../../../../domain';
import { PLUGIN_SORTABLE_FIELDS, PLUGIN_SORT_DIRECTIONS, PluginSearchFilterDTO } from '../../../../shared';
import { SearchPluginsQuery } from '../search-plugins.query';

/** The values of a filter that takes one value or a list. */
const asList = <T>(value?: T | T[]): T[] => (Array.isArray(value) ? value : value ? [value] : []);

/**
 * Query handler for searching and filtering plugins with advanced criteria
 */
@QueryHandler(SearchPluginsQuery)
export class SearchPluginsQueryHandler implements IQueryHandler<SearchPluginsQuery> {
	constructor(private readonly pluginService: PluginService) {}

	/**
	 * Executes the SearchPluginsQuery and returns paginated plugin results with filtering
	 * @param query - The query containing search and filter parameters
	 * @returns A promise resolving to paginated plugin results
	 */
	public async execute(query: SearchPluginsQuery): Promise<IPagination<IPlugin>> {
		const { filters } = query;
		return this.searchAndFilter(filters);
	}

	/**
	 * Search and filter plugins with advanced criteria using QueryBuilder
	 * @param filters - Search and filter criteria
	 * @returns Promise resolving to paginated plugin results
	 */
	private async searchAndFilter(filters: PluginSearchFilterDTO): Promise<IPagination<IPlugin>> {
		const {
			search,
			name,
			description,
			type,
			status,
			isActive,
			categoryId,
			author,
			license,
			uploadedById,
			uploadedAfter,
			uploadedBefore,
			downloadedAfter,
			downloadedBefore,
			minDownloads,
			maxDownloads,
			version,
			tags,
			hasInstallations,
			isVerified,
			isFeatured,
			minPrice,
			maxPrice,
			skip = 1,
			take = 10,
			sortBy: rawSortBy = 'createdAt',
			sortDirection: rawSortDirection = 'DESC',
			relations = [],
			where
		} = filters;

		// Security (defense-in-depth): `sortBy`/`sortDirection` are interpolated into the SQL `ORDER BY`
		// clause below (TypeORM `.orderBy()` / Knex `.orderBy()`/`.orderByRaw()` treat the field as a raw
		// identifier, not a bound parameter). They are already constrained by `@IsIn(...)` on
		// PluginSearchFilterDTO; clamp them against the SAME shared allowlist here too so this sink stays
		// safe even if ever reached unvalidated, and the two layers cannot drift apart.
		const sortBy = (PLUGIN_SORTABLE_FIELDS as readonly string[]).includes(rawSortBy as string)
			? (rawSortBy as string)
			: 'createdAt';
		const normalizedSortDirection = String(rawSortDirection).toUpperCase();
		const sortDirection = (PLUGIN_SORT_DIRECTIONS as readonly string[]).includes(normalizedSortDirection)
			? (normalizedSortDirection as 'ASC' | 'DESC')
			: 'DESC';

		// `skip` is the page, from 1. The list query reads 0 as the first page too, and a negative offset is an error
		const offset = Math.max(0, (skip - 1) * take);

		const isArray = Array.isArray(relations);
		const types = asList(type);
		const statuses = asList(status);
		const categoryIds = asList(categoryId);

		// The ORM the plugin service runs on, not `DB_ORM`: each arm reads that service's own repository, and the
		// registry's tables are read through TypeORM under either ORM (see `REGISTRY_ORM_TYPE`). Deciding by
		// `DB_ORM` sent the search to the MikroORM arm under `DB_ORM=mikro-orm`, which answers raw Knex rows —
		// without the relations it was asked for, and without the download count, latest version and
		// installation state `PluginSubscriber.afterLoad` computes on a TypeORM load. Under `DB_ORM=typeorm`
		// both answers are TypeORM.
		switch (this.pluginService.ormType) {
			case MultiORMEnum.MikroORM: {
				// MikroORM: Use Knex for the complex search query
				const knex = (this.pluginService.mikroOrmPluginRepository as any).getKnex();
				let qb = knex('plugins');

				// Relations (left joins)
				if (isArray && relations.length > 0) {
					if (relations.includes('category')) {
						qb = qb.leftJoin('plugin_categories as category', 'plugins.categoryId', 'category.id');
					}
					if (relations.includes('versions')) {
						qb = qb.leftJoin('plugin_versions as versions', 'plugins.id', 'versions.pluginId');
					}
					if (relations.includes('versions.sources')) {
						qb = qb.leftJoin('plugin_sources as sources', 'versions.id', 'sources.versionId');
					}
					if (relations.includes('uploadedBy')) {
						qb = qb.leftJoin('employee as uploadedBy', 'plugins.uploadedById', 'uploadedBy.id');
					}
					if (relations.includes('settings')) {
						qb = qb.leftJoin('plugin_settings as settings', 'plugins.id', 'settings.pluginId');
					}
				}

				// Global search. `ILIKE` only exists on PostgreSQL: LIKE_OPERATOR answers `LIKE` on MySQL / SQLite.
				if (search) {
					qb = qb.where(function () {
						this.where('plugins.name', LIKE_OPERATOR, `%${search}%`)
							.orWhere('plugins.description', LIKE_OPERATOR, `%${search}%`)
							.orWhere('plugins.author', LIKE_OPERATOR, `%${search}%`);
					});
				}

				// Field-specific filters
				if (name) qb = qb.andWhere('plugins.name', name);
				if (description) qb = qb.andWhere('plugins.description', LIKE_OPERATOR, `%${description}%`);
				if (types.length > 0) qb = qb.whereIn('plugins.type', types);
				if (statuses.length > 0) qb = qb.whereIn('plugins.status', statuses);
				if (isActive !== undefined) qb = qb.andWhere('plugins.isActive', isActive);
				if (categoryIds.length > 0) qb = qb.whereIn('plugins.categoryId', categoryIds);
				if (author) qb = qb.andWhere('plugins.author', LIKE_OPERATOR, `%${author}%`);
				if (Array.isArray(license)) {
					if (license.length > 0) qb = qb.whereIn('plugins.license', license);
				} else if (license) {
					qb = qb.andWhere('plugins.license', LIKE_OPERATOR, `%${license}%`);
				}
				if (uploadedById) qb = qb.andWhere('plugins.uploadedById', uploadedById);
				if (uploadedAfter) qb = qb.andWhere('plugins.uploadedAt', '>=', uploadedAfter);
				if (uploadedBefore) qb = qb.andWhere('plugins.uploadedAt', '<=', uploadedBefore);
				if (downloadedAfter) qb = qb.andWhere('plugins.lastDownloadedAt', '>=', downloadedAfter);
				if (downloadedBefore) qb = qb.andWhere('plugins.lastDownloadedAt', '<=', downloadedBefore);

				// Filters on related rows test for existence, so a match neither duplicates a plugin nor needs a join
				if (version) {
					qb = qb.whereExists(
						knex('plugin_versions as versionFilter')
							.select('versionFilter.id')
							.whereRaw('?? = ??', ['versionFilter.pluginId', 'plugins.id'])
							.where('versionFilter.number', version)
							.whereNull('versionFilter.deletedAt')
					);
				}

				// Has installations filter: see the TypeORM arm
				if (hasInstallations !== undefined) {
					const installed = knex('plugin_installations as installation')
						.select('installation.id')
						.whereRaw('?? = ??', ['installation.pluginId', 'plugins.id'])
						.whereRaw('?? = ?', ['installation.tenantId', RequestContext.currentTenantId()])
						.where('installation.status', PluginInstallationStatus.INSTALLED)
						.whereNull('installation.deletedAt');
					qb = hasInstallations ? qb.whereExists(installed) : qb.whereNotExists(installed);
				}

				// Download count range filter using subquery
				let hasDownloadStatsJoin = false;
				if (minDownloads !== undefined || maxDownloads !== undefined) {
					const downloadSubquery = knex('plugin_versions as pv')
						.select('pv.pluginId')
						.sum('pv.downloadCount as totalDownloads')
						.groupBy('pv.pluginId');

					qb = qb.leftJoin(downloadSubquery.as('downloadStats'), 'plugins.id', 'downloadStats.pluginId');
					hasDownloadStatsJoin = true;

					if (minDownloads !== undefined) {
						qb = qb.andWhereRaw('COALESCE("downloadStats"."totalDownloads", 0) >= ?', [minDownloads]);
					}
					if (maxDownloads !== undefined) {
						qb = qb.andWhereRaw('COALESCE("downloadStats"."totalDownloads", 0) <= ?', [maxDownloads]);
					}
				}

				// Tags filter: plugins carrying at least one of the named tags
				if (tags && tags.length > 0) {
					qb = qb.whereExists(
						knex('plugin_tags as pluginTag')
							.join('tag', 'tag.id', 'pluginTag.tagId')
							.select('pluginTag.id')
							.whereRaw('?? = ??', ['pluginTag.pluginId', 'plugins.id'])
							.whereIn('tag.name', tags)
							.whereNull('pluginTag.deletedAt')
							.whereNull('tag.deletedAt')
					);
				}

				// Is verified filter
				if (isVerified !== undefined) qb = qb.andWhere('plugins.isVerified', isVerified);

				// Is featured filter
				if (isFeatured !== undefined) qb = qb.andWhere('plugins.isFeatured', isFeatured);

				// Price range filter: see the TypeORM arm
				if (minPrice !== undefined || maxPrice !== undefined) {
					const activePlans = () =>
						knex('plugin_subscription_plans as plan')
							.select('plan.id')
							.whereRaw('?? = ??', ['plan.pluginId', 'plugins.id'])
							.where('plan.isActive', true)
							.whereNull('plan.deletedAt');
					const inRange = activePlans();
					if (minPrice !== undefined) inRange.where('plan.price', '>=', minPrice);
					if (maxPrice !== undefined) inRange.where('plan.price', '<=', maxPrice);
					qb = qb.andWhere(function () {
						this.where(function () {
							this.where('plugins.requiresSubscription', true).whereExists(inRange);
						});
						if (!minPrice) {
							this.orWhere('plugins.requiresSubscription', false).orWhereNotExists(activePlans());
						}
					});
				}

				// Sorting
				if (sortBy === 'downloadCount') {
					if (!hasDownloadStatsJoin) {
						const downloadSubquery = knex('plugin_versions as pv')
							.select('pv.pluginId')
							.sum('pv.downloadCount as totalDownloads')
							.groupBy('pv.pluginId');
						qb = qb.leftJoin(
							downloadSubquery.as('downloadStats'),
							'plugins.id',
							'downloadStats.pluginId'
						);
					}
					qb = qb.orderByRaw(
						'COALESCE("downloadStats"."totalDownloads", 0) ' + sortDirection.toUpperCase()
					);
				} else {
					qb = qb.orderBy(`plugins.${sortBy}`, sortDirection.toLowerCase() as 'asc' | 'desc');
				}

				// Get total count (clone before pagination)
				const countQb = qb.clone().clearSelect().clearOrder().count('* as total').first();
				const countResult = await countQb;
				const total = parseInt(countResult?.total ?? '0', 10);

				// Pagination
				qb = qb.select('plugins.*').offset(offset).limit(take);

				const items = await qb;

				return { items, total } as IPagination<IPlugin>;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const queryBuilder = this.pluginService.typeOrmPluginRepository.createQueryBuilder('plugin');

				if (isArray && relations.length > 0) {
					// Add relations: those the list query loads (see `PUBLIC_PLUGIN_RELATIONS`)
					if (relations.includes('category')) {
						queryBuilder.leftJoinAndSelect('plugin.category', 'category');
					}
					if (relations.includes('versions')) {
						queryBuilder.leftJoinAndSelect('plugin.versions', 'versions');
					}
					if (relations.includes('versions.sources')) {
						queryBuilder.leftJoinAndSelect('versions.sources', 'sources');
					}
					if (relations.includes('uploadedBy')) {
						queryBuilder.leftJoinAndSelect('plugin.uploadedBy', 'uploadedBy');
					}
					if (relations.includes('settings')) {
						queryBuilder.leftJoinAndSelect('plugin.settings', 'settings');
					}
					if (relations.includes('subscriptionPlans')) {
						queryBuilder.leftJoinAndSelect('plugin.subscriptionPlans', 'subscriptionPlans');
					}
					if (relations.includes('pluginTags') || relations.includes('pluginTags.tag')) {
						queryBuilder.leftJoinAndSelect('plugin.pluginTags', 'pluginTags');
					}
					if (relations.includes('pluginTags.tag')) {
						queryBuilder.leftJoinAndSelect('pluginTags.tag', 'pluginTagsTag');
					}
				}

				// The list query's own filter, which a request that also searches or sorts keeps: conditions on the
				// plugin's columns, bound by TypeORM, which refuses a name that is not a column
				if (where && Object.keys(where).length > 0) {
					queryBuilder.andWhere(where);
				}

				// Global search across multiple fields (LIKE_OPERATOR: `ILIKE` on PostgreSQL only, `LIKE` elsewhere)
				if (search) {
					queryBuilder.andWhere(
						`(plugin.name ${LIKE_OPERATOR} :search OR plugin.description ${LIKE_OPERATOR} :search OR plugin.author ${LIKE_OPERATOR} :search)`,
						{ search: `%${search}%` }
					);
				}

				// Exact name match
				if (name) {
					queryBuilder.andWhere('plugin.name = :name', { name });
				}

				// Description partial match
				if (description) {
					queryBuilder.andWhere(`plugin.description ${LIKE_OPERATOR} :description`, { description: `%${description}%` });
				}

				// Plugin type filter
				if (types.length > 0) {
					queryBuilder.andWhere('plugin.type IN (:...types)', { types });
				}

				// Plugin status filter
				if (statuses.length > 0) {
					queryBuilder.andWhere('plugin.status IN (:...statuses)', { statuses });
				}

				// Active state filter
				if (isActive !== undefined) {
					queryBuilder.andWhere('plugin.isActive = :isActive', { isActive });
				}

				// Category filter
				if (categoryIds.length > 0) {
					queryBuilder.andWhere('plugin.categoryId IN (:...categoryIds)', { categoryIds });
				}

				// Author filter
				if (author) {
					queryBuilder.andWhere(`plugin.author ${LIKE_OPERATOR} :author`, { author: `%${author}%` });
				}

				// License filter: a list names whole licenses, a single value matches partially
				if (Array.isArray(license)) {
					if (license.length > 0) {
						queryBuilder.andWhere('plugin.license IN (:...licenses)', { licenses: license });
					}
				} else if (license) {
					queryBuilder.andWhere(`plugin.license ${LIKE_OPERATOR} :license`, { license: `%${license}%` });
				}

				// Uploaded by user filter
				if (uploadedById) {
					queryBuilder.andWhere('plugin.uploadedById = :uploadedById', { uploadedById });
				}

				// Upload date range filter
				if (uploadedAfter) {
					queryBuilder.andWhere('plugin.uploadedAt >= :uploadedAfter', { uploadedAfter });
				}
				if (uploadedBefore) {
					queryBuilder.andWhere('plugin.uploadedAt <= :uploadedBefore', { uploadedBefore });
				}

				// Last download date range filter
				if (downloadedAfter) {
					queryBuilder.andWhere('plugin.lastDownloadedAt >= :downloadedAfter', { downloadedAfter });
				}
				if (downloadedBefore) {
					queryBuilder.andWhere('plugin.lastDownloadedAt <= :downloadedBefore', { downloadedBefore });
				}

				// Filters on related rows are `EXISTS` subqueries: a match neither duplicates a plugin nor needs the
				// relation to be joined, and it leaves the joined relations whole (every version is still returned)
				if (version) {
					const versionQuery = queryBuilder
						.subQuery()
						.select('versionFilter.id')
						.from(PluginVersion, 'versionFilter')
						.where('versionFilter.pluginId = plugin.id')
						.andWhere('versionFilter.number = :version')
						.getQuery();
					queryBuilder.andWhere(`EXISTS ${versionQuery}`, { version });
				}

				// Has installations filter: an uninstalled plugin keeps its row, so only the installed ones count. They
				// are read for the caller's tenant only: whether another tenant installed a plugin is not theirs to know.
				// Without a tenant (this read is public) nothing is installed, as no row equals a null one
				if (hasInstallations !== undefined) {
					const installationQuery = queryBuilder
						.subQuery()
						.select('installation.id')
						.from(PluginInstallation, 'installation')
						.where('installation.pluginId = plugin.id')
						.andWhere('installation.tenantId = :installedTenantId')
						.andWhere('installation.status = :installedStatus')
						.getQuery();
					queryBuilder.andWhere(`${hasInstallations ? 'EXISTS' : 'NOT EXISTS'} ${installationQuery}`, {
						installedTenantId: RequestContext.currentTenantId(),
						installedStatus: PluginInstallationStatus.INSTALLED
					});
				}

				// Tags filter: plugins carrying at least one of the named tags
				if (tags && tags.length > 0) {
					const tagQuery = queryBuilder
						.subQuery()
						.select('pluginTag.id')
						.from(PluginTag, 'pluginTag')
						.innerJoin('pluginTag.tag', 'tag')
						.where('pluginTag.pluginId = plugin.id')
						.andWhere('tag.name IN (:...tags)')
						.getQuery();
					queryBuilder.andWhere(`EXISTS ${tagQuery}`, { tags });
				}

				// Is verified filter
				if (isVerified !== undefined) {
					queryBuilder.andWhere('plugin.isVerified = :isVerified', { isVerified });
				}

				// Is featured filter
				if (isFeatured !== undefined) {
					queryBuilder.andWhere('plugin.isFeatured = :isFeatured', { isFeatured });
				}

				// Price range filter: a plugin that requires a subscription matches when one of its active plans is in
				// the range; any other plugin is free, and matches when the range starts at zero
				if (minPrice !== undefined || maxPrice !== undefined) {
					const activePlans = (range: string) =>
						queryBuilder
							.subQuery()
							.select('plan.id')
							.from(PluginSubscriptionPlan, 'plan')
							.where(`plan.pluginId = plugin.id AND plan.isActive = :isPaid${range}`)
							.getQuery();
					const range =
						(minPrice !== undefined ? ' AND plan.price >= :minPrice' : '') +
						(maxPrice !== undefined ? ' AND plan.price <= :maxPrice' : '');
					const paid = `(plugin.requiresSubscription = :isPaid AND EXISTS ${activePlans(range)})`;
					const free = `plugin.requiresSubscription = :isFree OR NOT EXISTS ${activePlans('')}`;
					queryBuilder.andWhere(minPrice ? paid : `(${paid} OR ${free})`, {
						isPaid: true,
						isFree: false,
						minPrice,
						maxPrice
					});
				}

				// A plugin's download count is the sum of its versions' counts
				const totalDownloads = () => {
					const downloadsQuery = queryBuilder
						.subQuery()
						.select('SUM(downloads.downloadCount)')
						.from(PluginVersion, 'downloads')
						.where('downloads.pluginId = plugin.id')
						.getQuery();
					return `COALESCE(${downloadsQuery}, 0)`;
				};

				// Download count range filter
				if (minDownloads !== undefined) {
					queryBuilder.andWhere(`${totalDownloads()} >= :minDownloads`, { minDownloads });
				}
				if (maxDownloads !== undefined) {
					queryBuilder.andWhere(`${totalDownloads()} <= :maxDownloads`, { maxDownloads });
				}

				// Apply sorting - the download count is not a column: it is selected under an alias to sort on
				if (sortBy === 'downloadCount') {
					queryBuilder
						.addSelect(totalDownloads(), 'total_downloads')
						.orderBy('total_downloads', sortDirection);
				} else {
					// Standard sorting for other fields
					queryBuilder.orderBy(`plugin.${sortBy}`, sortDirection);
				}

				// Pagination
				queryBuilder.skip(offset).take(take);

				// Execute query and get results with total count
				const [items, total] = await queryBuilder.getManyAndCount();

				return {
					items,
					total
				} as IPagination<IPlugin>;
			}
		}
	}
}
