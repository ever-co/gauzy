import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../context/request-context';

/** Whether the caller holds a grant the plan routes ask for. */
export function mayUsePlanRoutes(): boolean {
	return RequestContext.hasAnyPermission([PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.DAILY_PLAN_READ]);
}

/** Whether the plan routes answer the caller the plans of any employee. */
export function readsEveryPlan(): boolean {
	if (!mayUsePlanRoutes()) {
		return false;
	}
	if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
		return true;
	}
	const hasEmployee = !!RequestContext.currentUser()?.employeeId;
	return !hasEmployee && RequestContext.hasPermission(PermissionsEnum.ALL_ORG_VIEW);
}
