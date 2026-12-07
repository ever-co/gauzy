// The grant step is shared by every plugin that ships default permissions; this file keeps the report builder's
// imports of it working.
export { grantRolePermissions, roleGrantsOf } from '@gauzy/core';
export type { RoleGrants } from '@gauzy/core';
