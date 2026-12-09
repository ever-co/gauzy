import { IRole, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../core/context';
import { IAuthenticatedUser } from '../../core/context/types';

/** The tenant of Acme, where Marie works. */
export const ACME_TENANT_ID = '4a5b6c7d-8e9f-4a0b-9c1d-2e3f4a5b6c7d';

/**
 * Signs Marie in to Acme for the current test, with the permissions of her current role as the request carries them.
 *
 * @param permissions The permissions of her role.
 * @param extra Anything else her request user carries: another role, a third-party app grant.
 */
export function signInAs(permissions: PermissionsEnum[], extra: Partial<IAuthenticatedUser> = {}): void {
	const role = { id: 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e', tenantId: ACME_TENANT_ID, name: 'EMPLOYEE' } as IRole;
	const user = { id: 'marie', tenantId: ACME_TENANT_ID, role, permissions, ...extra } as IAuthenticatedUser;
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user);
}
