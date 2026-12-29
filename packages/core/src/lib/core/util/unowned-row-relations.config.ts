/**
 * Relations that lead from a row no tenant owns (its entity has no `tenantId`) to rows that belong to tenants.
 *
 * Such a row is shared by every tenant, so what is joined to it belongs to every tenant too. A read follows these
 * relations only when they are listed below, by the entity that owns the relation and the path from it.
 */

/**
 * Relations every tenant may read, because the rows they lead to are published with the shared row: the marketplace
 * shows a plugin with its versions, its category, its tags and its publisher.
 *
 * They are loaded, and sorted on (the plugin page lists the latest version first), only by a read that starts from
 * the shared row itself, whose routes decide which fields of these rows the answer keeps. A filter on them is refused.
 */
export const PUBLISHED_RELATIONS_OF_UNOWNED_ROWS: Readonly<Record<string, readonly string[]>> = {
	Plugin: ['versions', 'versions.sources', 'category', 'uploadedBy', 'pluginTags', 'pluginTags.tag']
};

/**
 * Relations a read the server builds follows while it binds the joined rows to the caller. They stay refused when the
 * request itself names them.
 *
 * - `Plugin.subscriptions`: the plugins the signed-in user is subscribed to, filtered on their tenant and their id.
 */
export const SERVER_BUILT_RELATIONS_OF_UNOWNED_ROWS: Readonly<Record<string, readonly string[]>> = {
	Plugin: ['subscriptions', 'subscriptions.pluginTenant']
};

/**
 * Entities that have a `tenantId` and still hold rows without one, linked to the rows of several tenants: a seeded tag
 * belongs to no tenant, and every tenant may put it on its records.
 *
 * Read from the row itself, the caller's tenant already filters them out. Reached from another row they are loaded
 * whatever their tenant is, so what lies behind their lists (`task.tags.organizations`) is not followed.
 */
export const ENTITIES_WITH_UNOWNED_ROWS: ReadonlySet<string> = new Set(['Tag']);
