import { ForbiddenException } from '@nestjs/common';
import { IUser, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';

/**
 * Whether the caller may not remove, suspend or restore the access of a Super Admin: the account, its membership of an
 * organization and its employee record follow one rule. A Super Admin may, and so may a role that holds
 * SUPER_ADMIN_EDIT. Code that runs for nobody signed in (a job, a seed) is not a caller.
 */
export function isCallerKeptFromSuperAdmins(): boolean {
	if (!RequestContext.currentUserId()) {
		return false;
	}
	const isSuperAdmin = RequestContext.hasRole(RolesEnum.SUPER_ADMIN);
	const mayEditSuperAdmins = isSuperAdmin || RequestContext.hasPermission(PermissionsEnum.SUPER_ADMIN_EDIT);
	return !mayEditSuperAdmins;
}

/**
 * Refuses a change that concerns a Super Admin other than the caller, for a caller {@link isCallerKeptFromSuperAdmins}
 * keeps from them.
 *
 * @param user - The person concerned, read with their role.
 * @param refusal - What the caller is told.
 */
export function assertNotAnotherSuperAdmin(user: Pick<IUser, 'id' | 'role'> | null | undefined, refusal: string): void {
	const isCaller = RequestContext.currentUserId() === user?.id;
	const isSuperAdmin = user?.role?.name === RolesEnum.SUPER_ADMIN;
	if (isSuperAdmin && !isCaller) {
		throw new ForbiddenException(refusal);
	}
}
