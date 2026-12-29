import { BaseEntityEnum, ID, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { isCallerTenantAdmin } from '../shared/ownership';

/**
 * The grants that read each kind of record whose history has a screen or a tool. A kind that is not listed has none to
 * compare with (or a visibility rule of its own, as the strategic initiatives have), so its history is left out.
 */
const HISTORY_READ_PERMISSIONS: ReadonlyArray<[BaseEntityEnum, PermissionsEnum]> = [
	[BaseEntityEnum.Document, PermissionsEnum.DOCS_READ],
	[BaseEntityEnum.OrganizationProject, PermissionsEnum.ORG_PROJECT_VIEW],
	[BaseEntityEnum.OrganizationProjectModule, PermissionsEnum.PROJECT_MODULE_READ],
	[BaseEntityEnum.OrganizationSprint, PermissionsEnum.ORG_SPRINT_VIEW],
	[BaseEntityEnum.ScreeningTask, PermissionsEnum.ORG_TASK_VIEW],
	[BaseEntityEnum.Task, PermissionsEnum.ORG_TASK_VIEW],
	[BaseEntityEnum.TaskLinkedIssue, PermissionsEnum.ORG_TASK_VIEW],
	[BaseEntityEnum.TaskView, PermissionsEnum.ORG_TASK_VIEW]
];

/** The grants that read the history of the whole organization, whatever the kind of record. */
const WHOLE_HISTORY_PERMISSIONS = [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.CHANGE_SELECTED_EMPLOYEE];

/**
 * Whether the caller's grants decide which history they read.
 *
 * A member is kept to the entries of their own employee by the service. A caller with no employee record (a viewer, a
 * candidate) has no entry of their own to be kept to, and read the history of the whole organization instead.
 */
export function isHistoryReadByGrant(): boolean {
	const user = RequestContext.currentUser();
	if (!user || user.employeeId || isCallerTenantAdmin()) {
		return false;
	}
	return !RequestContext.hasAnyPermission(WHOLE_HISTORY_PERMISSIONS);
}

/**
 * The kinds of record the caller's grants open the history of.
 *
 * A document may be private to a few people, and its entries carry its title: they are read by the document's id only,
 * which the documents list gives to those who may open it.
 *
 * @param entityId - The record the read is about, when it names one.
 */
export function historyKindsReadByGrant(entityId?: ID): BaseEntityEnum[] {
	return HISTORY_READ_PERMISSIONS.filter(([kind]) => entityId || kind !== BaseEntityEnum.Document)
		.filter(([, permission]) => RequestContext.hasPermission(permission))
		.map(([kind]) => kind);
}
