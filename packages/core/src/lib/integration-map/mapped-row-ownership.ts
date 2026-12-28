import { ObjectLiteral, Repository } from 'typeorm';
import { ID } from '@gauzy/contracts';

const tenantKey = (tenantId: ID | null | undefined): string => String(tenantId ?? '').toLowerCase();

/**
 * Whether the row an integration map names is stored under another tenant than the sync's, soft-deleted rows included.
 *
 * A sync writes the mapped row by its id, and a webhook has no user whose tenant would scope that write. A row of no
 * tenant is not the sync's either: writing it would move an installation-wide row into the tenant. An id that names no
 * row belongs to nobody, so the sync may create it again.
 *
 * @param repository - The repository of the mapped row.
 * @param id - The id the map names.
 * @param tenantId - The tenant of the sync.
 */
export async function isMappedRowOfAnotherTenant<T extends ObjectLiteral>(
	repository: Repository<T>,
	id: ID,
	tenantId: ID
): Promise<boolean> {
	const stored = await repository
		.createQueryBuilder('mapped')
		.withDeleted()
		.select('mapped.tenantId', 'tenantId')
		.where('mapped.id = :id', { id })
		.getRawOne<{ tenantId: ID | null }>();

	if (!stored) {
		return false;
	}

	return tenantKey(stored.tenantId) !== tenantKey(tenantId);
}
