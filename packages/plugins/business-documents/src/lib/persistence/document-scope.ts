import { NotFoundException } from '@nestjs/common';
import { IDocumentRef, ID } from '@gauzy/contracts';
import { RequestContext, isWithinOrganizationBoundary } from '@gauzy/core';

/** One owner document, with the tenant and the organization every statement about it is limited to. */
export interface IDocumentScope {
	readonly tenantId: ID;
	readonly organizationId: ID;
	readonly type: string;
	readonly sourceId: ID;
}

/** The answer for a document that is not there, and for one the caller may not know of. */
export function documentNotFound(ref: IDocumentRef): NotFoundException {
	return new NotFoundException(`The document ${ref.type} ${ref.id} was not found.`);
}

/**
 * The scope of a reference. The signed-in user's tenant decides it; work outside a request (a schedule, a consumer) has
 * no user and names the tenant in the reference.
 *
 * The engine's statements do not go through the platform's CRUD base, so its organization boundary is applied here: a
 * signed-in user who is not a tenant admin reaches the documents of their current organization only.
 *
 * @throws NotFoundException when the reference names another tenant or an organization outside the user's boundary, or
 *   when its tenant or organization is unknown: a statement without them would reach the documents of everyone.
 */
export function documentScopeOf(ref: IDocumentRef): IDocumentScope {
	const requestTenantId = RequestContext.currentTenantId();
	const tenantId = requestTenantId ?? ref.tenantId;
	const namesAnotherTenant = Boolean(ref.tenantId) && ref.tenantId !== tenantId;
	const isOutOfReach = namesAnotherTenant || !isWithinOrganizationBoundary(ref.organizationId);
	if (!tenantId || !ref.organizationId || !ref.id || isOutOfReach) {
		throw documentNotFound(ref);
	}
	return { tenantId, organizationId: ref.organizationId, type: ref.type, sourceId: ref.id };
}
