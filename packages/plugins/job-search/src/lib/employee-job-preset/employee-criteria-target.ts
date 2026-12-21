import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { type ID, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';

/** Raw repositories do not apply the authenticated tenant or organization automatically. */
export function employeeCriteriaTarget(employeeId: ID | null | undefined, requestedOrganization?: ID) {
	if (typeof employeeId !== 'string' || !employeeId.trim()) throw new BadRequestException('Employee ID is required.');
	const tenantId = RequestContext.currentTenantId();
	const organizationId = RequestContext.currentOrganizationId();
	if (!tenantId || !organizationId) throw new ForbiddenException('Tenant and organization context are required.');
	if (requestedOrganization && requestedOrganization !== organizationId) {
		throw new ForbiddenException('Employee organization does not match.');
	}
	if (
		employeeId !== RequestContext.currentEmployeeId() &&
		!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)
	) {
		throw new ForbiddenException('Cannot select another employee.');
	}
	return { id: employeeId, tenantId, organizationId };
}

/** A save may omit the employee only when the caller can act solely for themselves. */
export function employeeCriteriaWriteTarget(input: { employeeId?: ID; organizationId?: ID }) {
	const employeeId =
		input.employeeId ??
		(RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)
			? undefined
			: RequestContext.currentEmployeeId());
	return employeeCriteriaTarget(employeeId, input.organizationId);
}
