import { IDocumentRef } from '@gauzy/contracts';
import { Organization } from '@gauzy/core';
import { DocumentManager, isMikroOrmManager } from './document-manager';
import { IDocumentScope, documentNotFound } from './document-scope';

/**
 * Refuses a new row for a document in an organization of another tenant. The foreign keys of a row check its tenant
 * and its organization one by one, and a tenant admin has no organization boundary, so nothing else compares the two.
 *
 * @throws NotFoundException when the scope's organization is not one of its tenant.
 */
export async function assertOrganizationOfTenant(
	manager: DocumentManager,
	ref: IDocumentRef,
	{ tenantId, organizationId }: IDocumentScope
): Promise<void> {
	const organization = { id: organizationId, tenantId };
	const found = isMikroOrmManager(manager)
		? await manager.count(Organization, organization)
		: await manager.count(Organization, { where: organization });
	if (found === 0) {
		throw documentNotFound(ref);
	}
}
