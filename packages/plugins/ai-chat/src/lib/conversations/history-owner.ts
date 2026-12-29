import { NotFoundException } from '@nestjs/common';
import { RequestContext } from '@gauzy/core';

export interface HistoryOwner {
	userId: string;
	tenantId: string;
	/** No active organization means personal history only. */
	organizationId?: string | null;
}

/** Only the verified request context can select an organization. A stale browser must refresh. */
export function currentHistoryOwner(): HistoryOwner {
	const userId = RequestContext.currentUserId();
	const tenantId = RequestContext.currentTenantId();
	const organizationId = RequestContext.currentOrganizationId();
	const headers = RequestContext.currentRequest()?.headers;
	if (
		!userId ||
		!tenantId ||
		(headers?.['tenant-id'] !== undefined && headers['tenant-id'] !== tenantId) ||
		(headers?.['organization-id'] !== undefined && headers['organization-id'] !== organizationId)
	) {
		throw new NotFoundException();
	}
	return { userId, tenantId, organizationId };
}
