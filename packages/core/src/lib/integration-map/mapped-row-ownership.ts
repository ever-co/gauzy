import { ObjectLiteral, Repository } from 'typeorm';
import { ID } from '@gauzy/contracts';

const idKey = (id: ID | null | undefined): string => String(id ?? '').toLowerCase();

/**
 * Whether the row an integration map names is stored under another tenant or organization than the sync's, soft-deleted
 * rows included.
 *
 * A sync writes the mapped row by its id, and a webhook has no user whose tenant would scope that write. A row of no
 * tenant is not the sync's either: writing it would move an installation-wide row into the tenant. An id that names no
 * row belongs to nobody, so the sync may create it again. A row of the tenant with no organization belongs to all of its
 * organizations.
 *
 * @param repository - The repository of the mapped row.
 * @param id - The id the map names.
 * @param scope - The tenant and the organization of the sync.
 */
export async function isMappedRowForeign<T extends ObjectLiteral>(
	repository: Repository<T>,
	id: ID,
	scope: { tenantId: ID; organizationId?: ID }
): Promise<boolean> {
	const stored = await repository
		.createQueryBuilder('mapped')
		.withDeleted()
		.select('mapped.tenantId', 'tenantId')
		.addSelect('mapped.organizationId', 'organizationId')
		.where('mapped.id = :id', { id })
		.getRawOne<{ tenantId: ID | null; organizationId: ID | null }>();

	if (!stored) {
		return false;
	}

	if (idKey(stored.tenantId) !== idKey(scope.tenantId)) {
		return true;
	}

	if (!stored.organizationId || !scope.organizationId) {
		return false;
	}

	return idKey(stored.organizationId) !== idKey(scope.organizationId);
}
