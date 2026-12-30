import { In } from 'typeorm';

/**
 * What a registry read may ask the store for.
 *
 * The plugin and category reads are `@Public()`: they run without a caller, through services that do not scope by
 * tenant, and they used to hand the query string's `relations`, `where` and `select` to the store as they came. Any
 * visitor could load every tenant's plugin settings with their values (`settings`, `plugins.settings`), each tenant's
 * plugin configuration and its allowed and denied users (`pluginTenants.*`), and the subscribers and billings of every
 * subscription (`subscriptions.subscriber`, `subscriptions.billings`), or filter on any of them to learn whether a
 * hidden row matched. A public read now loads only the relations the marketplace shows, and filters only on the
 * entity's own columns.
 */

/** The relations a public plugin read may load: what the marketplace lists and the plugin page shows. */
export const PUBLIC_PLUGIN_RELATIONS: readonly string[] = [
	'versions',
	'versions.sources',
	'category',
	// The publisher's public fields only: the controller reduces the user row (see public-plugin-publisher.ts)
	'uploadedBy',
	'subscriptionPlans',
	'pluginTags',
	'pluginTags.tag'
];

/** The relations a public plugin category read may load. */
export const PUBLIC_PLUGIN_CATEGORY_RELATIONS: readonly string[] = ['parent', 'children', 'plugins'];

/**
 * The relations the public plugin-tag list may load: the plugin and the tag each row links, as the read by id loads
 * them, and nothing under them.
 */
export const PUBLIC_PLUGIN_TAG_RELATIONS: readonly string[] = ['plugin', 'tag'];

/*
 * The signed-in list reads below are scoped to the caller's tenant at their root, but a relation is joined without
 * that scope: `relations[]=plugin.settings`, `plugin.pluginTenants.allowedUsers`, `plugin.subscriptions.subscriber`
 * or `version.plugin.subscriptions.billings` on a subscription, version or source list loaded those rows for every
 * tenant that uses the plugin. Each list now loads only the relations its screen shows.
 */

/**
 * The relations a plugin subscription list loads: its plugin, plan and subscriber, and the caller's plugin-tenant
 * record.
 */
export const SUBSCRIPTION_LIST_RELATIONS: readonly string[] = ['plugin', 'pluginTenant', 'subscriber', 'plan'];

/** The relations a plugin version list may load. */
export const VERSION_LIST_RELATIONS: readonly string[] = ['plugin', 'sources'];

/** The relations a plugin source list may load. */
export const SOURCE_LIST_RELATIONS: readonly string[] = ['version', 'version.plugin'];

/**
 * The relations a query string asks for, as dotted paths, in every form it can carry them: the legacy array
 * (`relations[0]=a.b`), a comma-separated list, or the nested object Express builds from `relations[a][b]=true`.
 *
 * @param relations - The `relations` the query string carried.
 */
export function relationPaths(relations: unknown): string[] {
	if (!relations) return [];
	if (typeof relations === 'string') {
		return relations
			.split(',')
			.map((path) => path.trim())
			.filter(Boolean);
	}
	if (Array.isArray(relations)) {
		return relations.flatMap((relation) => relationPaths(relation));
	}
	if (typeof relations === 'object') {
		return Object.entries(relations).flatMap(([name, nested]) => [
			name,
			...(nested && typeof nested === 'object' ? relationPaths(nested).map((path) => `${name}.${path}`) : [])
		]);
	}
	return [];
}

/**
 * The relations a public read loads: those asked for that `allowed` names, each once. Anything else is left out
 * rather than refused, so a client asking for more than it may see still gets the public part.
 *
 * @param requested - The `relations` the query string carried.
 * @param allowed - The dotted relation paths the read may load.
 */
export function allowedRelations(requested: unknown, allowed: readonly string[]): string[] {
	return [...new Set(relationPaths(requested).filter((path) => allowed.includes(path)))];
}

