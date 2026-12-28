import { EverConnectSql, str } from './ever-connect-sql';

/** The roles that may agree to a link making administrators. */
const TENANT_ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'];

/**
 * Whether the user is an administrator of the tenant, by the role their row holds; that of a soft-deleted account
 * too, which keeps it. `undefined` when no row is left: deleting one's own account removes it.
 */
export async function isTenantAdmin(
	sql: EverConnectSql,
	tenantId: string,
	userId: string
): Promise<boolean | undefined> {
	const [user] = await sql.select('user', { id: userId, tenantId });
	if (!user) {
		return undefined;
	}
	const roleId = str(user['roleId']);
	if (!roleId) {
		return false;
	}
	const [role] = await sql.select('role', { id: roleId, tenantId });
	return TENANT_ADMIN_ROLES.includes(String(role?.['name']));
}
