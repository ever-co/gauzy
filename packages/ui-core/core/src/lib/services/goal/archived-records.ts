import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { IBasePerTenantAndOrganizationEntityModel, IPagination } from '@gauzy/contracts';
import { toParams } from '@gauzy/ui-core/common';

/** Rows read per request. */
const PAGE_SIZE = 100;

/**
 * The archived (soft-deleted) records of an organization.
 *
 * The plain list routes only answer live rows, so this reads the `pagination` route with `withDeleted`, which
 * answers live and archived rows together, page by page, and keeps the archived ones.
 *
 * @param http The HTTP client.
 * @param url The API of the record type.
 * @param scope The organization and tenant to read.
 * @param relations Relations to load with each record.
 */
export async function findArchivedRecords<T extends { deletedAt?: Date }>(
	http: HttpClient,
	url: string,
	scope: IBasePerTenantAndOrganizationEntityModel,
	relations: string[] = []
): Promise<T[]> {
	const { organizationId, tenantId } = scope;
	const records: T[] = [];

	for (let page = 1; ; page++) {
		const { items = [], total = 0 } = await firstValueFrom(
			http.get<IPagination<T>>(`${url}/pagination`, {
				params: toParams({
					where: { organizationId, tenantId },
					relations,
					withDeleted: true,
					take: PAGE_SIZE,
					skip: page
				})
			})
		);
		records.push(...items.filter((item) => !!item.deletedAt));

		if (items.length === 0 || page * PAGE_SIZE >= total) {
			return records;
		}
	}
}
