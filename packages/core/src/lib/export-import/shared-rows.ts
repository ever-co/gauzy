import { isFunction } from '@gauzy/utils';

/** Reflect metadata key of the "rows without a tenant are shared with every tenant" marker. */
export const SHARED_ROWS_METADATA = 'sharedRows';

/**
 * Marks plugin entities whose rows without a tenant and an organization are published to every tenant, such as the
 * changelog of the platform. An export adds those rows to the tenant's own ones.
 *
 * Without the marker such rows stay out of the archive. They are the installation's (the error groups of the admin
 * console) or belong to a tenant nobody recorded, and neither is the exporting tenant's to carry.
 *
 * Call it where the plugin is composed, next to its list of entities.
 *
 * @param entities - The entity classes whose rows without a tenant are shared.
 */
export function shareRowsWithEveryTenant(...entities: Function[]): void {
	for (const entity of entities) {
		Reflect.defineMetadata(SHARED_ROWS_METADATA, true, entity);
	}
}

/**
 * Whether an entity carries the marker of {@link shareRowsWithEveryTenant} itself. A class that only extends a marked
 * one does not.
 *
 * @param entity - The entity class to test.
 */
export function sharesRowsWithEveryTenant(entity: Function): boolean {
	return isFunction(entity) && Reflect.getOwnMetadata(SHARED_ROWS_METADATA, entity) === true;
}
