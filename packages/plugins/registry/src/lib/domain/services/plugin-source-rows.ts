import { ID } from '@gauzy/contracts';

/** Who a new plugin source row belongs to: decided by the server, never read from the request. */
export interface IPluginSourceOwner {
	/** The version the row is filed under; left unset when the version is created after its sources. */
	versionId?: ID;
	tenantId: ID;
	organizationId?: ID;
}

/**
 * The fields of a new plugin source row: the caller's description of the source, with the row's identity and owner set
 * by the server.
 *
 * Sources are saved through a raw repository. There an `id` from the request turned the insert into an update of that
 * row, in any tenant, and a `versionId` or `tenantId` from the request filed the row under another tenant's plugin
 * version: an author could point another tenant's plugin at their own download, which the desktop app then installs.
 *
 * The relation objects go too: TypeORM writes a foreign key from its relation when the row carries one, so a
 * `version: { id }`, `tenant: { id }` or `organization: { id }` from the request would win over the ids set here.
 *
 * @param source - The source as the request describes it.
 * @param owner - The version, tenant and organization the row belongs to.
 */
export function ownedSourceRow<T extends object>(source: T, owner: IPluginSourceOwner) {
	return {
		...source,
		id: undefined,
		version: undefined,
		versionId: owner.versionId,
		tenant: undefined,
		tenantId: owner.tenantId,
		organization: undefined,
		organizationId: owner.organizationId
	};
}

/** The fields of a source that say which row it is and whom it belongs to. */
const SOURCE_ROW_KEYS = [
	'id',
	'version',
	'versionId',
	'tenant',
	'tenantId',
	'organization',
	'organizationId'
] as const;

type PluginSourceRowKey = (typeof SOURCE_ROW_KEYS)[number];

/**
 * The changes to a stored source: the caller's description of it, without the row's identity and owner.
 *
 * A change stays on the version the source was found under. A `versionId` from the request moved the row, so the author
 * of one plugin could file their own download under a colleague's plugin, whose installers then received it.
 *
 * @param source - The changes as the request describes them.
 */
export function sourceRowChanges<T extends object>(source: T): Omit<T, PluginSourceRowKey> {
	const changes: Partial<Record<PluginSourceRowKey, unknown>> & T = { ...source };
	for (const key of SOURCE_ROW_KEYS) {
		delete changes[key];
	}
	return changes;
}
