import { ID, IRole } from '@gauzy/contracts';
import { UserService } from '@gauzy/core';

/**
 * The roles a user holds, as `PluginTenant.hasUserAccess()` takes them. A user has one role, named by `roleId`
 * (the `role` table has no `users` relation to join).
 *
 * @param userService - Reads the user, in the caller's tenant.
 * @param userId - The user.
 * @returns The user's role, by id; none when the user is not found or has no role.
 */
export async function findUserRoles(userService: UserService, userId: ID): Promise<IRole[]> {
	const { success, record } = await userService.findOneOrFailByIdString(userId);
	return success && record.roleId ? [{ id: record.roleId } as IRole] : [];
}
