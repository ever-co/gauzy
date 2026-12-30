import { PermissionsEnum } from '@gauzy/contracts';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions';
import { getDeclaredPermissions } from '../plugin-contributions/plugin-declarations';

/**
 * The permission values the compiled catalogue declares.
 *
 * A permission a plugin declares reaches provisioning as a string. Membership here is what tells such
 * a value back into the enum member the platform's own permission lists are written with.
 */
export const BUILT_IN_PERMISSION_VALUES: ReadonlySet<string> = new Set<string>(Object.values(PermissionsEnum));

/**
 * Whether a permission value is one the compiled catalogue declares.
 *
 * @param value The permission value.
 * @returns True when the value is a member of `PermissionsEnum`.
 */
export const isBuiltInPermission = (value: string): value is PermissionsEnum => BUILT_IN_PERMISSION_VALUES.has(value);

/**
 * The permissions a role of a tenant provisioned from scratch is granted: the platform's defaults for the role,
 * and each permission a loaded plugin declares with the role in its `defaultFor`.
 *
 * The seed and sign-up both read it, so a tenant holds the same grants however it was created. A declared
 * permission is granted only to a role its declaration names, so loading a plugin cannot widen a role that the
 * declaration did not name, and a plugin the installation does not load declares nothing.
 *
 * @param roleName The role's name.
 * @returns The permission values switched on for the role.
 */
export function getProvisionedGrants(roleName: string): ReadonlySet<string> {
	const platformDefaults = DEFAULT_ROLE_PERMISSIONS.find((defaults) => defaults.role === roleName);
	const granted = new Set<string>(platformDefaults?.defaultEnabledPermissions ?? []);

	for (const declaration of getDeclaredPermissions()) {
		const declaredDefaultFor = declaration.defaultFor ?? [];
		if (declaredDefaultFor.includes(roleName)) {
			granted.add(declaration.value);
		}
	}

	return granted;
}
