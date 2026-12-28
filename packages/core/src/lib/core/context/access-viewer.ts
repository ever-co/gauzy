import { decode } from 'jsonwebtoken';
import { ICredentialRef, IViewer, UserTypeEnum } from '@gauzy/contracts';
import { credentialOfAccessToken } from '../../auth/access-token-credential';
import { USER_TYPE_FLAG } from '../../role/authorization-state-contributor';
import { RequestContext } from './request-context';
import { IAuthenticatedUser } from './types';

/**
 * Who the current request acts as, in the shape the access checks take (field rules, record rules, shares).
 *
 * It holds what is on the request already and reads nothing else, so `organizationIds` names the one organization the
 * request acts in: a check that needs every membership of the viewer reads them itself.
 *
 * @returns The viewer, or `null` when nobody is signed in: a public route, or a request made with a tenant key.
 */
export function currentAccessViewer(): IViewer | null {
	const user = RequestContext.currentUser();
	if (!user?.id || !user.tenantId) {
		return null;
	}

	const organizationId = RequestContext.currentOrganizationId();
	const credential = currentCredential();

	return {
		tenantId: user.tenantId,
		userId: user.id,
		organizationIds: organizationId ? [organizationId] : [],
		...(organizationId && { organizationId }),
		...(user.roleId && { roleId: user.roleId }),
		permissions: [...RequestContext.currentPermissions()],
		userType: userTypeOf(user),
		// Not `currentEmployeeId()`, which hides the employee of a caller who may act for others.
		...(user.employeeId && { employeeId: user.employeeId }),
		...(credential && { credential })
	};
}

/** The user type a contributor pinned; an internal user when none did. */
function userTypeOf(user: IAuthenticatedUser): UserTypeEnum {
	const pinned = user.authorizationFlags?.[USER_TYPE_FLAG] as UserTypeEnum;
	return Object.values(UserTypeEnum).includes(pinned) ? pinned : UserTypeEnum.INTERNAL;
}

/** The credential of the current request, read from the bearer token its guard has verified. */
function currentCredential(): ICredentialRef | undefined {
	const token = RequestContext.currentToken();
	if (typeof token !== 'string') {
		return undefined;
	}
	return credentialOfAccessToken(decode(token));
}