/**
 * A public read's filter: conditions on the entity's own columns only. A condition on a relation (`where[settings]
 * [value]=…`) would tell whether a row the caller cannot see matches, one guess at a time.
 *
 * @param where - The `where` the query string carried.
 * @returns The conditions on plain values, or `undefined` when none is left.
 */
export function ownColumnFilter(where: unknown): Record<string, string | number | boolean | null> | undefined {
	if (!where || typeof where !== 'object' || Array.isArray(where)) return undefined;
	const conditions = Object.entries(where).filter(
		([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value)
	);
	return conditions.length > 0 ? Object.fromEntries(conditions) : undefined;
}

/**
 * A public read's sort order: on the entity's own columns, and on the columns of the relations the read may load.
 * TypeORM joins any relation an `order` names, so sorting on another one (`order[settings][value]=ASC`) placed a
 * plugin whose setting the caller chose among the others by values the caller cannot see: one comparison per request,
 * enough to read a value back.
 *
 * @param order - The `order` the query string carried.
 * @param allowed - The dotted relation paths the read may load.
 * @param prefix - The relation path `order` sits under, when called for a nested relation.
 * @returns The sort order left, or `undefined` when none is.
 */
export function allowedOrder(
	order: unknown,
	allowed: readonly string[],
	prefix = ''
): Record<string, unknown> | undefined {
	if (!order || typeof order !== 'object' || Array.isArray(order)) return undefined;
	const entries = Object.entries(order).flatMap(([key, value]): [string, unknown][] => {
		if (typeof value === 'string' || typeof value === 'number') return [[key, value]];
		const path = prefix ? `${prefix}.${key}` : key;
		const nested = allowed.includes(path) ? allowedOrder(value, allowed, path) : undefined;
		return nested ? [[key, nested]] : [];
	});
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** The plugin-tag columns the public list filters on, each by one id: the ones `FindPluginTagDTO` declares. */
const PUBLIC_PLUGIN_TAG_FILTER_COLUMNS = ['pluginId', 'tagId', 'tenantId', 'organizationId'] as const;

/** The DTO's lists of ids, and the column each one filters. */
const PUBLIC_PLUGIN_TAG_FILTER_LISTS = { pluginIds: 'pluginId', tagIds: 'tagId' } as const;

/**
 * The public plugin-tag list's filter: the columns `FindPluginTagDTO` declares, each a single id, and its
 * `pluginIds` / `tagIds` lists as `IN` conditions. The DTO is validated but not whitelisted, so any other key the
 * query string carries (another column, or a condition on a relation) is left out, for the list and its
 * `?aggregate=count` alike.
 *
 * @param filter - The filter the query string carried, as the DTO pipe left it.
 * @returns The conditions left (an empty object when none is).
 */
export function publicPluginTagFilter(filter: unknown): Record<string, unknown> {
	const where: Record<string, unknown> = {};
	if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return where;
	const sent = filter as Record<string, unknown>;

	for (const column of PUBLIC_PLUGIN_TAG_FILTER_COLUMNS) {
		if (typeof sent[column] === 'string') where[column] = sent[column];
	}
	for (const [list, column] of Object.entries(PUBLIC_PLUGIN_TAG_FILTER_LISTS)) {
		const ids = sent[list];
		if (
			where[column] === undefined &&
			Array.isArray(ids) &&
			ids.length > 0 &&
			ids.every((id) => typeof id === 'string')
		) {
			where[column] = In(ids);
		}
	}
	return where;
}

/**
 * A public list's page: `skip` and `take` as whole numbers of zero or more, and nothing else of the query string.
 *
 * @param options - The query string.
 */
export function publicPage(options: unknown): { skip?: number; take?: number } {
	const page: { skip?: number; take?: number } = {};
	if (!options || typeof options !== 'object') return page;
	for (const key of ['skip', 'take'] as const) {
		const value = (options as Record<string, unknown>)[key];
		const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
		if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 0) page[key] = number;
	}
	return page;
}
