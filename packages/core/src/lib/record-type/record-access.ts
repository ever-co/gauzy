import { ID } from '@gauzy/contracts';
import type { FilterNode } from '../api/query-ast';
import type { IOrganizationBoundary } from '../core/crud/organization-boundary';

/**
 * Who reads a list of records: what a list source's read scope narrows the rows to.
 *
 * Built from the request as the CRUD base reads it: the tenant of the signed-in user, their organization boundary
 * (`currentOrganizationBoundary`) and the permissions of their current role.
 */
export interface IRecordReader {
	readonly tenantId: ID;
	/** The organization the reader is confined to, or `null` for a reader who reaches every organization of the tenant. */
	readonly organizationBoundary: IOrganizationBoundary | null;
	readonly permissions: readonly string[];
}

/** The records of a type one reader may read: none, or the rows that match a filter. */
export type RecordReadScope = { readonly reads: 'NOTHING' } | { readonly reads: 'WHERE'; readonly filter: FilterNode };

/** The scope of a reader who may read no record of the type. */
export const READS_NOTHING: RecordReadScope = { reads: 'NOTHING' };

/**
 * Whether a caller holds one of a type's permissions.
 *
 * Holding any one is enough, as the permission guard decides a route. An empty list asks for nothing beyond
 * membership of the tenant.
 *
 * @param granted The permissions the caller holds.
 * @param wanted The permissions of the type.
 */
export function holdsAnyPermission(granted: readonly string[], wanted: readonly string[]): boolean {
	if (wanted.length === 0) {
		return true;
	}
	return wanted.some((permission) => granted.includes(permission));
}

/** One equality condition on a column. */
function columnEquals(column: string, value: ID): FilterNode {
	return { kind: 'condition', path: [column], op: 'eq', value };
}

/** The rows stored without an organization, which belong to the whole tenant. */
const WITHOUT_ORGANIZATION: FilterNode = { kind: 'condition', path: ['organizationId'], op: 'isNull', value: true };

/**
 * The organizations a boundary reaches, as the CRUD base keeps a read inside it: the boundary's organization and the
 * rows stored without one, or only those rows when the boundary names no organization.
 */
function withinBoundary(boundary: IOrganizationBoundary): FilterNode {
	if (!boundary.organizationId) {
		return WITHOUT_ORGANIZATION;
	}
	return { kind: 'or', children: [columnEquals('organizationId', boundary.organizationId), WITHOUT_ORGANIZATION] };
}

/**
 * The rows of the reader's tenant inside the reader's organization boundary.
 *
 * @param reader The reader.
 */
export function tenantRowsOf(reader: IRecordReader): FilterNode {
	const tenant = columnEquals('tenantId', reader.tenantId);
	if (!reader.organizationBoundary) {
		return tenant;
	}
	return { kind: 'and', children: [tenant, withinBoundary(reader.organizationBoundary)] };
}

/**
 * The read scope of a type whose records any holder of its view permissions reads in their tenant and organization
 * boundary, which is how the type's own list route reads them.
 *
 * @param viewPermissions The permissions that open the type's list route.
 * @returns The read scope.
 */
export function organizationReadScope(
	viewPermissions: readonly string[]
): (reader: IRecordReader) => Promise<RecordReadScope> {
	return async (reader) => {
		if (!holdsAnyPermission(reader.permissions, viewPermissions)) {
			return READS_NOTHING;
		}
		return { reads: 'WHERE', filter: tenantRowsOf(reader) };
	};
}
